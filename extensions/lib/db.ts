/**
 * The lifecycle database.
 *
 * One SQLite file in the state directory holds every lifecycle record. The
 * extension runs inside the OMP host, which uses the Bun runtime. Bun
 * implements the module `node:sqlite` in full, so the same import works in
 * the host and in the repository test run.
 *
 * Every write goes through a transaction. A transaction stays short. It never
 * spans a process command or a message injection.
 */

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** The database file inside the state directory. */
export function databaseFile(stateDir: string): string {
	return join(stateDir, "lifecycle.db");
}

/** The schema version of the database. A migration raises it. */
export const SCHEMA_VERSION = 1;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  task TEXT NOT NULL,
  cwd TEXT NOT NULL,
  status TEXT NOT NULL,
  session_dir TEXT NOT NULL,
  session_file TEXT,
  pane_id INTEGER,
  resource_group TEXT,
  created_at INTEGER NOT NULL,
  started_at INTEGER,
  finished_at INTEGER,
  result TEXT,
  error TEXT,
  payload TEXT
);
CREATE TABLE IF NOT EXISTS ownership (
  task_key TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  process_id INTEGER,
  process_started_at TEXT,
  generation INTEGER NOT NULL,
  phase TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS launch_attempts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  state TEXT NOT NULL,
  session_file TEXT,
  session_id TEXT,
  pane_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS launch_reservations (
  job_id TEXT PRIMARY KEY,
  process_id INTEGER NOT NULL,
  process_started_at TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_groups (
  id TEXT PRIMARY KEY,
  session_dir TEXT NOT NULL,
  worktree_path TEXT,
  worktree_origin TEXT,
  worktree_branch TEXT,
  execution_holder TEXT,
  execution_state TEXT NOT NULL,
  disposing INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS executions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  tool_name TEXT,
  call_id TEXT,
  job_id TEXT,
  start_evidence TEXT NOT NULL,
  observation TEXT NOT NULL,
  settlement_evidence TEXT,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  run_id TEXT,
  kind TEXT NOT NULL,
  condition TEXT NOT NULL,
  payload TEXT,
  actionable INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS event_handling (
  event_id TEXT PRIMARY KEY,
  disposition TEXT NOT NULL,
  note TEXT,
  owner_id TEXT,
  owner_generation INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS deliveries (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  state TEXT NOT NULL,
  detail TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS owner_resolutions (
  id TEXT PRIMARY KEY,
  event_id TEXT NOT NULL,
  run_id TEXT,
  resolution TEXT NOT NULL,
  evidence_note TEXT NOT NULL,
  owner_id TEXT,
  owner_generation INTEGER,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS stop_intents (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  status TEXT NOT NULL,
  error TEXT NOT NULL,
  state TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS executions_run ON executions (run_id);
CREATE INDEX IF NOT EXISTS events_run ON events (run_id);
CREATE INDEX IF NOT EXISTS attempts_job ON launch_attempts (job_id);
`;

/** How long each SQLite connection waits for a write lock, in milliseconds. */
export const DB_BUSY_TIMEOUT_MS = 1000;

/** Table and index names parsed directly from `SCHEMA` so no second list exists. */
const SCHEMA_OBJECTS = (() => {
	const tables: string[] = [];
	const indexes: string[] = [];
	for (const match of SCHEMA.matchAll(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi)) {
		tables.push(match[1]);
	}
	for (const match of SCHEMA.matchAll(/CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+([a-zA-Z0-9_]+)/gi)) {
		indexes.push(match[1]);
	}
	return { tables, indexes };
})();

/** True when `sqlite_master` holds every table and index declared in `SCHEMA`. */
function isSchemaComplete(handle: DatabaseSync): boolean {
	const rows = handle
		.prepare("SELECT type, name FROM sqlite_master WHERE type IN ('table', 'index')")
		.all() as Array<{ type: string; name: string }>;
	const tables = new Set<string>();
	const indexes = new Set<string>();
	for (const row of rows) {
		if (row.type === "table") tables.add(row.name);
		else if (row.type === "index") indexes.add(row.name);
	}
	return (
		SCHEMA_OBJECTS.tables.every((name) => tables.has(name)) &&
		SCHEMA_OBJECTS.indexes.every((name) => indexes.has(name))
	);
}

/** True when an error reports that SQLite could not acquire a lock. */
export function isDatabaseLockedError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const err = error as { message?: string; code?: string };
	const message = typeof err.message === "string" ? err.message.toLowerCase() : "";
	return (
		message.includes("database is locked") || message.includes("sqlite_busy") || err.code === "SQLITE_BUSY"
	);
}

/** Wrap a lock error so the message names the database file while keeping the cause. */
function wrapLockError(error: unknown, file: string): unknown {
	if (!isDatabaseLockedError(error)) return error;
	if (error instanceof Error && error.message.includes(file)) return error;
	return new Error(`Database ${file} is unavailable: database is locked`, { cause: error });
}

/**
 * The lifecycle database.
 *
 * The handle is closed by `close`. The caller owns it. A module must not keep
 * a handle of its own.
 */
export interface LifecycleDb {
	readonly handle: DatabaseSync;
	/** Run a function in a write transaction. */
	write<T>(fn: () => T): T;
	/**
	 * Run a callback only after the enclosing write transaction commits.
	 *
	 * Outside a transaction the callback runs immediately. On rollback the
	 * callback is discarded so in-memory caches never record rolled-back rows.
	 */
	onCommit(fn: () => void): void;
	/** Read a value of the meta table, or null. */
	meta(key: string): string | null;
	/** Write a value of the meta table. */
	setMeta(key: string, value: string): void;
	close(): void;
}

/**
 * Open the database and make sure the schema exists.
 *
 * Reads `sqlite_master` first so opening an existing database takes no write
 * lock. Only when a table or an index from `SCHEMA` is missing does the open
 * run `BEGIN IMMEDIATE` to create it.
 */
export function openDatabase(file: string): LifecycleDb {
	mkdirSync(dirname(file), { recursive: true });
	const handle = new DatabaseSync(file);
	try {
		handle.exec(`PRAGMA busy_timeout = ${DB_BUSY_TIMEOUT_MS};`);
		const modeRow = handle.prepare("PRAGMA journal_mode;").get() as { journal_mode?: string } | undefined;
		if (String(modeRow?.journal_mode ?? "").toLowerCase() !== "wal") {
			handle.exec("PRAGMA journal_mode = WAL;");
		}
		handle.exec("PRAGMA foreign_keys = ON;");
		if (!isSchemaComplete(handle)) {
			let inTx = false;
			try {
				handle.exec("BEGIN IMMEDIATE;");
				inTx = true;
				handle.exec(SCHEMA);
				handle.exec("COMMIT;");
				inTx = false;
			} catch (e) {
				if (inTx) {
					try {
						handle.exec("ROLLBACK;");
					} catch {
						/* a failed rollback must not hide the original error */
					}
				}
				throw e;
			}
		}
	} catch (e) {
		try {
			handle.close();
		} catch {
			/* closing a failed handle must not hide the original error */
		}
		throw wrapLockError(e, file);
	}

	let depth = 0;
	const commitCallbacks: Array<() => void> = [];
	const db: LifecycleDb = {
		handle,
		write(fn) {
			// A nested write joins the outer transaction. The inner function
			// must not open a second transaction of its own.
			if (depth > 0) {
				depth += 1;
				try {
					return fn();
				} finally {
					depth -= 1;
				}
			}
			try {
				handle.exec("BEGIN IMMEDIATE;");
			} catch (e) {
				throw wrapLockError(e, file);
			}
			depth = 1;
			let committed = false;
			try {
				const result = fn();
				handle.exec("COMMIT;");
				committed = true;
				return result;
			} catch (e) {
				commitCallbacks.length = 0;
				try {
					handle.exec("ROLLBACK;");
				} catch {
					/* a failed rollback must not hide the original error */
				}
				throw wrapLockError(e, file);
			} finally {
				depth = 0;
				if (committed && commitCallbacks.length > 0) {
					const callbacks = commitCallbacks.splice(0);
					for (const cb of callbacks) cb();
				}
			}
		},
		onCommit(fn) {
			if (depth > 0) commitCallbacks.push(fn);
			else fn();
		},
		meta(key) {
			const row = handle.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
				| { value: string }
				| undefined;
			return row?.value ?? null;
		},
		setMeta(key, value) {
			try {
				handle
					.prepare(
						"INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
					)
					.run(key, value);
			} catch (e) {
				throw wrapLockError(e, file);
			}
		},
		close() {
			handle.close();
		},
	};
	return db;
}

/**
 * The schema version that the database holds, or 0 for a fresh file.
 *
 * A file without the meta table has the version 0.
 */
export function schemaVersion(db: LifecycleDb): number {
	const raw = db.meta("schema_version");
	if (raw === null) return 0;
	const value = Number.parseInt(raw, 10);
	return Number.isFinite(value) ? value : 0;
}

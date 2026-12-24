/**
 * Shared helpers for testing database lock handling across monitors, lifecycle and delivery.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

import { databaseFile, type LifecycleDb } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { stopSessionRecovery } from "../extensions/lib/session-recovery.ts";

export interface ManualRuntime {
	stateDir: string;
	rt: WorkerRuntime;
	ticks: Array<{ fn: () => void; ms: number; cleared: boolean }>;
	delivered: string[];
	paneClosedCalls: string[];
	paneOpen: { value: boolean };
	runTicks: () => void;
	cleanup: () => void;
}

/** Create a runtime with a real temp state directory, fake Herdr panes and manual timers. */
export function createLockTestRuntime(prefix: string, sessionId = "session-lock"): ManualRuntime {
	const stateDir = mkdtempSync(join(tmpdir(), prefix));
	const paneOpen = { value: true };
	const paneClosedCalls: string[] = [];
	const delivered: string[] = [];
	const ticks: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];

	const rt = createRuntime(async (_bin, args) => {
		if (args[0] === "pane" && args[1] === "list") {
			const panes = paneOpen.value ? [{ pane_id: "w1:p7" }] : [];
			return { code: 0, stdout: JSON.stringify({ result: { panes } }), stderr: "" };
		}
		if (args[0] === "pane" && args[1] === "close") {
			const id = args[2] ?? "";
			paneClosedCalls.push(id);
			paneOpen.value = false;
			return { code: 0, stdout: "", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = stateDir;
	rt.sessionId = sessionId;
	rt.stopConfirm = { attempts: 2, intervalMs: 1 };
	rt.sendToMainSession = (text) => {
		delivered.push(text);
		return "sendUserMessage";
	};
	const activeHandles = new Map<NodeJS.Timeout, { fn: () => void; ms: number; cleared: boolean }>();
	rt.timers = {
		setInterval: (fn, ms) => {
			const real = setInterval(() => {}, 60_000_000);
			real.unref();
			const entry = { fn, ms, cleared: false };
			ticks.push(entry);
			activeHandles.set(real, entry);
			return real;
		},
	};
	const originalStop = rt.stopMonitor;
	rt.stopMonitor = (jobId) => {
		for (const key of [jobId, `${jobId}:reports`]) {
			const handle = rt.monitors.get(key);
			const entry = handle ? activeHandles.get(handle) : undefined;
			if (entry) entry.cleared = true;
		}
		originalStop(jobId);
	};

	return {
		stateDir,
		rt,
		ticks,
		delivered,
		paneClosedCalls,
		paneOpen,
		runTicks: () => {
			for (const entry of [...ticks]) {
				if (!entry.cleared) entry.fn();
			}
		},
		cleanup: () => {
			for (const handle of activeHandles.keys()) clearInterval(handle);
			for (const timer of rt.monitors.values()) clearInterval(timer);
			rt.monitors.clear();
			rt.closeDb();
			rmSync(stateDir, { recursive: true, force: true });
		},
	};
}

/** Build an active job owned by the runtime session and persist it into the database. */
export function seedActiveJob(rt: WorkerRuntime, id: string, overrides: Partial<Job> = {}): Job {
	const sessionDir = join(rt.config.stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	const now = Date.now();
	const job: Job = {
		id,
		label: id,
		task: "Do the task.",
		cwd: rt.config.stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(now),
		status: "running",
		startedAt: now,
		paneId: "w1:p7",
		runtime: "herdr",
		...overrides,
	};
	rt.jobs.set(job.id, job);
	acquireOwnership(rt.openDb(), taskKey(job.id), rt.sessionId ?? "session-lock", rt.processId, "t0", now);
	rt.persist();
	return job;
}

/** Write a minimal OMP transcript with one user message. */
export function writeMinimalTranscript(sessionDir: string, at: number): string {
	mkdirSync(sessionDir, { recursive: true });
	const file = join(sessionDir, "session.jsonl");
	writeFileSync(
		file,
		`${JSON.stringify({
			type: "message",
			id: "u1",
			timestamp: new Date(at).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Do the task." }] },
		})}\n`,
		"utf8",
	);
	return file;
}

/** Open a second SQLite connection and hold an immediate write lock until released. */
export function holdDbLock(stateDir: string): { release: () => void } {
	const locker = new DatabaseSync(databaseFile(stateDir));
	locker.exec("BEGIN IMMEDIATE;");
	let released = false;
	return {
		release: () => {
			if (released) return;
			released = true;
			try {
				locker.exec("ROLLBACK;");
			} finally {
				locker.close();
			}
		},
	};
}

/** Hold an immediate write lock on a worker thread for `holdMs` milliseconds, then release it. */
export async function holdShortDbLock(stateDir: string, holdMs: number): Promise<{ done: Promise<void> }> {
	const dbFile = databaseFile(stateDir);
	const code = `
		const { workerData, parentPort } = require("node:worker_threads");
		const { DatabaseSync } = require("node:sqlite");
		const db = new DatabaseSync(workerData.dbFile);
		db.exec("BEGIN IMMEDIATE;");
		parentPort.postMessage("locked");
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, workerData.holdMs);
		db.exec("ROLLBACK;");
		db.close();
		parentPort.postMessage("released");
	`;
	const worker = new Worker(code, { eval: true, workerData: { dbFile, holdMs } });
	const locked = Promise.withResolvers<void>();
	const done = Promise.withResolvers<void>();
	worker.on("message", (msg) => {
		if (msg === "locked") locked.resolve();
	});
	worker.on("error", (err) => {
		locked.reject(err);
		done.reject(err);
	});
	worker.on("exit", () => done.resolve());
	await locked.promise;
	return { done: done.promise };
}

/** Read the persisted status of a run from the database. */
export function dbRunStatus(rt: WorkerRuntime, runId: string): string | null {
	const row = rt.openDb().handle.prepare("SELECT status FROM runs WHERE id = ?").get(runId) as
		| { status: string }
		| undefined;
	return row?.status ?? null;
}

/** Flush queued microtasks and timers. */
export async function flushAsync(): Promise<void> {
	for (let i = 0; i < 6; i += 1) {
		await new Promise((resolve) => setImmediate(resolve));
	}
}

/** Count `BEGIN IMMEDIATE` statements sent through `db.handle.exec`. */
export function spyBeginImmediate(db: LifecycleDb): {
	count: () => number;
	reset: () => void;
	restore: () => void;
} {
	let writes = 0;
	const origExec = db.handle.exec.bind(db.handle);
	db.handle.exec = ((sql: string) => {
		if (/^\s*BEGIN\s+IMMEDIATE\b/i.test(sql)) writes += 1;
		return origExec(sql);
	}) as typeof db.handle.exec;
	return {
		count: () => writes,
		reset: () => {
			writes = 0;
		},
		restore: () => {
			db.handle.exec = origExec;
		},
	};
}

/** Run `onBefore` once right before the next `BEGIN IMMEDIATE` executes. */
export function beforeNextBeginImmediate(db: LifecycleDb, onBefore: () => void): () => void {
	let fired = false;
	const origExec = db.handle.exec.bind(db.handle);
	db.handle.exec = ((sql: string) => {
		if (!fired && /^\s*BEGIN\s+IMMEDIATE\b/i.test(sql)) {
			fired = true;
			onBefore();
		}
		return origExec(sql);
	}) as typeof db.handle.exec;
	return () => {
		db.handle.exec = origExec;
	};
}

export interface ManualHostTimers {
	ctx: {
		cwd: string;
		sessionManager: { getSessionId: () => string };
		setInterval: (fn: () => void, ms: number) => NodeJS.Timeout;
		clearTimer: (handle: NodeJS.Timeout) => void;
	};
	entries: Array<{ fn: () => void; ms: number; handle: NodeJS.Timeout }>;
	activeCount: () => number;
	runAll: (msFilter?: number) => void;
	dispose: () => void;
}

/** Build a `session_start` / `session_switch` context with manual timers. */
export function manualSessionContext(cwd: string, sessionId: string): ManualHostTimers {
	const entries: Array<{ fn: () => void; ms: number; handle: NodeJS.Timeout }> = [];
	const isAlive = (handle: NodeJS.Timeout): boolean =>
		!(handle as unknown as { _destroyed?: boolean })._destroyed;
	return {
		ctx: {
			cwd,
			sessionManager: { getSessionId: () => sessionId },
			setInterval(fn: () => void, ms: number) {
				const handle = setInterval(() => {}, 60_000_000);
				handle.unref?.();
				entries.push({ fn, ms, handle });
				return handle;
			},
			clearTimer(handle: NodeJS.Timeout) {
				clearInterval(handle);
			},
		},
		entries,
		activeCount: () => entries.filter((e) => isAlive(e.handle)).length,
		runAll: (msFilter?: number) => {
			for (const entry of [...entries]) {
				if (!isAlive(entry.handle)) continue;
				if (msFilter !== undefined && entry.ms !== msFilter) continue;
				entry.fn();
			}
		},
		dispose: () => {
			for (const entry of entries) clearInterval(entry.handle);
		},
	};
}

/** Reset the shared module-level RUNTIME between host tests. */
export function resetSharedRuntime(rt: WorkerRuntime): void {
	stopSessionRecovery(rt);
	for (const timer of rt.monitors.values()) clearInterval(timer);
	rt.monitors.clear();
	if (rt.writeRetryTimer !== null) {
		clearInterval(rt.writeRetryTimer);
		rt.writeRetryTimer = null;
	}
	rt.pendingWrites.clear();
	rt.jobs.clear();
	rt.errors.length = 0;
	rt.stopping.clear();
	rt.pendingActions.clear();
	rt.pollPausedUntil = 0;
	rt.sessionId = null;
	rt.closeDb();
}

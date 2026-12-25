/**
 * The temp root of a test run.
 *
 * A test that writes a temp file asks the operating system for a temp
 * folder. The operating system gives the same folder to every test of every
 * run. A test that never removes its files leaves them behind, and the
 * machine then holds thousands of directories.
 *
 * This module gives the test process a temp folder of its own. The folder
 * sits in the temp folder of the machine. The module points the temp
 * variables of the process at that folder, so every temp file of the test
 * lands inside it. The module removes the folder when the process exits.
 *
 * The script `test:unit` loads this module with `--import`. The module also
 * guards `DatabaseSync` so no unit test can open a database inside the default
 * state directory, and sets a fixed fake Herdr environment so unit tests pass
 * outside a terminal without reaching a real Herdr server. The integration
 * tests do not load it. They start real programs that need the normal temp
 * folder of the machine.
 */

import { mkdtempSync, rmSync, writeSync } from "node:fs";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { homedir, tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import type sqliteModule from "node:sqlite";
import { fileURLToPath } from "node:url";

/** The prefix of the folder that holds the temp files of the test process. */
const PREFIX = "wt-run-";

/** The folder that holds the temp files of this process. */
const root = mkdtempSync(join(tmpdir(), PREFIX));

/** The default state directory that no unit test may open a database in. */
const defaultStateDir = join(homedir(), ".omp", "agent", "wezterm-workers");

let guardFailed = false;

function locationToPath(location: unknown): string | null {
	if (location instanceof URL) {
		return location.protocol === "file:" ? fileURLToPath(location) : null;
	}
	const text = Buffer.isBuffer(location) ? location.toString("utf8") : String(location);
	if (text === "" || text === ":memory:") return null;
	return text;
}

function normalizeForCompare(path: string): string {
	const resolved = resolve(path);
	return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isInsideDefaultStateDir(targetPath: string): boolean {
	const base = normalizeForCompare(defaultStateDir);
	const target = normalizeForCompare(targetPath);
	const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
	return target === base || target.startsWith(prefix);
}

/* Load node:sqlite via createRequire before any ESM module imports it.
   Node 22 does not re-sync node:sqlite in syncBuiltinESMExports once the ESM
   namespace has been instantiated, so patching the CJS builtin first ensures
   every later `import { DatabaseSync } from "node:sqlite"` gets the guard. */
const require = createRequire(import.meta.url);
const sqlite = require("node:sqlite") as typeof sqliteModule;
const OriginalDatabaseSync = sqlite.DatabaseSync;
type DatabaseSyncArgs = ConstructorParameters<typeof OriginalDatabaseSync>;

class GuardedDatabaseSync extends OriginalDatabaseSync {
	constructor(...args: DatabaseSyncArgs) {
		const targetPath = locationToPath(args[0]);
		if (targetPath !== null && isInsideDefaultStateDir(targetPath)) {
			guardFailed = true;
			process.exitCode = 1;
			const message = `Refused to open SQLite database inside the default state directory: ${targetPath}. Set a temporary stateDir in the test.`;
			try {
				writeSync(2, `${message}\n`);
			} catch {
				/* a failed write must not stop the throw */
			}
			throw new Error(message);
		}
		super(...args);
	}
}

sqlite.DatabaseSync = GuardedDatabaseSync;
syncBuiltinESMExports();

/* The variable TEMP names the temp folder on Windows. The variables TMP and
   TMPDIR name it on the other systems. The module sets all three, so the
   tests of every system write inside the root. */
process.env.TEMP = root;
process.env.TMP = root;
process.env.TMPDIR = root;

/* The extension takes the worker role when the shell of the test names a
   session directory. A unit test stands for a main session, so the process
   drops the two variables. The process ends with the run, so nothing
   restores them. */
delete process.env.OMP_WORKER_SESSION_DIR;
delete process.env.PI_SESSION_FILE;

/* Give each unit test one fixed fake Herdr environment, so tests pass outside
   a terminal and cannot reach a real Herdr server. */
process.env.HERDR_ENV = "1";
process.env.HERDR_WORKSPACE_ID = "w1";
process.env.HERDR_PANE_ID = "w1:p1";
process.env.HERDR_TAB_ID = "w1:t1";
process.env.HERDR_SOCKET_PATH = join(root, "fake-herdr.sock");
delete process.env.WEZTERM_PANE;
delete process.env.WEZTERM_UNIX_SOCKET;

process.on("exit", () => {
	// Keep the failed exit code even if node --test resets it after a caught error.
	if (guardFailed && !process.exitCode) {
		process.exitCode = 1;
	}
	try {
		rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
	} catch (error) {
		report(root, error);
	}
});

/**
 * Report a root that the process could not remove.
 *
 * The report goes to the standard error output of the process. The report
 * must not fail the run, so a write that fails ends the function.
 */
function report(root: string, error: unknown): void {
	const reason = error instanceof Error ? error.message : String(error);
	try {
		writeSync(2, `The temp root stayed behind: ${root} (${reason})\n`);
	} catch {
		/* a report that fails must not fail the run */
	}
}

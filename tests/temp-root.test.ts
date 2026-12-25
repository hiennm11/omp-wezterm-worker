/**
 * The temp root of a test run.
 *
 * The module `tests/temp-root.ts` gives the test process a temp root of its
 * own. The root sits in the temp folder of the machine. The module removes
 * the root when the process exits.
 *
 * The test proves the temp root cleanup and the default-database guard. A test
 * that asks for a temp directory gets one inside the root. The root is gone
 * when the process that made it exits. Opening a database inside the default
 * state directory throws and fails the process even when caught.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { test } from "node:test";

/** The root of the repository that holds the module under test. */
const ROOT = join(import.meta.dirname, "..");

/** The code of the child that creates a temp directory. */
const PROBE = [
	'import { mkdtempSync } from "node:fs";',
	'import { tmpdir } from "node:os";',
	'import { join } from "node:path";',
	'process.stdout.write(mkdtempSync(join(tmpdir(), "wt-probe-")));',
].join("\n");

/** The code of the child that opens a SQLite database at TARGET_DB. */
const OPEN_DB = [
	'import { DatabaseSync } from "node:sqlite";',
	"const db = new DatabaseSync(process.env.TARGET_DB);",
	"db.close();",
].join("\n");

/** The test file that opens TARGET_DB inside a catch block. */
const CAUGHT_OPEN_TEST = [
	'import { DatabaseSync } from "node:sqlite";',
	'import { test } from "node:test";',
	'test("catches the database open error", () => {',
	"	try {",
	"		const db = new DatabaseSync(process.env.TARGET_DB);",
	"		db.close();",
	"	} catch {",
	"		// swallow the error to prove the process still fails",
	"	}",
	"});",
].join("\n");

/** The code of the child that prints the pane environment after loading temp-root. */
const READ_PANE_ENV = [
	'import { existsSync } from "node:fs";',
	'import { tmpdir } from "node:os";',
	"process.stdout.write(JSON.stringify({",
	"	HERDR_ENV: process.env.HERDR_ENV ?? null,",
	"	HERDR_WORKSPACE_ID: process.env.HERDR_WORKSPACE_ID ?? null,",
	"	HERDR_PANE_ID: process.env.HERDR_PANE_ID ?? null,",
	"	HERDR_TAB_ID: process.env.HERDR_TAB_ID ?? null,",
	"	HERDR_SOCKET_PATH: process.env.HERDR_SOCKET_PATH ?? null,",
	"	socketExists: process.env.HERDR_SOCKET_PATH ? existsSync(process.env.HERDR_SOCKET_PATH) : null,",
	"	WEZTERM_PANE: process.env.WEZTERM_PANE ?? null,",
	"	WEZTERM_UNIX_SOCKET: process.env.WEZTERM_UNIX_SOCKET ?? null,",
	"	tempRoot: tmpdir(),",
	"}));",
].join("\n");

function withFakeHome(fn: (fakeHome: string) => void): void {
	const fakeHome = mkdtempSync(join(tmpdir(), "wt-home-"));
	try {
		fn(fakeHome);
	} finally {
		rmSync(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
}

function fakeHomeEnv(fakeHome: string, targetDb: string): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = {
		...process.env,
		USERPROFILE: fakeHome,
		HOME: fakeHome,
		TARGET_DB: targetDb,
	};
	// Remove NODE_TEST_CONTEXT so a nested `node --test` child does not skip running files.
	delete env.NODE_TEST_CONTEXT;
	return env;
}

test("a test that imports the temp root writes its temp files under the temp root", () => {
	const child = spawnSync(
		process.execPath,
		["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", PROBE],
		{ cwd: ROOT, encoding: "utf8" },
	);
	const path = child.stdout.trim();
	try {
		assert.equal(child.status, 0, `the child did not start: ${child.stderr}`);
		assert.ok(path, "the child printed no path");
		const root = dirname(path);
		assert.ok(basename(root).startsWith("wt-run-"), `the path is not under a temp root: ${path}`);
		assert.equal(existsSync(root), false, `the temp root stayed behind: ${root}`);
	} finally {
		if (path) rmSync(path, { recursive: true, force: true });
	}
});

test("opening the default database throws and names the file", () => {
	withFakeHome((fakeHome) => {
		const defaultStateDir = join(fakeHome, ".omp", "agent", "wezterm-workers");
		mkdirSync(defaultStateDir, { recursive: true });
		const dbFile = join(defaultStateDir, "lifecycle.db");
		const child = spawnSync(
			process.execPath,
			["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", OPEN_DB],
			{ cwd: ROOT, encoding: "utf8", env: fakeHomeEnv(fakeHome, dbFile) },
		);
		assert.notEqual(child.status, 0, "the guard must fail the process");
		assert.ok(child.stderr.includes(dbFile), `stderr must name the file: ${child.stderr}`);
		assert.ok(child.stderr.includes("stateDir"), `stderr must mention stateDir: ${child.stderr}`);
	});
});

test("opening the default database with different letter case is refused on Windows", {
	skip: process.platform !== "win32",
}, () => {
	withFakeHome((fakeHome) => {
		const defaultStateDir = join(fakeHome, ".omp", "agent", "wezterm-workers");
		mkdirSync(defaultStateDir, { recursive: true });
		const dbFile = join(defaultStateDir, "lifecycle.db").toUpperCase();
		const child = spawnSync(
			process.execPath,
			["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", OPEN_DB],
			{ cwd: ROOT, encoding: "utf8", env: fakeHomeEnv(fakeHome, dbFile) },
		);
		assert.notEqual(child.status, 0, "the guard must ignore letter case on Windows");
		assert.ok(child.stderr.includes(dbFile), `stderr must name the file: ${child.stderr}`);
	});
});

test("a caught default database open still fails a node --test process", () => {
	withFakeHome((fakeHome) => {
		const defaultStateDir = join(fakeHome, ".omp", "agent", "wezterm-workers");
		mkdirSync(defaultStateDir, { recursive: true });
		const dbFile = join(defaultStateDir, "lifecycle.db");
		const testFile = join(fakeHome, "caught.test.mjs");
		writeFileSync(testFile, CAUGHT_OPEN_TEST, "utf8");
		const child = spawnSync(process.execPath, ["--test", "--import", "./tests/temp-root.ts", testFile], {
			cwd: ROOT,
			encoding: "utf8",
			env: fakeHomeEnv(fakeHome, dbFile),
		});
		const output = `${child.stdout}\n${child.stderr}`;
		const escapedDbFile = dbFile.replaceAll("\\", "\\\\");
		assert.notEqual(child.status, 0, "a caught guard error must still fail node --test");
		assert.ok(
			output.includes(dbFile) || output.includes(escapedDbFile),
			`output must name the file: ${output}`,
		);
	});
});

test("opening a database in a temporary directory works", () => {
	withFakeHome((fakeHome) => {
		const tempStateDir = join(fakeHome, "isolated-state");
		mkdirSync(tempStateDir, { recursive: true });
		const dbFile = join(tempStateDir, "lifecycle.db");
		const child = spawnSync(
			process.execPath,
			["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", OPEN_DB],
			{ cwd: ROOT, encoding: "utf8", env: fakeHomeEnv(fakeHome, dbFile) },
		);
		assert.equal(child.status, 0, `unexpected failure: ${child.stderr}`);
	});
});

test("opening a database in a sibling folder with the same prefix works", () => {
	withFakeHome((fakeHome) => {
		const siblingDir = join(fakeHome, ".omp", "agent", "wezterm-workers-copy");
		mkdirSync(siblingDir, { recursive: true });
		const dbFile = join(siblingDir, "lifecycle.db");
		const child = spawnSync(
			process.execPath,
			["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", OPEN_DB],
			{ cwd: ROOT, encoding: "utf8", env: fakeHomeEnv(fakeHome, dbFile) },
		);
		assert.equal(child.status, 0, `unexpected failure: ${child.stderr}`);
	});
});

function assertFakeHerdrEnv(env: NodeJS.ProcessEnv): void {
	const child = spawnSync(
		process.execPath,
		["--import", "./tests/temp-root.ts", "--input-type=module", "--eval", READ_PANE_ENV],
		{ cwd: ROOT, encoding: "utf8", env },
	);
	assert.equal(child.status, 0, `the child did not start: ${child.stderr}`);
	const seen = JSON.parse(child.stdout) as {
		HERDR_ENV: string | null;
		HERDR_WORKSPACE_ID: string | null;
		HERDR_PANE_ID: string | null;
		HERDR_TAB_ID: string | null;
		HERDR_SOCKET_PATH: string | null;
		socketExists: boolean | null;
		WEZTERM_PANE: string | null;
		WEZTERM_UNIX_SOCKET: string | null;
		tempRoot: string;
	};
	assert.equal(seen.HERDR_ENV, "1");
	assert.equal(seen.HERDR_WORKSPACE_ID, "w1");
	assert.equal(seen.HERDR_PANE_ID, "w1:p1");
	assert.equal(seen.HERDR_TAB_ID, "w1:t1");
	assert.equal(seen.WEZTERM_PANE, null);
	assert.equal(seen.WEZTERM_UNIX_SOCKET, null);
	assert.ok(seen.HERDR_SOCKET_PATH, "HERDR_SOCKET_PATH must be set");
	assert.equal(
		dirname(seen.HERDR_SOCKET_PATH),
		seen.tempRoot,
		`HERDR_SOCKET_PATH must sit inside the temp root: ${seen.HERDR_SOCKET_PATH}`,
	);
	assert.equal(seen.socketExists, false, "HERDR_SOCKET_PATH must not exist");
}

test("temp-root replaces caller Herdr and WezTerm variables with the fixed fake environment", () => {
	assertFakeHerdrEnv({
		...process.env,
		HERDR_ENV: "0",
		HERDR_WORKSPACE_ID: "w99",
		HERDR_PANE_ID: "w99:p99",
		HERDR_TAB_ID: "w99:t99",
		HERDR_SOCKET_PATH: "/real/herdr.sock",
		WEZTERM_PANE: "42",
		WEZTERM_UNIX_SOCKET: "/real/gui-sock-42",
	});
});

test("temp-root sets the fixed fake Herdr environment when the caller sets none", () => {
	const env: NodeJS.ProcessEnv = { ...process.env };
	delete env.HERDR_ENV;
	delete env.HERDR_WORKSPACE_ID;
	delete env.HERDR_PANE_ID;
	delete env.HERDR_TAB_ID;
	delete env.HERDR_SOCKET_PATH;
	delete env.WEZTERM_PANE;
	assertFakeHerdrEnv(env);
});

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

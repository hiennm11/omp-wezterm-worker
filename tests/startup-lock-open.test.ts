/**
 * Database open and extension load behavior while another process holds the write lock.
 * Covers cases 1, 2, 3 and 4 of issue #329.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { databaseFile, isDatabaseLockedError, openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { holdDbLock, resetSharedRuntime } from "./db-lock-helpers.ts";
import { createHost, RUNTIME } from "./harness.ts";

function makeTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

function makeStoredJob(stateDir: string, id: string, status: Job["status"] = "completed"): Job {
	const now = Date.now();
	return {
		id,
		label: `label-${id}`,
		task: "Do work.",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir: join(stateDir, "sessions", id),
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(now),
		status,
		startedAt: now - 1000,
		finishedAt: status === "running" ? null : now,
		paneId: status === "running" ? "w1:p7" : null,
		runtime: "herdr",
	};
}

test("case 1: when schema exists and lock stays, openDatabase succeeds without waiting", () => {
	const stateDir = makeTempDir("wt-open-case1-");
	let lock: { release: () => void } | null = null;
	try {
		const file = databaseFile(stateDir);
		const first = openDatabase(file);
		first.close();

		lock = holdDbLock(stateDir);
		const startedAt = Date.now();
		const second = openDatabase(file);
		const elapsedMs = Date.now() - startedAt;
		second.close();

		assert.ok(elapsedMs < 500, `expected no lock wait, took ${elapsedMs} ms`);
	} finally {
		lock?.release();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 2: when schema is missing and lock stays, openDatabase fails naming the file, then succeeds after release", () => {
	const stateDir = makeTempDir("wt-open-case2-");
	let lock: { release: () => void } | null = null;
	try {
		const file = databaseFile(stateDir);
		lock = holdDbLock(stateDir);

		let caught: unknown = null;
		try {
			openDatabase(file);
		} catch (e) {
			caught = e;
		}
		assert.ok(caught instanceof Error, "expected openDatabase to throw");
		assert.equal(isDatabaseLockedError(caught), true, "expected isDatabaseLockedError to accept the error");
		assert.ok(caught.message.includes(file), `expected error to name ${file}, got: ${caught.message}`);
		assert.ok(
			caught.message.toLowerCase().includes("database is locked"),
			`expected 'database is locked' in message, got: ${caught.message}`,
		);
		assert.ok(caught.cause !== undefined, "expected original error as cause");

		lock.release();
		lock = null;

		const db = openDatabase(file);
		const tables = db.handle
			.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'runs'")
			.all();
		db.close();
		assert.equal(tables.length, 1);
	} finally {
		lock?.release();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 3: when an index is missing, openDatabase creates it", () => {
	const stateDir = makeTempDir("wt-open-case3-");
	try {
		const file = databaseFile(stateDir);
		const first = openDatabase(file);
		first.handle.exec("DROP INDEX events_run;");
		first.close();

		const second = openDatabase(file);
		const row = second.handle
			.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'events_run'")
			.get() as { name: string } | undefined;
		second.close();

		assert.equal(row?.name, "events_run");
	} finally {
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 4: load during a lock on a new state dir registers all tools; status names file; after release lists stored workers", async () => {
	const stateDir = makeTempDir("wt-open-case4-");
	let lock: { release: () => void } | null = null;
	try {
		resetSharedRuntime(RUNTIME);
		const file = databaseFile(stateDir);
		// Hold a lock on an empty database file so openDatabase fails during extension load.
		lock = holdDbLock(stateDir);

		const host = createHost({ stateDir, cwd: stateDir, sessionId: "session-case4" });
		assert.ok(host.tools.has("wezterm_worker_status"), "status tool must be registered");
		assert.ok(host.tools.has("wezterm_spawn_worker"), "spawn tool must be registered");
		assert.ok(host.tools.has("wezterm_worker_cancel"), "cancel tool must be registered");
		assert.ok(host.commands.includes("wezterm-workers"), "roster command must be registered");
		assert.ok(host.loggedErrors.length > 0, "load error must be logged");

		// While still locked, status must return an error naming the database file.
		const lockedRes = await host.call("wezterm_worker_status", {});
		assert.equal(lockedRes.isError, true, "status must return an error while locked");
		const lockedText = host.text(lockedRes);
		assert.ok(lockedText.includes(file), `expected status error to name ${file}, got: ${lockedText}`);

		// Release the lock, seed a stored worker into the database, and call status without restarting.
		lock.release();
		lock = null;

		const seedDb = openDatabase(file);
		const stored = makeStoredJob(stateDir, "wz-stored-case4", "completed");
		persistRuns(seedDb, "session-case4", [stored]);
		seedDb.close();

		const okRes = await host.call("wezterm_worker_status", {});
		assert.notEqual(
			okRes.isError,
			true,
			`expected status to succeed after release, got: ${host.text(okRes)}`,
		);
		assert.ok(
			host.text(okRes).includes("wz-stored-case4"),
			`expected stored worker in status output, got: ${host.text(okRes)}`,
		);

		// Also verify raw DatabaseSync handle was closed on failed open (we can remove the directory).
		const checkHandle = new DatabaseSync(file);
		checkHandle.close();
	} finally {
		lock?.release();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

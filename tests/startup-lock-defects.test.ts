/**
 * Regression tests for the four defects found in commit ddfa2c6 (issue #329).
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { handoverFile, writeHandover } from "../extensions/lib/bridge-handover.ts";
import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership, readOwnership, releaseOwnership } from "../extensions/lib/ownership.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { flushWriteSteps } from "../extensions/lib/write-retry.ts";
import {
	flushAsync,
	holdDbLock,
	manualSessionContext,
	resetSharedRuntime,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";
import { createHost, RUNTIME } from "./harness.ts";

const SESSION_A = "session-def-a";
const SESSION_B = "session-def-b";
const SESSION_X = "session-def-x";
const PROCESS_START = "2026-11-05T01:00:00.000Z";

function makeJob(stateDir: string, id: string, paneId = "w1:p7", overrides: Partial<Job> = {}): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	const now = Date.now();
	return {
		id,
		label: id,
		task: "Do work.",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir,
		sessionFile: writeMinimalTranscript(sessionDir, now - 5_000),
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(now),
		status: "running",
		startedAt: now - 5_000,
		paneId,
		runtime: "herdr",
		...overrides,
	};
}

function configureMocks(panes: string[] = ["w1:p7", "w1:p8"]) {
	RUNTIME.processStartedAt = PROCESS_START;
	RUNTIME.sessionLeaseHeld = async () => false;
	RUNTIME.exec = async (_bin, args) => ({
		code: 0,
		stdout: args.join(" ").includes("Get-CimInstance") ? "[]" : PROCESS_START,
		stderr: "",
	});
	RUNTIME.herdr = async (args) => ({
		code: 0,
		stdout:
			args[0] === "pane" && args[1] === "list"
				? JSON.stringify({ result: { panes: panes.map((pane_id) => ({ pane_id })) } })
				: "",
		stderr: "",
	});
}

test("defect 1: a switch during a running recovery pass still runs the new recovery and attaches its worker", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-def1-"));
	const timersA = manualSessionContext(stateDir, SESSION_A);
	const timersB = manualSessionContext(stateDir, SESSION_B);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const jobA = makeJob(stateDir, "wz-def1-a", "w1:p7");
		const jobB = makeJob(stateDir, "wz-def1-b", "w1:p8");
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		acquireOwnership(db, taskKey(jobA.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		acquireOwnership(db, taskKey(jobB.id), SESSION_B, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [jobA]);
		persistRuns(db, SESSION_B, [jobB]);
		db.close();

		configureMocks(["w1:p7", "w1:p8"]);
		const gate = Promise.withResolvers<void>();
		const entered = Promise.withResolvers<void>();
		let pausedOnce = false;
		const origExec = RUNTIME.exec;
		RUNTIME.exec = async (bin, args, cwd, env) => {
			if (!pausedOnce && args.join(" ").includes("Get-CimInstance")) {
				pausedOnce = true;
				entered.resolve();
				await gate.promise;
			}
			return origExec(bin, args, cwd, env);
		};

		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		const startPromise = host.fire("session_start", timersA.ctx);
		await entered.promise;

		// Switch to session B while session A's recovery pass is paused at an await.
		const switchPromise = host.fire("session_switch", timersB.ctx);
		await flushAsync();
		gate.resolve();
		await Promise.all([startPromise, switchPromise]);

		assert.equal(RUNTIME.sessionId, SESSION_B);
		assert.equal(RUNTIME.monitors.has(jobB.id), true, "worker of session B must have a monitor");
		assert.equal(RUNTIME.monitors.has(jobA.id), false, "worker of session A must not be monitored");
		assert.equal(RUNTIME.recovery.plan, null, "new recovery plan must finish");
	} finally {
		timersA.dispose();
		timersB.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("defect 2: switching A -> B -> A during a lock supervises A's worker in both timer orders", async () => {
	for (const order of ["release-first", "recovery-first"] as const) {
		const stateDir = mkdtempSync(join(tmpdir(), `wt-def2-${order}-`));
		let lock: { release: () => void } | null = null;
		const timersA = manualSessionContext(stateDir, SESSION_A);
		const timersB = manualSessionContext(stateDir, SESSION_B);
		try {
			resetSharedRuntime(RUNTIME);
			const now = Date.now();
			const jobA = makeJob(stateDir, "wz-def2-a", "w1:p7");
			const db = openDatabase(databaseFile(stateDir));
			db.setMeta("schema_version", "1");
			acquireOwnership(db, taskKey(jobA.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
			persistRuns(db, SESSION_A, [jobA]);
			db.close();

			configureMocks(["w1:p7"]);
			const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
			await host.fire("session_start", timersA.ctx);
			assert.equal(RUNTIME.monitors.has(jobA.id), true);

			lock = holdDbLock(stateDir);
			await host.fire("session_switch", timersB.ctx);
			await host.fire("session_switch", timersA.ctx);
			lock.release();
			lock = null;

			if (order === "release-first") {
				flushWriteSteps(RUNTIME);
				timersA.runAll(5000);
				await flushAsync();
			} else {
				timersA.runAll(5000);
				await flushAsync();
				flushWriteSteps(RUNTIME);
			}

			assert.equal(RUNTIME.monitors.has(jobA.id), true, `${order}: worker must have a monitor`);
			const owner = readOwnership(RUNTIME.openDb(), taskKey(jobA.id)).owner;
			assert.equal(owner?.phase, "active", `${order}: ownership row must be active`);
			assert.equal(owner?.sessionId, SESSION_A, `${order}: ownership row must belong to session A`);
		} finally {
			lock?.release();
			timersA.dispose();
			timersB.dispose();
			resetSharedRuntime(RUNTIME);
			rmSync(stateDir, { recursive: true, force: true });
		}
	}
});

test("defect 2 guard: user releasing a worker while its recovery step waits stops attachment on retry", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-def2-user-"));
	let lock: { release: () => void } | null = null;
	const timersA = manualSessionContext(stateDir, SESSION_A);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const jobA = makeJob(stateDir, "wz-def2-user", "w1:p7");
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		acquireOwnership(db, taskKey(jobA.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [jobA]);
		db.close();

		configureMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timersA.ctx);
		lock.release();
		lock = null;

		// User explicitly releases the worker after recovery began.
		const liveDb = RUNTIME.openDb();
		const owner = readOwnership(liveDb, taskKey(jobA.id)).owner;
		assert.ok(owner);
		const released = releaseOwnership(
			liveDb,
			taskKey(jobA.id),
			owner.sessionId,
			owner.generation,
			Date.now() + 50,
		);
		assert.equal(released.ok, true);

		timersA.runAll(5000);
		await flushAsync();

		assert.equal(RUNTIME.monitors.has(jobA.id), false, "user-released worker must not be attached on retry");
		assert.equal(readOwnership(liveDb, taskKey(jobA.id)).owner?.phase, "released");
	} finally {
		lock?.release();
		timersA.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("defect 3: shutdown of session A during a lock keeps session X's handover and closes session A's bridge", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-def3-"));
	let lock: { release: () => void } | null = null;
	const timersA = manualSessionContext(stateDir, SESSION_A);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const jobA = makeJob(stateDir, "wz-def3-a", "w1:p7", { backend: "claude" });
		const jobX = makeJob(stateDir, "wz-def3-x", "w1:p8", { backend: "claude" });
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		acquireOwnership(db, taskKey(jobA.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		acquireOwnership(
			db,
			taskKey(jobX.id),
			SESSION_X,
			process.pid + 999,
			"2026-11-05T02:00:00.000Z",
			now - 5_000,
		);
		persistRuns(db, SESSION_A, [jobA]);
		persistRuns(db, SESSION_X, [jobX]);
		db.close();

		configureMocks(["w1:p7", "w1:p8"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timersA.ctx);

		// session_start already started session A's bridge and wrote its handover.
		assert.equal(RUNTIME.bridges.has(jobA.id), true, "session A bridge must exist before shutdown");
		assert.equal(
			existsSync(handoverFile(jobA.sessionDir)),
			true,
			"session A handover must exist before shutdown",
		);
		writeHandover(jobX.sessionDir, { url: "http://127.0.0.1:9999", token: "tok-x" });

		// Make jobA dirty so rt.persist() hits the lock first during shutdown.
		const liveA = RUNTIME.jobs.get(jobA.id);
		assert.ok(liveA);
		liveA.turns += 1;

		lock = holdDbLock(stateDir);
		await host.fire("session_shutdown", timersA.ctx);

		assert.equal(RUNTIME.bridges.has(jobA.id), false, "session A bridge must be closed on shutdown");
		assert.equal(existsSync(handoverFile(jobA.sessionDir)), false, "session A handover must be cleared");
		assert.equal(existsSync(handoverFile(jobX.sessionDir)), true, "session X handover must remain untouched");
	} finally {
		lock?.release();
		for (const bridge of RUNTIME.bridges.values()) await bridge.close();
		RUNTIME.bridges.clear();
		timersA.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("defect 4: a second extension load on the same stateDir keeps the live job object after a failed first load", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-def4-"));
	let lock: { release: () => void } | null = null;
	try {
		resetSharedRuntime(RUNTIME);
		// Hold a lock on a brand-new empty DB so the first extension load fails.
		lock = holdDbLock(stateDir);
		createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		lock.release();
		lock = null;

		// A live job starts in this session and is persisted to the database.
		const liveJob = makeJob(stateDir, "wz-def4-live", "w1:p7");
		RUNTIME.jobs.set(liveJob.id, liveJob);
		const db = RUNTIME.openDb();
		acquireOwnership(db, taskKey(liveJob.id), SESSION_A, process.pid, PROCESS_START, Date.now());
		RUNTIME.persist();

		// OMP loads the extension a second time (e.g. for a subagent) on the same stateDir.
		createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });

		assert.strictEqual(
			RUNTIME.jobs.get(liveJob.id),
			liveJob,
			"second load on the same stateDir must keep the exact same live job object",
		);
	} finally {
		lock?.release();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

/**
 * Session switch, task release, and session shutdown under database locks.
 * Covers cases 12, 13, 14, 15, 16 and 17 of issue #329.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { acquireTask, bindSession, taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership, type OwnerPhase, readOwnership } from "../extensions/lib/ownership.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";
import { releaseSessionTasks } from "../extensions/lib/session-release.ts";
import { flushWriteSteps } from "../extensions/lib/write-retry.ts";
import {
	flushAsync,
	holdDbLock,
	holdShortDbLock,
	manualSessionContext,
	resetSharedRuntime,
	spyBeginImmediate,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";
import { createHost, RUNTIME } from "./harness.ts";

const SESSION_A = "session-sw-a";
const SESSION_B = "session-sw-b";
const PROCESS_START = "2026-11-05T01:00:00.000Z";

function makeRunningJob(stateDir: string, id: string, paneId = "w1:p7"): Job {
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
	};
}

function configureMocks(panes: string[] = ["w1:p7", "w1:p8"]) {
	RUNTIME.processStartedAt = PROCESS_START;
	RUNTIME.sessionLeaseHeld = async () => false;
	RUNTIME.exec = async (_bin, args) => {
		if (args.join(" ").includes("Get-CimInstance")) return { code: 0, stdout: "[]", stderr: "" };
		return { code: 0, stdout: PROCESS_START, stderr: "" };
	};
	RUNTIME.herdr = async (args) => {
		if (args[0] === "pane" && args[1] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { panes: panes.map((pane_id) => ({ pane_id })) } }),
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};
}

function readPhase(stateDir: string, jobId: string): OwnerPhase | null {
	const db = openDatabase(databaseFile(stateDir));
	try {
		return readOwnership(db, taskKey(jobId)).owner?.phase ?? null;
	} finally {
		db.close();
	}
}

test("case 12: switch during lock binds new session and stops old monitors; after release old rows become released", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case12-"));
	let lock: { release: () => void } | null = null;
	const timersA = manualSessionContext(stateDir, SESSION_A);
	const timersB = manualSessionContext(stateDir, SESSION_B);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const j1 = makeRunningJob(stateDir, "wz-c12-1", "w1:p7");
		const j2 = makeRunningJob(stateDir, "wz-c12-2", "w1:p8");
		acquireOwnership(db, taskKey(j1.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		acquireOwnership(db, taskKey(j2.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [j1, j2]);
		db.close();

		configureMocks(["w1:p7", "w1:p8"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timersA.ctx);
		assert.equal(RUNTIME.monitors.has(j1.id), true);
		assert.equal(RUNTIME.monitors.has(j2.id), true);

		lock = holdDbLock(stateDir);
		await host.fire("session_switch", timersB.ctx);

		assert.equal(RUNTIME.sessionId, SESSION_B, "new session must be bound even when release hits lock");
		assert.equal(RUNTIME.monitors.has(j1.id), false, "old monitor 1 must stop");
		assert.equal(RUNTIME.monitors.has(j2.id), false, "old monitor 2 must stop");

		lock.release();
		lock = null;

		flushWriteSteps(RUNTIME);
		assert.equal(readPhase(stateDir, j1.id), "released", "old row 1 must become released after retry");
		assert.equal(readPhase(stateDir, j2.id), "released", "old row 2 must become released after retry");
	} finally {
		lock?.release();
		timersA.dispose();
		timersB.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 13: switching away and back before the deferred release runs does not release the task", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case13-"));
	let lock: { release: () => void } | null = null;
	const timersA = manualSessionContext(stateDir, SESSION_A);
	const timersB = manualSessionContext(stateDir, SESSION_B);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const j1 = makeRunningJob(stateDir, "wz-c13-1", "w1:p7");
		acquireOwnership(db, taskKey(j1.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [j1]);
		db.close();

		configureMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timersA.ctx);

		// Switch A -> B while locked so release of A's generation is deferred.
		lock = holdDbLock(stateDir);
		await host.fire("session_switch", timersB.ctx);
		assert.equal(RUNTIME.sessionId, SESSION_B, "must bind session B during locked switch");
		assert.ok(RUNTIME.pendingWrites.size > 0, "deferred release step must be queued");
		lock.release();
		lock = null;

		// Switch back B -> A before the deferred release step runs; A acquires a new generation.
		await host.fire("session_switch", timersA.ctx);
		assert.equal(readPhase(stateDir, j1.id), "active");

		// Now flush deferred write steps; the stale release for old generation must not release the task.
		flushWriteSteps(RUNTIME);
		assert.equal(readPhase(stateDir, j1.id), "active", "stale release must not release re-acquired task");
	} finally {
		lock?.release();
		timersA.dispose();
		timersB.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 14: a lock during release never leaves a row in phase releasing", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case14-"));
	const locker = { release: () => {} };
	try {
		const rt = createRuntime();
		rt.config.stateDir = stateDir;
		rt.sessionId = SESSION_A;
		rt.processStartedAt = PROCESS_START;
		const now = Date.now();
		const j1 = makeRunningJob(stateDir, "wz-c14-1", "w1:p7");
		rt.jobs.set(j1.id, j1);
		const db = rt.openDb();
		acquireOwnership(db, taskKey(j1.id), SESSION_A, rt.processId, PROCESS_START, now - 5_000);

		// Count BEGIN IMMEDIATE calls during releaseSessionTasks; lock before the second if there is one.
		let txCount = 0;
		const origExec = db.handle.exec.bind(db.handle);
		db.handle.exec = ((sql: string) => {
			if (/^\s*BEGIN\s+IMMEDIATE\b/i.test(sql)) {
				txCount += 1;
				if (txCount === 2) locker.release = holdDbLock(stateDir).release;
			}
			return origExec(sql);
		}) as typeof db.handle.exec;

		await releaseSessionTasks(rt);
		db.handle.exec = origExec;

		assert.equal(txCount, 1, "release of one task must run in a single transaction");
		assert.notEqual(readOwnership(db, taskKey(j1.id)).owner?.phase, "releasing");
		assert.equal(readOwnership(db, taskKey(j1.id)).owner?.phase, "released");
		rt.closeDb();
	} finally {
		locker.release();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 15: shutdown during a short lock releases the tasks", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case15-"));
	const timers = manualSessionContext(stateDir, SESSION_A);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const j1 = makeRunningJob(stateDir, "wz-c15-1", "w1:p7");
		acquireOwnership(db, taskKey(j1.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [j1]);
		db.close();

		configureMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timers.ctx);

		const shortLock = await holdShortDbLock(stateDir, 300);
		await host.fire("session_shutdown", timers.ctx);
		await shortLock.done;

		assert.equal(readPhase(stateDir, j1.id), "released", "short lock must still release task at shutdown");
	} finally {
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 16: shutdown while lock stays causes one lock wait, closes db, and a new process adopts when old is gone", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case16-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION_A);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const j1 = makeRunningJob(stateDir, "wz-c16-1", "w1:p7");
		const j2 = makeRunningJob(stateDir, "wz-c16-2", "w1:p8");
		acquireOwnership(db, taskKey(j1.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		acquireOwnership(db, taskKey(j2.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [j1, j2]);
		db.close();

		configureMocks(["w1:p7", "w1:p8"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timers.ctx);

		// Make j1 dirty so persist would also try to write if not skipped.
		const liveJob = RUNTIME.jobs.get(j1.id);
		assert.ok(liveJob);
		liveJob.turns += 1;

		const spy = spyBeginImmediate(RUNTIME.openDb());
		lock = holdDbLock(stateDir);
		await host.fire("session_shutdown", timers.ctx);

		assert.equal(spy.count(), 1, "shutdown must stop after one lock wait");
		assert.equal(RUNTIME.db, null, "database handle must be closed on shutdown");
		assert.equal(RUNTIME.monitors.size, 0, "monitors must be cleared on shutdown");
		assert.ok(
			host.loggedErrors.some((msg) => msg.includes("release") || msg.includes("persist")),
			`expected skipped step in error log, got: ${host.loggedErrors.join("; ")}`,
		);

		lock.release();
		lock = null;

		// A new process adopts the active worker when the old process is confirmed gone.
		const fresh = createRuntime(async (_bin, args) => {
			if (args.join(" ").includes("Get-CimInstance")) return { code: 0, stdout: "[]", stderr: "" };
			// Report empty start time for old pid (process exited), and a new start time for fresh pid.
			if (args.join(" ").includes(String(process.pid))) return { code: 0, stdout: "", stderr: "" };
			return { code: 0, stdout: "2026-11-05T02:00:00.000Z", stderr: "" };
		});
		fresh.config.stateDir = stateDir;
		fresh.processId = process.pid + 1;
		fresh.processStartedAt = "2026-11-05T02:00:00.000Z";
		try {
			bindSession(fresh, { getSessionId: () => SESSION_A });
			const acq = await acquireTask(fresh, j1.id);
			assert.equal(acq.acquired, true, acq.acquired ? "" : acq.reason);
		} finally {
			fresh.closeDb();
		}
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 17: an old poll pause does not stop the release at shutdown", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-sw-case17-"));
	const timers = manualSessionContext(stateDir, SESSION_A);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const j1 = makeRunningJob(stateDir, "wz-c17-1", "w1:p7");
		acquireOwnership(db, taskKey(j1.id), SESSION_A, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION_A, [j1]);
		db.close();

		configureMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION_A });
		await host.fire("session_start", timers.ctx);

		// Simulate an active poll pause from an earlier lock that is now gone.
		RUNTIME.pausePolls();
		await host.fire("session_shutdown", timers.ctx);
		await flushAsync();

		assert.equal(readPhase(stateDir, j1.id), "released", "old poll pause must not skip release at shutdown");
	} finally {
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

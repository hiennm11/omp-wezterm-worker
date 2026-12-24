/**
 * Session start recovery behavior under database locks and step errors.
 * Covers cases 5, 6, 7, 8, 9 and 10 of issue #329.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readAttempt, reserveAttempt } from "../extensions/lib/attempts.ts";
import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { readStopIntent, recordStopIntent } from "../extensions/lib/stop-intent.ts";
import {
	flushAsync,
	holdDbLock,
	manualSessionContext,
	resetSharedRuntime,
	spyBeginImmediate,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";
import { createHost, RUNTIME } from "./harness.ts";

const SESSION = "session-recovery-test";
const PROCESS_START = "2026-11-05T01:00:00.000Z";

function makeJob(stateDir: string, id: string, overrides: Partial<Job> = {}): Job {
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
		paneId: "w1:p7",
		runtime: "herdr",
		...overrides,
	};
}

function configureRuntimeMocks(panes: string[] = ["w1:p7", "w1:p8", "w1:p9"]) {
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

function seedDb(
	stateDir: string,
	jobs: Job[],
	options: { schemaVersion?: boolean; replaySince?: number } = {},
) {
	const db = openDatabase(databaseFile(stateDir));
	const now = Date.now();
	if (options.schemaVersion !== false) db.setMeta("schema_version", "1");
	if (options.replaySince !== undefined) db.setMeta("delivery_replay_since", String(options.replaySince));
	for (const job of jobs) {
		acquireOwnership(db, taskKey(job.id), SESSION, process.pid, PROCESS_START, now - 5_000);
	}
	persistRuns(db, SESSION, jobs);
	db.close();
}

test("case 5: lock during start; after release and one retry, running worker has monitor and stored result arrives once", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case5-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const running = makeJob(stateDir, "wz-c5-run", { status: "running", paneId: "w1:p7" });
		const finished = makeJob(stateDir, "wz-c5-done", {
			status: "completed",
			result: "CASE5-RESULT",
			finishedAt: now - 1_000,
			paneId: null,
		});
		seedDb(stateDir, [running, finished], { replaySince: now - 60_000 });

		configureRuntimeMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timers.ctx);
		assert.equal(RUNTIME.sessionId, SESSION, "session identity must be bound before first step");
		assert.equal(RUNTIME.monitors.has(running.id), false, "no monitor while locked");
		assert.equal(host.delivered.length, 0, "no result delivered while locked");

		lock.release();
		lock = null;

		timers.runAll(5000);
		await flushAsync();

		assert.equal(RUNTIME.monitors.has(running.id), true, "running worker must have a monitor after retry");
		assert.equal(host.delivered.length, 1, "stored result must arrive once");
		assert.ok(host.delivered[0]?.includes("CASE5-RESULT"));
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 6: a non-lock error in one recovery step still runs all later steps (tested for two steps)", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case6-"));
	const timers1 = manualSessionContext(stateDir, SESSION);
	const timers2 = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const running = makeJob(stateDir, "wz-c6-run", { status: "running", paneId: "w1:p7" });
		const done = makeJob(stateDir, "wz-c6-done", {
			status: "completed",
			result: "CASE6-RESULT-A",
			finishedAt: now - 1_000,
			paneId: null,
		});
		seedDb(stateDir, [running, done], { replaySince: now - 60_000 });

		configureRuntimeMocks(["w1:p7"]);
		const hostA = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });
		RUNTIME.exec = async (_bin, args) => {
			if (args.join(" ").includes("Get-CimInstance")) throw new Error("boom in attempts step");
			return { code: 0, stdout: PROCESS_START, stderr: "" };
		};
		await hostA.fire("session_start", timers1.ctx);
		assert.equal(RUNTIME.monitors.has(running.id), true, "attach must still run after attempts error");
		assert.equal(hostA.delivered.length, 1, "results replay must still run after attempts error");

		resetSharedRuntime(RUNTIME);
		const stateDirB = mkdtempSync(join(tmpdir(), "wt-rec-case6b-"));
		try {
			const doneB = makeJob(stateDirB, "wz-c6-done-b", {
				status: "completed",
				result: "CASE6-RESULT-B",
				finishedAt: now - 1_000,
				paneId: "w1:p7",
			});
			seedDb(stateDirB, [doneB], { replaySince: now - 60_000 });
			const dbB = openDatabase(databaseFile(stateDirB));
			dbB.handle
				.prepare(
					"INSERT INTO resource_groups (id, session_dir, execution_holder, execution_state, disposing, updated_at) VALUES (?, ?, ?, 'held', 0, ?)",
				)
				.run("grp-1", doneB.sessionDir, doneB.id, now - 5_000);
			dbB.close();

			configureRuntimeMocks(["w1:p7"]);
			const hostB = createHost({ stateDir: stateDirB, cwd: stateDirB, sessionId: SESSION });
			RUNTIME.herdr = async () => {
				throw new Error("boom in groups step");
			};
			await hostB.fire("session_start", timers2.ctx);
			assert.equal(hostB.delivered.length, 1, "results replay must still run after groups error");
			assert.ok(hostB.delivered[0]?.includes("CASE6-RESULT-B"));
		} finally {
			resetSharedRuntime(RUNTIME);
			rmSync(stateDirB, { recursive: true, force: true });
		}
	} finally {
		timers1.dispose();
		timers2.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 7: one worker of three cannot attach; the other two still get monitors", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case7-"));
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const j1 = makeJob(stateDir, "wz-c7-1", { paneId: "w1:p7" });
		const j2 = makeJob(stateDir, "wz-c7-2", { paneId: "w1:p8" });
		const j3 = makeJob(stateDir, "wz-c7-3", { paneId: "w1:p9" });
		seedDb(stateDir, [j1, j2, j3]);

		configureRuntimeMocks(["w1:p7", "w1:p8", "w1:p9"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });
		let paneCalls = 0;
		const origHerdr = RUNTIME.herdr;
		RUNTIME.herdr = async (args, env) => {
			if (args[0] === "pane" && args[1] === "list") {
				paneCalls += 1;
				if (paneCalls === 2) throw new Error("pane boom for worker 2");
			}
			return origHerdr(args, env);
		};

		await host.fire("session_start", timers.ctx);
		assert.equal(RUNTIME.monitors.has(j1.id), true, "worker 1 must have a monitor");
		assert.equal(RUNTIME.monitors.has(j2.id), false, "worker 2 failed to attach");
		assert.equal(RUNTIME.monitors.has(j3.id), true, "worker 3 must still have a monitor");
	} finally {
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 8: a lock during start with three workers causes one lock wait per pass", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case8-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const j1 = makeJob(stateDir, "wz-c8-1", { paneId: "w1:p7" });
		const j2 = makeJob(stateDir, "wz-c8-2", { paneId: "w1:p8" });
		const j3 = makeJob(stateDir, "wz-c8-3", { paneId: "w1:p9" });
		seedDb(stateDir, [j1, j2, j3]);

		configureRuntimeMocks(["w1:p7", "w1:p8", "w1:p9"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });
		const spy = spyBeginImmediate(RUNTIME.openDb());

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timers.ctx);
		assert.equal(spy.count(), 1, "first locked pass must attempt only one BEGIN IMMEDIATE");

		spy.reset();
		timers.runAll(5000);
		await flushAsync();
		assert.equal(spy.count(), 1, "second locked pass must attempt only one BEGIN IMMEDIATE");
		spy.restore();
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 9: a late pass touches no new launch attempt, no new stop intent, and no run ended after start", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case9-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const running = makeJob(stateDir, "wz-c9-old", { status: "running", paneId: "w1:p7" });
		seedDb(stateDir, [running], { schemaVersion: false, replaySince: now - 60_000 });

		configureRuntimeMocks(["w1:p7", "w1:p8"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timers.ctx);
		lock.release();
		lock = null;

		const afterStart = Date.now() + 100;
		const liveDb = RUNTIME.openDb();
		reserveAttempt(liveDb, "att-new", "wz-c9-new-launch", afterStart);
		const newRunning = makeJob(stateDir, "wz-c9-new-stop", { status: "running", paneId: "w1:p8" });
		RUNTIME.jobs.set(newRunning.id, newRunning);
		acquireOwnership(liveDb, taskKey(newRunning.id), SESSION, process.pid, PROCESS_START, afterStart);
		recordStopIntent(liveDb, "stop-new", newRunning.id, "cancelled", "cancel", afterStart);

		const endedAfter = makeJob(stateDir, "wz-c9-ended-after", {
			status: "completed",
			result: "ENDED-AFTER-START",
			finishedAt: afterStart,
			paneId: null,
		});
		RUNTIME.jobs.set(endedAfter.id, endedAfter);
		acquireOwnership(liveDb, taskKey(endedAfter.id), SESSION, process.pid, PROCESS_START, afterStart);
		persistRuns(liveDb, SESSION, [newRunning, endedAfter]);

		timers.runAll(5000);
		await flushAsync();

		assert.equal(readAttempt(liveDb, "att-new")?.state, "reserved", "new attempt must stay reserved");
		assert.equal(readStopIntent(liveDb, "stop-new")?.state, "pending", "new stop intent must stay pending");
		assert.equal(host.delivered.length, 0, "run ended after start must not be replayed by late pass");
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 10: user cancels a worker while its step waits; retry does not attach it", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-rec-case10-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const running = makeJob(stateDir, "wz-c10-cancel", { status: "running", paneId: "w1:p7" });
		seedDb(stateDir, [running]);

		configureRuntimeMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timers.ctx);
		lock.release();
		lock = null;

		const job = RUNTIME.jobs.get(running.id);
		assert.ok(job, "job must exist in runtime");
		job.status = "cancelled";
		job.finishedAt = Date.now();
		RUNTIME.persist();

		timers.runAll(5000);
		await flushAsync();

		assert.equal(RUNTIME.monitors.has(running.id), false, "cancelled worker must not be attached on retry");
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

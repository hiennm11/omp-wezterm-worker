/**
 * Database lock tests for cancel, gone pane, poll pause, restart recovery and failed launch.
 */

import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { attachWorker } from "../extensions/lib/attach.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { isActive } from "../extensions/lib/job.ts";
import { stopJob } from "../extensions/lib/lifecycle.ts";
import { countActiveWorkers } from "../extensions/lib/limits.ts";
import { monitorJob } from "../extensions/lib/monitor.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { recoverTask } from "../extensions/lib/recover-task.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { spawnWorker } from "../extensions/lib/spawn.ts";
import { stopIntentsOfRun } from "../extensions/lib/stop-intent.ts";
import {
	createLockTestRuntime,
	dbRunStatus,
	flushAsync,
	holdDbLock,
	seedActiveJob,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";
import { fakeClock } from "./report-reminder-helpers.ts";

test("case 3: a lock during a confirmed cancel ends as cancelled with one stop intent, not failed", async () => {
	const ctx = createLockTestRuntime("wt-lock-cancel-");
	const locker = { release: () => {} };
	try {
		const job = seedActiveJob(ctx.rt, "wz-cancel-lock");
		job.sessionFile = writeMinimalTranscript(job.sessionDir, Date.now() - 5_000);
		ctx.rt.persist();

		// Acquire the DB lock once right as the pane closes so confirmStopIntent/finalizeJob hits it.
		let lockedOnce = false;
		const origHerdr = ctx.rt.herdr;
		ctx.rt.herdr = async (args, env) => {
			const res = await origHerdr(args, env);
			if (args[0] === "pane" && args[1] === "close" && !lockedOnce) {
				lockedOnce = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return res;
		};

		const deliver = createDeliver(ctx.rt);
		monitorJob(ctx.rt, job, deliver);

		await assert.rejects(() => stopJob(ctx.rt, job, "cancelled", "Cancelled by the main agent"));
		assert.equal(job.status, "running", "job stays running while lock prevents commit");
		assert.equal(job.pendingStop?.status, "cancelled", "pendingStop must survive lock rollback");
		assert.equal(dbRunStatus(ctx.rt, job.id), "running");

		// A poll while still locked must not end the run as failed via pane-gone check.
		ctx.runTicks();
		await flushAsync();
		assert.equal(job.status, "running");
		assert.equal(job.pendingStop?.status, "cancelled");

		locker.release();
		ctx.rt.pollPausedUntil = 0;

		ctx.runTicks();
		await flushAsync();

		assert.equal(job.status, "cancelled", "run must end as cancelled, not failed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "cancelled");
		assert.equal(job.pendingStop, null);
		const intents = stopIntentsOfRun(ctx.rt.openDb(), job.id);
		assert.equal(intents.length, 1, "a second stop of the same run must keep one stop intent");
		assert.equal(intents[0]?.state, "confirmed");
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 4: a lock during the end of a run whose pane is gone keeps memory and database in agreement", async () => {
	const ctx = createLockTestRuntime("wt-lock-gone-");
	let lock: { release: () => void } | null = null;
	try {
		const job = seedActiveJob(ctx.rt, "wz-gone-lock");
		job.sessionFile = writeMinimalTranscript(job.sessionDir, Date.now() - 5_000);
		ctx.rt.persist();
		ctx.paneOpen.value = false;

		const deliver = createDeliver(ctx.rt);
		monitorJob(ctx.rt, job, deliver);

		lock = holdDbLock(ctx.stateDir);
		ctx.runTicks();
		await flushAsync();

		assert.equal(job.status, "running", "memory must stay running while locked");
		assert.equal(dbRunStatus(ctx.rt, job.id), "running", "database must stay running while locked");

		lock.release();
		lock = null;
		const paused = ctx.rt as unknown as { pollPausedUntil?: number };
		if (typeof paused.pollPausedUntil === "number") paused.pollPausedUntil = 0;

		ctx.runTicks();
		await flushAsync();

		assert.equal(job.status, "failed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "failed");
		assert.equal(ctx.delivered.length, 1);
	} finally {
		lock?.release();
		ctx.cleanup();
	}
});

test("case 7: after one lock error, no poll touches the database for 5000 ms", () => {
	const ctx = createLockTestRuntime("wt-lock-pause-");
	const clock = fakeClock();
	let lock: { release: () => void } | null = null;
	try {
		ctx.rt.openDb();
		let pollCalls = 0;
		const timer = ctx.rt.startInterval(() => {
			pollCalls += 1;
			ctx.rt.openDb().write(() => {});
		}, 100);
		ctx.rt.monitors.set("wz-pause", timer);

		lock = holdDbLock(ctx.stateDir);
		// First tick hits the lock error and starts the 5000 ms pause.
		ctx.runTicks();
		assert.equal(pollCalls, 1);
		lock.release();
		lock = null;

		// At +1000 ms and +4999 ms, the poll must do nothing.
		clock.advance(1000);
		ctx.runTicks();
		assert.equal(pollCalls, 1, "poll must stay paused at +1000 ms");

		clock.advance(3999);
		ctx.runTicks();
		assert.equal(pollCalls, 1, "poll must stay paused at +4999 ms");

		// At +5000 ms, the pause ends and the poll runs again.
		clock.advance(1);
		ctx.runTicks();
		assert.equal(pollCalls, 2, "poll must resume at +5000 ms");
	} finally {
		lock?.release();
		clock.restore();
		ctx.cleanup();
	}
});

test("case 8: a run left running in the database with a completed report and no pane delivers once in a new process", async () => {
	const first = createLockTestRuntime("wt-lock-recover-");
	let second: ReturnType<typeof createLockTestRuntime> | null = null;
	try {
		const now = Date.now();
		const job = seedActiveJob(first.rt, "wz-old-defect");
		job.sessionFile = writeMinimalTranscript(job.sessionDir, now - 5_000);
		first.rt.persist();
		appendReport(job.sessionDir, {
			runId: job.id,
			state: "completed",
			result: "RECOVERED-RESULT",
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: "done",
		});
		first.rt.closeDb();

		// Simulate a new process on the same state directory with the pane gone.
		second = createLockTestRuntime("wt-lock-recover-unused-");
		second.rt.closeDb();
		second.rt.config.stateDir = first.stateDir;
		second.rt.sessionId = "session-lock";
		second.paneOpen.value = false;

		const restored = second.rt.readRegistry();
		assert.equal(restored.alive.length, 1);
		const restoredJob = restored.alive[0];
		second.rt.jobs.set(restoredJob.id, restoredJob);
		acquireOwnership(
			second.rt.openDb(),
			taskKey(restoredJob.id),
			"session-lock",
			second.rt.processId,
			"t1",
			now,
		);

		const deliver = createDeliver(second.rt);
		await attachWorker(second.rt, restoredJob, deliver);
		recoverTask(second.rt, [...second.rt.jobs.values()], deliver, now + 1000);

		assert.equal(restoredJob.status, "completed");
		assert.equal(dbRunStatus(second.rt, restoredJob.id), "completed");
		assert.equal(second.delivered.length, 1);
		assert.ok(second.delivered[0]?.includes("RECOVERED-RESULT"));
	} finally {
		second?.cleanup();
		first.cleanup();
	}
});

test("case 10: a launch that fails during a lock is not active, holds no capacity slot, and writes failed later", async () => {
	const ctx = createLockTestRuntime("wt-lock-launch-");
	const locker = { release: () => {} };
	try {
		ctx.rt.openDb();
		// Lock right after the initial queued persist by failing on missing cwd,
		// while holding the lock during the failing spawn's finalizeJob.
		const origPersist = ctx.rt.persist;
		let lockedOnce = false;
		ctx.rt.persist = () => {
			origPersist();
			if (!lockedOnce) {
				lockedOnce = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
		};

		const job = await spawnWorker(ctx.rt, {
			jobId: "wz-fail-launch",
			task: "Do work.",
			cwd: join(ctx.stateDir, "does-not-exist"),
		});

		assert.equal(isActive(job), false, "failed launch must not be active in memory");
		assert.equal(job.status, "failed");
		const active = countActiveWorkers(ctx.rt.jobs, [], new Map());
		assert.ok(!active.includes(job.id), "failed launch must hold no capacity slot");
		assert.equal(dbRunStatus(ctx.rt, job.id), "queued", "database still holds queued while locked");

		locker.release();
		// Run retry ticks so write-retry commits the failed row.
		ctx.runTicks();
		assert.equal(dbRunStatus(ctx.rt, job.id), "failed", "database must get failed after lock release");
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("trap: a rolled-back outer transaction does not poison persistRuns snapshots", () => {
	const ctx = createLockTestRuntime("wt-lock-snap-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-snap-rollback");
		job.status = "completed";
		job.result = "SHOULD-PERSIST-LATER";
		assert.throws(() => {
			ctx.rt.openDb().write(() => {
				ctx.rt.persist();
				throw new Error("simulated failure after persist");
			});
		}, /simulated failure after persist/);
		assert.equal(dbRunStatus(ctx.rt, job.id), "running", "outer rollback left database as running");

		// A later persist must still treat the job as dirty and write completed.
		ctx.rt.persist();
		assert.equal(dbRunStatus(ctx.rt, job.id), "completed", "snapshot must not skip rolled-back row");
	} finally {
		ctx.cleanup();
	}
});

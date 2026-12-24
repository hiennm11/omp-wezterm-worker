/**
 * Regression tests for Defect 1 (bounded lock waits during pause/retry/shutdown)
 * and Defect 2 (shutdown never sends an unstarted delivery into a closing session).
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { isDatabaseLockedError } from "../extensions/lib/db.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { deliveriesOfEvent } from "../extensions/lib/delivery.ts";
import { resultEventId } from "../extensions/lib/events.ts";
import { executionsOfRun, openExecution } from "../extensions/lib/executions.ts";
import { createGroup, groupOfRun, reserveExecution } from "../extensions/lib/groups.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { recoverTask } from "../extensions/lib/recover-task.ts";
import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import { flushWriteSteps, flushWriteStepsOnShutdown, runWriteStep } from "../extensions/lib/write-retry.ts";
import { createLockTestRuntime, dbRunStatus, holdDbLock, seedActiveJob } from "./db-lock-helpers.ts";
import { createHost, RUNTIME, sessionContext } from "./harness.ts";

/** Wrap `db.write` to count lock-error waits and total write calls. */
function instrumentDbWrites(rt: WorkerRuntime): {
	lockWaits: () => number;
	totalWrites: () => number;
	reset: () => void;
} {
	const db = rt.openDb();
	const origWrite = db.write.bind(db);
	let locks = 0;
	let total = 0;
	db.write = <T>(fn: () => T): T => {
		total += 1;
		try {
			return origWrite(fn);
		} catch (e) {
			if (isDatabaseLockedError(e)) locks += 1;
			throw e;
		}
	};
	return {
		lockWaits: () => locks,
		totalWrites: () => total,
		reset: () => {
			locks = 0;
			total = 0;
		},
	};
}

/** Seed a running worker with a reserved resource group and one open ledger execution. */
function seedWorkerWithGroupAndLedger(rt: WorkerRuntime, id: string) {
	const job = seedActiveJob(rt, id, { paneId: null, closePaneOnFinish: false });
	const db = rt.openDb();
	const now = Date.now();
	createGroup(db, `grp-${id}`, job.sessionDir, now);
	reserveExecution(db, `grp-${id}`, id, now);
	openExecution(db, `ex-${id}-1`, id, "tool", "bash", "c1", null, "started", "transcript", now);
	return job;
}

test("defect 1 (tests 1 & 2): three failed workers cause one lock wait on end, one on retry, and settle cleanly after release", async () => {
	const ctx = createLockTestRuntime("wt-lock-three-");
	const locker = { release: () => {} };
	try {
		const jobs = [
			seedWorkerWithGroupAndLedger(ctx.rt, "wz-three-1"),
			seedWorkerWithGroupAndLedger(ctx.rt, "wz-three-2"),
			seedWorkerWithGroupAndLedger(ctx.rt, "wz-three-3"),
		];
		const probe = instrumentDbWrites(ctx.rt);
		const deliver = createDeliver(ctx.rt);

		locker.release = holdDbLock(ctx.stateDir).release;

		for (const job of jobs) {
			await finalizeJob(ctx.rt, job, "failed", `boom-${job.id}`, null);
			deliver(job);
		}
		assert.equal(
			probe.lockWaits(),
			1,
			"ending and delivering all three workers while locked must cause only one lock wait",
		);
		assert.equal(ctx.delivered.length, 0, "nothing must be delivered while locked");

		probe.reset();
		flushWriteSteps(ctx.rt);
		assert.equal(
			probe.lockWaits(),
			1,
			"one retry round while locked must stop at the first lock error (one wait)",
		);

		locker.release();
		// A single retry round after release drains every queued step in order.
		flushWriteSteps(ctx.rt);

		assert.equal(ctx.delivered.length, 3, "each of the three results must arrive one time");
		const db = ctx.rt.openDb();
		for (const job of jobs) {
			assert.equal(
				ctx.delivered.filter((text) => text.includes(job.id)).length,
				1,
				`result for ${job.id} must arrive exactly once`,
			);
			assert.equal(dbRunStatus(ctx.rt, job.id), "failed", `run row for ${job.id} must be failed`);
			const group = groupOfRun(db, job);
			assert.equal(group?.executionHolder, null, `group for ${job.id} must be released`);
			assert.equal(group?.executionState, "free", `group for ${job.id} must be free`);
			const execs = executionsOfRun(db, job.id);
			assert.equal(execs.length, 1);
			assert.equal(execs[0]?.state, "unknown", `ledger for ${job.id} must be closed`);
		}
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("defect 1 (test 3): a write step or delivery started during the pause does not touch the database", async () => {
	const ctx = createLockTestRuntime("wt-lock-paused-step-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-paused-1", { paneId: null, closePaneOnFinish: false });
		await finalizeJob(ctx.rt, job, "completed", null, "PAUSED-RESULT");
		const probe = instrumentDbWrites(ctx.rt);
		const deliver = createDeliver(ctx.rt);

		ctx.rt.pausePolls();

		let stepRan = 0;
		const ok = runWriteStep(ctx.rt, "paused:step", () => {
			stepRan += 1;
			ctx.rt.openDb().write(() => {});
		});
		assert.equal(ok, false, "step started during pause must defer without running");
		assert.equal(stepRan, 0, "step callback must not run during pause");
		assert.equal(probe.totalWrites(), 0, "database must not be touched during pause");

		deliver(job);
		assert.equal(probe.totalWrites(), 0, "delivery started during pause must not touch database");
		assert.equal(ctx.delivered.length, 0, "delivery started during pause must not send");

		// A retry round ignores the pause and completes both steps.
		flushWriteSteps(ctx.rt);
		assert.equal(stepRan, 1, "retry round must ignore pause and run queued step");
		assert.equal(ctx.delivered.length, 1, "retry round must ignore pause and deliver result");
	} finally {
		ctx.cleanup();
	}
});

test("defect 2 (test 4): shutdown with an unstarted delivery sends nothing, and a new runtime delivers once", async () => {
	const ctx = createLockTestRuntime("wt-lock-shut-unstarted-");
	const locker = { release: () => {} };
	const host = createHost({ stateDir: ctx.stateDir, cwd: ctx.stateDir, sessionId: "session-shut-4" });
	let second: ReturnType<typeof createLockTestRuntime> | null = null;
	try {
		RUNTIME.sessionId = "session-shut-4";
		RUNTIME.sendToMainSession = (text) => {
			host.delivered.push(text);
			return "sendUserMessage";
		};
		const now = Date.now();
		// Seed replay mark before the run finishes so the new runtime replays it.
		RUNTIME.openDb().setMeta("delivery_replay_since", String(now - 60_000));
		const job = seedActiveJob(RUNTIME, "wz-shut-unstarted", { paneId: null, closePaneOnFinish: false });
		await finalizeJob(RUNTIME, job, "completed", null, "REPLAY-ON-NEXT-START");

		locker.release = holdDbLock(ctx.stateDir).release;
		const deliver = createDeliver(RUNTIME);
		deliver(job);
		assert.equal(host.delivered.length, 0, "nothing sent while locked");

		locker.release();
		await host.fire("session_shutdown", sessionContext(ctx.stateDir, "session-shut-4"));

		assert.equal(host.delivered.length, 0, "shutdown must never send an unstarted delivery");

		// A new runtime on the same state directory replays and delivers the result one time.
		second = createLockTestRuntime("wt-lock-shut-unstarted-2-", "session-shut-4");
		second.rt.closeDb();
		second.rt.config.stateDir = ctx.stateDir;
		const restored = second.rt.readRegistry();
		const jobs = [...restored.finished, ...restored.alive];
		for (const r of jobs) second.rt.jobs.set(r.id, r);
		const replayed = recoverTask(second.rt, jobs, createDeliver(second.rt), now + 1000);

		assert.equal(replayed.length, 1, "new runtime must replay the undelivered run");
		assert.equal(second.delivered.length, 1, "new runtime must deliver the result one time");
		assert.ok(second.delivered[0]?.includes("REPLAY-ON-NEXT-START"));
	} finally {
		locker.release();
		RUNTIME.closeDb();
		second?.cleanup();
		ctx.cleanup();
	}
});

test("defect 2 (test 5): shutdown with a waiting markSent step writes sent, and a new runtime sends nothing", async () => {
	const ctx = createLockTestRuntime("wt-lock-shut-marksent-");
	const locker = { release: () => {} };
	const host = createHost({ stateDir: ctx.stateDir, cwd: ctx.stateDir, sessionId: "session-shut-5" });
	let second: ReturnType<typeof createLockTestRuntime> | null = null;
	try {
		RUNTIME.sessionId = "session-shut-5";
		const now = Date.now();
		RUNTIME.openDb().setMeta("delivery_replay_since", String(now - 60_000));
		const job = seedActiveJob(RUNTIME, "wz-shut-marksent", { paneId: null, closePaneOnFinish: false });
		await finalizeJob(RUNTIME, job, "completed", null, "ALREADY-SENT-RESULT");

		let lockedOnce = false;
		RUNTIME.sendToMainSession = (text) => {
			host.delivered.push(text);
			if (!lockedOnce) {
				lockedOnce = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return "sendUserMessage";
		};
		createDeliver(RUNTIME)(job);
		assert.equal(host.delivered.length, 1, "text went out once before lock");

		locker.release();
		await host.fire("session_shutdown", sessionContext(ctx.stateDir, "session-shut-5"));

		second = createLockTestRuntime("wt-lock-shut-marksent-2-", "session-shut-5");
		second.rt.closeDb();
		second.rt.config.stateDir = ctx.stateDir;
		const attempts = deliveriesOfEvent(second.rt.openDb(), resultEventId(job.id));
		assert.equal(attempts.filter((a) => a.state === "sent").length, 1, "shutdown must write sent");

		const restored = second.rt.readRegistry();
		const jobs = [...restored.finished, ...restored.alive];
		for (const r of jobs) second.rt.jobs.set(r.id, r);
		const replayed = recoverTask(second.rt, jobs, createDeliver(second.rt), now + 1000);
		assert.deepEqual(replayed, [], "new runtime must not replay a sent delivery");
		assert.equal(second.delivered.length, 0, "new runtime must send nothing");
	} finally {
		locker.release();
		RUNTIME.closeDb();
		second?.cleanup();
		ctx.cleanup();
	}
});

test("defect 1 (test 6): shutdown while the lock stays blocks for one wait only and logs all remaining steps", () => {
	const ctx = createLockTestRuntime("wt-lock-shut-locked-");
	const locker = { release: () => {} };
	try {
		const probe = instrumentDbWrites(ctx.rt);
		locker.release = holdDbLock(ctx.stateDir).release;

		// Queue three DB steps directly into pendingWrites via runWriteStep after pausing.
		ctx.rt.pausePolls();
		runWriteStep(ctx.rt, "step-a", () => ctx.rt.openDb().write(() => {}));
		runWriteStep(ctx.rt, "step-b", () => ctx.rt.openDb().write(() => {}));
		runWriteStep(ctx.rt, "step-c", () => ctx.rt.openDb().write(() => {}));

		probe.reset();
		ctx.rt.errors.length = 0;
		flushWriteStepsOnShutdown(ctx.rt);

		assert.equal(probe.lockWaits(), 1, "shutdown while locked must stop after one lock wait");
		assert.equal(ctx.rt.errors.length, 1, "shutdown must write one log line for all remaining steps");
		const line = ctx.rt.errors[0] ?? "";
		assert.ok(line.includes("step-a") && line.includes("step-b") && line.includes("step-c"), line);
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

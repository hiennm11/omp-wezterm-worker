/**
 * Database lock tests for delivery retry, post-send lock, replay dedup and session shutdown flush.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createDeliver } from "../extensions/lib/deliver.ts";
import { deliveriesOfEvent } from "../extensions/lib/delivery.ts";
import { resultEventId } from "../extensions/lib/events.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { replayUndelivered } from "../extensions/lib/recover-task.ts";
import { createLockTestRuntime, holdDbLock, seedActiveJob } from "./db-lock-helpers.ts";
import { createHost, RUNTIME, sessionContext } from "./harness.ts";

test("case 5: a lock at the start of delivery retries after release and delivers one time", async () => {
	const ctx = createLockTestRuntime("wt-lock-del-start-");
	let lock: { release: () => void } | null = null;
	try {
		const job = seedActiveJob(ctx.rt, "wz-del-start");
		await finalizeJob(ctx.rt, job, "completed", null, "DELIVERY-START-RESULT");
		const deliver = createDeliver(ctx.rt);

		lock = holdDbLock(ctx.stateDir);
		assert.doesNotThrow(() => deliver(job), "lock at start of delivery must not throw");
		assert.equal(ctx.delivered.length, 0, "nothing must go out while locked");

		lock.release();
		lock = null;
		ctx.runTicks();

		assert.equal(ctx.delivered.length, 1, "delivery must succeed one time after release");
		assert.ok(ctx.delivered[0]?.includes("DELIVERY-START-RESULT"));
		const attempts = deliveriesOfEvent(ctx.rt.openDb(), resultEventId(job.id));
		assert.equal(attempts.filter((a) => a.state === "sent").length, 1);
	} finally {
		lock?.release();
		ctx.cleanup();
	}
});

test("case 6: a lock after send never resends, skips in-process replay, and marks sent later", async () => {
	const ctx = createLockTestRuntime("wt-lock-del-after-");
	const locker = { release: () => {} };
	try {
		const job = seedActiveJob(ctx.rt, "wz-del-after");
		await finalizeJob(ctx.rt, job, "completed", null, "DELIVERY-AFTER-RESULT");

		// Acquire the DB lock right after the host accepts the message, before markSent runs.
		let lockedOnce = false;
		ctx.rt.sendToMainSession = (text) => {
			ctx.delivered.push(text);
			if (!lockedOnce) {
				lockedOnce = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return "sendUserMessage";
		};

		const deliver = createDeliver(ctx.rt);
		assert.doesNotThrow(() => deliver(job), "lock after successful send must never throw");
		assert.equal(ctx.delivered.length, 1, "message went out one time");

		// A replay in the same process (e.g. session_switch) must skip this run and send nothing.
		const replayed = replayUndelivered(ctx.rt, [job], deliver, 0);
		assert.deepEqual(replayed, [], "replay must skip a run with a waiting delivery step");
		assert.equal(ctx.delivered.length, 1, "replay must not send a duplicate");

		locker.release();
		ctx.runTicks();

		assert.equal(ctx.delivered.length, 1, "markSent retry must not resend the text");
		const attempts = deliveriesOfEvent(ctx.rt.openDb(), resultEventId(job.id));
		assert.equal(attempts.filter((a) => a.state === "sent").length, 1, "attempt must become sent");
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 9: session_shutdown flushes waiting write steps before closing the database", async () => {
	const ctx = createLockTestRuntime("wt-lock-shutdown-");
	const locker = { release: () => {} };
	const host = createHost({ stateDir: ctx.stateDir, cwd: ctx.stateDir, sessionId: "session-shutdown" });
	try {
		RUNTIME.sessionId = "session-shutdown";
		const job = seedActiveJob(RUNTIME, "wz-shutdown-flush");
		await finalizeJob(RUNTIME, job, "completed", null, "SHUTDOWN-FLUSH-RESULT");

		let lockedOnce = false;
		RUNTIME.sendToMainSession = (text) => {
			host.delivered.push(text);
			if (!lockedOnce) {
				lockedOnce = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return "sendUserMessage";
		};
		const deliver = createDeliver(RUNTIME);
		deliver(job);
		assert.equal(host.delivered.length, 1);

		// Release the lock before shutdown, without waiting for the 5000 ms retry timer.
		locker.release();

		await host.fire("session_shutdown", sessionContext(ctx.stateDir, "session-shutdown"));

		// Reopen DB to verify the shutdown flushed markSent before closing.
		const attempts = deliveriesOfEvent(RUNTIME.openDb(), resultEventId(job.id));
		assert.equal(
			attempts.filter((a) => a.state === "sent").length,
			1,
			"shutdown must write the waiting markSent step before closing the database",
		);
	} finally {
		locker.release();
		RUNTIME.closeDb();
		ctx.cleanup();
	}
});

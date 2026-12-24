/**
 * Database lock tests for event wakes (issue #345).
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { databaseFile, isDatabaseLockedError, type LifecycleDb, openDatabase } from "../extensions/lib/db.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { deliveriesOfEvent } from "../extensions/lib/delivery.ts";
import {
	type NewEvent,
	raiseEvent,
	replayEvents,
	wakeEvent,
	wakeWriteStepName,
} from "../extensions/lib/event-wake.ts";
import { createEvent, eventKey, recordHandling } from "../extensions/lib/events.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership, releaseOwnership } from "../extensions/lib/ownership.ts";
import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import { flushWriteSteps } from "../extensions/lib/write-retry.ts";
import {
	beforeNextBeginImmediate,
	createLockTestRuntime,
	flushAsync,
	holdDbLock,
	type ManualRuntime,
	manualSessionContext,
	resetSharedRuntime,
	seedActiveJob,
} from "./db-lock-helpers.ts";
import { createHost, RUNTIME, sessionContext } from "./harness.ts";

function seedEvent(db: LifecycleDb, runId: string, suffix: string, at: number) {
	const id = `ev-${runId}-${suffix}`;
	return createEvent(
		db,
		id,
		eventKey(runId, suffix, "needs_input"),
		runId,
		"needs_input",
		"needs_input",
		null,
		true,
		at,
	).event;
}

function sentCount(rt: WorkerRuntime, eventId: string): number {
	return deliveriesOfEvent(rt.openDb(), eventId).filter((d) => d.state === "sent").length;
}

function countLockWaits(rt: WorkerRuntime): () => number {
	const db = rt.openDb();
	const origWrite = db.write.bind(db);
	let locks = 0;
	db.write = <T>(fn: () => T): T => {
		try {
			return origWrite(fn);
		} catch (e) {
			if (isDatabaseLockedError(e)) locks += 1;
			throw e;
		}
	};
	return () => locks;
}

function queueLockedWake(ctx: ManualRuntime, id: string, suffix: string, now: number, extra = {}) {
	const job = seedActiveJob(ctx.rt, id, { startedAt: now - 5_000, ...extra });
	const event = seedEvent(ctx.rt.openDb(), job.id, suffix, now);
	const lock = holdDbLock(ctx.stateDir);
	wakeEvent(ctx.rt, event, { id: job.id, label: job.label, startedAt: now - 5_000 }, now);
	return { job, event, lock };
}

test("case 1: lock between event write and wake queues the wake and later raiseEvent calls send nothing", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-1-");
	let releaseLock = () => {};
	let restoreExec: (() => void) | null = null;
	const origNow = Date.now;
	try {
		const start = 1_000_000;
		let current = start + 10_000;
		Date.now = () => current;
		const job = seedActiveJob(ctx.rt, "wz-wl-1", { startedAt: start });
		const db = ctx.rt.openDb();
		const spec: NewEvent = {
			id: `ev-${job.id}-c1`,
			key: eventKey(job.id, "c1", "needs_input"),
			runId: job.id,
			kind: "needs_input",
			condition: "needs_input",
			payload: null,
			actionable: true,
		};

		// Acquire the lock on the second BEGIN IMMEDIATE (beginDelivery), after createEvent commits.
		let writes = 0;
		const origExec = db.handle.exec.bind(db.handle);
		db.handle.exec = ((sql: string) => {
			if (/^\s*BEGIN\s+IMMEDIATE\b/i.test(sql) && ++writes === 2) {
				releaseLock = holdDbLock(ctx.stateDir).release;
			}
			return origExec(sql);
		}) as typeof db.handle.exec;
		restoreExec = () => {
			db.handle.exec = origExec;
		};

		assert.doesNotThrow(() => raiseEvent(ctx.rt, spec, current));
		restoreExec();
		restoreExec = null;
		assert.equal(ctx.delivered.length, 0);

		releaseLock();
		current = start + 45_000;
		ctx.runTicks();

		assert.equal(ctx.delivered.length, 1);
		assert.match(ctx.delivered[0] ?? "", /45 seconds/);
		assert.equal(sentCount(ctx.rt, spec.id), 1);

		for (const offset of [1_000, 2_000, 3_000]) raiseEvent(ctx.rt, spec, current + offset);
		assert.equal(ctx.delivered.length, 1);
	} finally {
		Date.now = origNow;
		restoreExec?.();
		releaseLock();
		ctx.cleanup();
	}
});

test("case 2: lock after send sends the message once and marks sent on retry", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-2-");
	let releaseLock = () => {};
	try {
		const { event, lock } = queueLockedWake(ctx, "wz-wl-2", "c2", Date.now());
		releaseLock = lock.release;
		assert.equal(ctx.delivered.length, 0);

		let lockedAfterSend = false;
		ctx.rt.sendToMainSession = (text) => {
			ctx.delivered.push(text);
			if (!lockedAfterSend) {
				lockedAfterSend = true;
				releaseLock = holdDbLock(ctx.stateDir).release;
			}
			return "sendUserMessage";
		};

		releaseLock();
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 1);
		assert.equal(sentCount(ctx.rt, event.id), 0);

		releaseLock();
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 1);
		assert.equal(sentCount(ctx.rt, event.id), 1);
	} finally {
		releaseLock();
		ctx.cleanup();
	}
});

test("case 3: owner acknowledges the event while its wake waits and retry sends nothing", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-3-");
	const now = Date.now();
	const { event, lock } = queueLockedWake(ctx, "wz-wl-3", "c3", now);
	try {
		lock.release();
		recordHandling(ctx.rt.openDb(), event.id, "accepted", "handled", ctx.rt.sessionId, 1, now + 1_000);
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 0);
	} finally {
		lock.release();
		ctx.cleanup();
	}
});

test("case 4: shutdown while wake waits sends nothing and a new runtime sends once", async () => {
	const ctx = createLockTestRuntime("wt-wake-lock-4-");
	let releaseLock = () => {};
	const host = createHost({ stateDir: ctx.stateDir, cwd: ctx.stateDir, sessionId: "session-wl-4" });
	let second: ManualRuntime | null = null;
	try {
		RUNTIME.sessionId = "session-wl-4";
		const now = Date.now();
		RUNTIME.openDb().setMeta("delivery_replay_since", String(now - 60_000));
		const job = seedActiveJob(RUNTIME, "wz-wl-4", { startedAt: now - 5_000 });
		const event = seedEvent(RUNTIME.openDb(), job.id, "c4", now);

		releaseLock = holdDbLock(ctx.stateDir).release;
		wakeEvent(RUNTIME, event, { id: job.id, label: job.label, startedAt: now - 5_000 }, now);
		assert.equal(RUNTIME.pendingWrites.get(wakeWriteStepName(event.id))?.kind, "deliver");
		releaseLock();

		await host.fire("session_shutdown", sessionContext(ctx.stateDir, "session-wl-4"));
		assert.equal(host.delivered.length, 0);

		second = createLockTestRuntime("wt-wake-lock-4-new-", "session-wl-4");
		second.rt.closeDb();
		second.rt.config.stateDir = ctx.stateDir;
		assert.equal(replayEvents(second.rt, now + 2_000).length, 1);
		assert.equal(second.delivered.length, 1);
	} finally {
		releaseLock();
		RUNTIME.closeDb();
		second?.cleanup();
		ctx.cleanup();
	}
});

test("case 5: another session takes the task while the wake waits and the old session sends nothing", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-5-", "session-old");
	const now = Date.now();
	const { job, lock } = queueLockedWake(ctx, "wz-wl-5", "c5", now);
	try {
		lock.release();
		const db = ctx.rt.openDb();
		releaseOwnership(db, taskKey(job.id), "session-old", 1, now + 500);
		acquireOwnership(db, taskKey(job.id), "session-other", 999, "t1", now + 1_000);
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 0);
		assert.equal(ctx.rt.pendingWrites.size, 0);
		assert.equal(ctx.rt.errors.length, 0);
	} finally {
		lock.release();
		ctx.cleanup();
	}
});

test("case 6: three events during one lock cause one lock wait and each arrives once after release", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-6-");
	let releaseLock = () => {};
	try {
		const now = Date.now();
		const job = seedActiveJob(ctx.rt, "wz-wl-6", { startedAt: now - 5_000 });
		const events = ["c6-1", "c6-2", "c6-3"].map((s, i) => seedEvent(ctx.rt.openDb(), job.id, s, now + i));
		const lockWaits = countLockWaits(ctx.rt);
		const worker = { id: job.id, label: job.label, startedAt: now - 5_000 };

		releaseLock = holdDbLock(ctx.stateDir).release;
		for (const event of events) wakeEvent(ctx.rt, event, worker, now);
		assert.equal(lockWaits(), 1);
		flushWriteSteps(ctx.rt);
		assert.equal(lockWaits(), 2);
		assert.equal(ctx.delivered.length, 0);

		releaseLock();
		flushWriteSteps(ctx.rt);

		assert.equal(ctx.delivered.length, 3);
		for (const event of events) {
			assert.equal(ctx.delivered.filter((text) => text.includes(event.id)).length, 1);
		}
	} finally {
		releaseLock();
		ctx.cleanup();
	}
});

test("case 7: lock stays for two retry rounds and the message arrives once after release", () => {
	const ctx = createLockTestRuntime("wt-wake-lock-7-");
	const { lock } = queueLockedWake(ctx, "wz-wl-7", "c7", Date.now());
	try {
		ctx.runTicks();
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 0);
		lock.release();
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 1);
		assert.equal(ctx.rt.pendingWrites.size, 0);
	} finally {
		lock.release();
		ctx.cleanup();
	}
});

test("case 8: run delivers its result while the wake waits and the retry sends nothing", async () => {
	const ctx = createLockTestRuntime("wt-wake-lock-8-");
	const { job, lock } = queueLockedWake(ctx, "wz-wl-8", "c8", Date.now(), {
		paneId: null,
		closePaneOnFinish: false,
	});
	try {
		lock.release();
		ctx.rt.pollPausedUntil = 0;
		await finalizeJob(ctx.rt, job, "completed", null, "FINAL-RESULT-C8");
		createDeliver(ctx.rt)(job);
		assert.equal(ctx.delivered.length, 1);
		ctx.runTicks();
		assert.equal(ctx.delivered.length, 1);
	} finally {
		lock.release();
		ctx.cleanup();
	}
});

test("case 9: session start replay meets a lock and delivers the wake once after release", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-wake-lock-9-"));
	let releaseLock = () => {};
	const timers = manualSessionContext(stateDir, "session-wl-9");
	let restoreHook: (() => void) | null = null;
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		db.setMeta("delivery_replay_since", String(now - 60_000));
		acquireOwnership(db, taskKey("wz-wl-9"), "session-wl-9", process.pid, "t0", now - 5_000);
		seedEvent(db, "wz-wl-9", "c9", now);
		db.close();

		const host = createHost({ stateDir, cwd: stateDir, sessionId: "session-wl-9" });
		restoreHook = beforeNextBeginImmediate(RUNTIME.openDb(), () => {
			releaseLock = holdDbLock(stateDir).release;
		});

		await host.fire("session_start", timers.ctx);
		restoreHook();
		restoreHook = null;
		assert.equal(host.delivered.length, 0);

		releaseLock();
		timers.runAll(5000);
		await flushAsync();

		assert.equal(host.delivered.length, 1);
		assert.match(host.delivered[0] ?? "", /ev-wz-wl-9-c9/);
		assert.equal(sentCount(RUNTIME, "ev-wz-wl-9-c9"), 1);
	} finally {
		restoreHook?.();
		releaseLock();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

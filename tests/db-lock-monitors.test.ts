/**
 * Database lock tests for short locks and all three monitors (OMP, Claude Code, Antigravity CLI).
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { monitorJob, monitorNativeJob } from "../extensions/lib/monitor.ts";
import { appendReport, readReports } from "../extensions/lib/report-store.ts";
import {
	createLockTestRuntime,
	dbRunStatus,
	flushAsync,
	holdDbLock,
	holdShortDbLock,
	seedActiveJob,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";

/** Capture any unhandledRejection during a test body. */
async function withRejectionTrap(fn: () => Promise<void>): Promise<unknown[]> {
	const rejections: unknown[] = [];
	const onReject = (reason: unknown) => {
		rejections.push(reason);
	};
	process.on("unhandledRejection", onReject);
	try {
		await fn();
		await flushAsync();
	} finally {
		process.off("unhandledRejection", onReject);
	}
	return rejections;
}

test("case 1: a short lock during the end of a run waits and delivers the result one time", async () => {
	const ctx = createLockTestRuntime("wt-lock-short-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-short-1");
		const deliver = createDeliver(ctx.rt);
		const lock = await holdShortDbLock(ctx.stateDir, 250);
		try {
			await finalizeJob(ctx.rt, job, "completed", null, "SHORT-LOCK-RESULT");
			deliver(job);
		} finally {
			await lock.done;
		}
		assert.equal(job.status, "completed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "completed");
		assert.equal(ctx.delivered.length, 1);
		assert.ok(ctx.delivered[0]?.includes("SHORT-LOCK-RESULT"));
	} finally {
		ctx.cleanup();
	}
});

test("case 2a (OMP monitor): a long lock keeps running and pane open, then delivers once after release", async () => {
	const ctx = createLockTestRuntime("wt-lock-omp-");
	const locker = { release: () => {} };
	try {
		const now = Date.now();
		const job = seedActiveJob(ctx.rt, "wz-omp-lock");
		job.sessionFile = writeMinimalTranscript(job.sessionDir, now - 5_000);
		ctx.rt.persist();
		appendReport(job.sessionDir, {
			runId: job.id,
			state: "completed",
			result: "OMP-ANSWER",
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: "done",
		});

		const deliver = createDeliver(ctx.rt);
		monitorJob(ctx.rt, job, deliver);

		// Acquire the DB lock when reportTick's end-of-run action starts (after syncExecutions).
		let acquired = false;
		const origRunAction = ctx.rt.runAction;
		ctx.rt.runAction = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
			if (!acquired && name.startsWith(`monitor:${job.id}:`)) {
				acquired = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return origRunAction(name, fn);
		};
		const rejections = await withRejectionTrap(async () => {
			ctx.ticks[1]?.fn();
			await flushAsync();
		});
		assert.equal(acquired, true, "monitor action must have started and acquired the lock");

		assert.deepEqual(rejections, [], "monitor action must not leave an unhandled rejection");
		assert.equal(job.status, "running", "memory status must stay running while locked");
		assert.equal(dbRunStatus(ctx.rt, job.id), "running", "database status must stay running while locked");
		assert.equal(ctx.paneOpen.value, true, "pane must stay open while locked");
		assert.equal(ctx.delivered.length, 0, "nothing must be delivered while locked");
		assert.ok(ctx.rt.errors.length > 0, "lock error must be recorded in rt.errors");

		locker.release();
		// Advance past any poll pause by clearing pause or waiting? Use pollPausedUntil if present.
		const paused = ctx.rt as unknown as { pollPausedUntil?: number };
		if (typeof paused.pollPausedUntil === "number") paused.pollPausedUntil = 0;

		const afterRejections = await withRejectionTrap(async () => {
			ctx.runTicks();
			await flushAsync();
		});
		assert.deepEqual(afterRejections, []);
		assert.equal(job.status, "completed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "completed");
		assert.equal(ctx.paneOpen.value, false, "pane must close after commit");
		assert.equal(ctx.delivered.length, 1, "result must be delivered one time");
		assert.ok(ctx.delivered[0]?.includes("OMP-ANSWER"));
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 2b (Claude Code monitor): a long lock keeps running, avoids duplicate reports, and delivers once", async () => {
	const ctx = createLockTestRuntime("wt-lock-claude-");
	const locker = { release: () => {} };
	try {
		const job = seedActiveJob(ctx.rt, "wz-claude-lock", { backend: "claude" });
		const state = createClaudeRunState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-claude",
			source: "session.start",
			payload: {},
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-claude",
			source: "turn.start",
			payload: { turnId: "turn-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-claude",
			source: "turn.complete",
			payload: { turnId: "turn-1", usage: null },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-claude",
			source: "report",
			payload: { cycleId: "turn-1", state: "completed", result: "CLAUDE-ANSWER" },
		});
		ctx.rt.claudeStates.set(job.id, state);

		const deliver = createDeliver(ctx.rt);
		monitorNativeJob(ctx.rt, job, deliver);

		const lock = holdDbLock(ctx.stateDir);
		locker.release = lock.release;
		const rejections = await withRejectionTrap(async () => {
			ctx.runTicks();
			await flushAsync();
		});

		assert.deepEqual(rejections, [], "Claude monitor must not leave an unhandled rejection");
		assert.equal(job.status, "running");
		assert.equal(dbRunStatus(ctx.rt, job.id), "running");
		assert.equal(ctx.paneOpen.value, true);
		assert.equal(ctx.delivered.length, 0);

		lock.release();
		const paused = ctx.rt as unknown as { pollPausedUntil?: number };
		if (typeof paused.pollPausedUntil === "number") paused.pollPausedUntil = 0;

		const afterRejections = await withRejectionTrap(async () => {
			ctx.runTicks();
			await flushAsync();
		});
		assert.deepEqual(afterRejections, []);
		assert.equal(job.status, "completed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "completed");
		assert.equal(ctx.delivered.length, 1);
		assert.ok(ctx.delivered[0]?.includes("CLAUDE-ANSWER"));
		assert.equal(
			readReports(job.sessionDir, job.id).length,
			1,
			"retry must not append a duplicate native report",
		);
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 2c (Antigravity CLI monitor): a long lock keeps running and pane open, then delivers once", async () => {
	const ctx = createLockTestRuntime("wt-lock-agy-");
	const locker = { release: () => {} };
	try {
		const now = Date.now();
		const job = seedActiveJob(ctx.rt, "wz-agy-lock", { backend: "agy", bypassPermissions: true });
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		state.lastActivityAt = now;
		ctx.rt.agyStates.set(job.id, state);

		writeFileSync(
			join(job.sessionDir, ".wezterm-worker-cycle.json"),
			JSON.stringify({ cycleId: "c1", startedAt: now - 1000, closedAt: now }),
			"utf8",
		);
		appendReport(job.sessionDir, {
			runId: job.id,
			cycleId: "c1",
			state: "completed",
			result: "AGY-ANSWER",
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: "done",
		});

		const deliver = createDeliver(ctx.rt);
		monitorAgyJob(ctx.rt, job, deliver);

		// Acquire the DB lock on the 2nd monitor action (1st is watchPane, 2nd is end -> finalizeJob).
		let acquired = false;
		let actionCount = 0;
		const origRunAction = ctx.rt.runAction;
		ctx.rt.runAction = async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
			if (name.startsWith(`monitor:${job.id}:`)) {
				actionCount += 1;
				if (!acquired && actionCount === 2) {
					acquired = true;
					locker.release = holdDbLock(ctx.stateDir).release;
				}
			}
			return origRunAction(name, fn);
		};
		const rejections = await withRejectionTrap(async () => {
			ctx.runTicks();
			await flushAsync();
		});
		assert.equal(acquired, true, "Antigravity monitor action must have started and acquired the lock");

		assert.deepEqual(rejections, [], "Antigravity monitor must not leave an unhandled rejection");
		assert.equal(job.status, "running");
		assert.equal(dbRunStatus(ctx.rt, job.id), "running");
		assert.equal(ctx.paneOpen.value, true);
		assert.equal(ctx.delivered.length, 0);

		locker.release();
		const paused = ctx.rt as unknown as { pollPausedUntil?: number };
		if (typeof paused.pollPausedUntil === "number") paused.pollPausedUntil = 0;

		const afterRejections = await withRejectionTrap(async () => {
			ctx.runTicks();
			await flushAsync();
		});
		assert.deepEqual(afterRejections, []);
		assert.equal(job.status, "completed");
		assert.equal(dbRunStatus(ctx.rt, job.id), "completed");
		assert.equal(ctx.delivered.length, 1);
		assert.ok(ctx.delivered[0]?.includes("AGY-ANSWER"));
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

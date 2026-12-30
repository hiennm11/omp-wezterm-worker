/**
 * Tests for lock-held idle polls, permission resolution retries, concurrent
 * read-then-write races, and multi-row `settleByJobId` handling.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { APPROVAL_WAKE_DELAY_MS } from "../extensions/lib/approval-wake.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import {
	createEvent,
	eventKey,
	eventsOfRun,
	readHandling,
	recordHandling,
	resolveObsoleteEvent,
} from "../extensions/lib/events.ts";
import { openExecution, readExecution, settleByJobId } from "../extensions/lib/executions.ts";
import { monitorJob, monitorNativeJob } from "../extensions/lib/monitor.ts";
import { PERMISSION_CONDITION } from "../extensions/lib/native-events.ts";
import {
	beforeNextBeginImmediate,
	createLockTestRuntime,
	flushAsync,
	holdDbLock,
	seedActiveJob,
	spyBeginImmediate,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";

/** Seed a Claude Code run state with session and turn started. */
function seedClaudeState(runId: string) {
	const state = createClaudeRunState(runId);
	applyObservation(state, {
		backend: "claude",
		runId,
		sessionId: "s-1",
		source: "session.start",
		payload: {},
	});
	applyObservation(state, {
		backend: "claude",
		runId,
		sessionId: "s-1",
		source: "turn.start",
		payload: { turnId: "turn-1" },
	});
	return state;
}

test("case 8: with write lock held, an idle poll of each backend adds no error, no pause, and no wait", async () => {
	const ctx = createLockTestRuntime("wt-idle-8-");
	const locker = { release: () => {} };
	try {
		const now = Date.now();
		const deliver = createDeliver(ctx.rt);

		const ompJob = seedActiveJob(ctx.rt, "wz-lock-omp-idle");
		ompJob.sessionFile = writeMinimalTranscript(ompJob.sessionDir, now - 5_000);
		ctx.rt.persist();
		monitorJob(ctx.rt, ompJob, deliver);

		const agyJob = seedActiveJob(ctx.rt, "wz-lock-agy-idle", { backend: "agy", bypassPermissions: true });
		const agyState = createAgyRunState(agyJob.id);
		agyState.sessionStarted = true;
		agyState.lastActivityAt = now;
		ctx.rt.agyStates.set(agyJob.id, agyState);
		monitorAgyJob(ctx.rt, agyJob, deliver);

		const claudeJob = seedActiveJob(ctx.rt, "wz-lock-claude-idle", { backend: "claude" });
		const claudeState = seedClaudeState(claudeJob.id);
		applyObservation(claudeState, {
			backend: "claude",
			runId: claudeJob.id,
			sessionId: "s-1",
			source: "tool.call.opened",
			payload: { callId: "call-1", tool: "Bash" },
		});
		applyObservation(claudeState, {
			backend: "claude",
			runId: claudeJob.id,
			sessionId: "s-1",
			source: "tool.call.settled",
			payload: { callId: "call-1" },
		});
		ctx.rt.claudeStates.set(claudeJob.id, claudeState);
		monitorNativeJob(ctx.rt, claudeJob, deliver);

		// Warm up initial polls before holding the lock.
		ctx.runTicks();
		await flushAsync();
		assert.deepEqual(ctx.rt.errors, []);

		const lock = holdDbLock(ctx.stateDir);
		locker.release = lock.release;
		const started = Date.now();
		ctx.runTicks();
		await flushAsync();
		const elapsed = Date.now() - started;

		assert.deepEqual(ctx.rt.errors, []);
		assert.equal(ctx.rt.pollPausedUntil, 0);
		assert.ok(elapsed < 500, `idle polls must not wait for busy_timeout, took ${elapsed}ms`);
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 9: a permission request opens then settles; one event exists with handling accepted", async () => {
	const ctx = createLockTestRuntime("wt-idle-9-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-perm-settle", { backend: "claude" });
		const state = seedClaudeState(job.id);
		applyObservation(
			state,
			{
				backend: "claude",
				runId: job.id,
				sessionId: "s-1",
				source: "tool.check",
				payload: { callId: "call-1", tool: "Bash", decision: "ask" },
			},
			Date.now() - APPROVAL_WAKE_DELAY_MS,
		);
		ctx.rt.claudeStates.set(job.id, state);
		monitorNativeJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();

		const db = ctx.rt.openDb();
		const eventsBefore = eventsOfRun(db, job.id);
		assert.equal(eventsBefore.length, 1);
		assert.equal(eventsBefore[0].condition, PERMISSION_CONDITION);
		assert.equal(readHandling(db, eventsBefore[0].id), null);

		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-1",
			source: "tool.call.settled",
			payload: { callId: "call-1" },
		});
		ctx.runTicks();
		await flushAsync();

		const eventsAfter = eventsOfRun(db, job.id);
		assert.equal(eventsAfter.length, 1);
		assert.equal(readHandling(db, eventsAfter[0].id)?.disposition, "accepted");
		assert.equal(state.resolvedApprovals.size, 0);
	} finally {
		ctx.cleanup();
	}
});

test("case 10: a lock stops resolving a settled permission request, then a later poll writes it once", async () => {
	const ctx = createLockTestRuntime("wt-idle-10-");
	const locker = { release: () => {} };
	try {
		const job = seedActiveJob(ctx.rt, "wz-perm-retry", { backend: "claude" });
		const state = seedClaudeState(job.id);
		applyObservation(
			state,
			{
				backend: "claude",
				runId: job.id,
				sessionId: "s-1",
				source: "tool.check",
				payload: { callId: "call-1", tool: "Bash", decision: "ask" },
			},
			Date.now() - APPROVAL_WAKE_DELAY_MS,
		);
		ctx.rt.claudeStates.set(job.id, state);
		monitorNativeJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();

		const db = ctx.rt.openDb();
		const eventId = eventsOfRun(db, job.id)[0].id;

		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-1",
			source: "tool.call.settled",
			payload: { callId: "call-1" },
		});

		const lock = holdDbLock(ctx.stateDir);
		locker.release = lock.release;
		ctx.runTicks();
		await flushAsync();

		assert.ok(ctx.rt.errors.length > 0, "lock error must be recorded");
		assert.ok(ctx.rt.pollPausedUntil > Date.now(), "lock error must pause polls");
		assert.equal(readHandling(db, eventId), null, "handling must not be written while locked");
		assert.equal(state.resolvedApprovals.has("call-1"), true, "call must stay queued after lock error");

		lock.release();
		// During the pause, polling does nothing.
		ctx.runTicks();
		await flushAsync();
		assert.equal(readHandling(db, eventId), null);

		// After the pause ends, one poll resolves the event once and drains the map.
		ctx.rt.pollPausedUntil = 0;
		const spy = spyBeginImmediate(db);
		try {
			ctx.runTicks();
			await flushAsync();
			assert.equal(readHandling(db, eventId)?.disposition, "accepted");
			assert.equal(state.resolvedApprovals.size, 0);
			assert.equal(spy.count(), 1);

			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 1, "subsequent poll must not write again");
		} finally {
			spy.restore();
		}
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 11: second connection writes the same event between read and transaction of createEvent", () => {
	const ctx = createLockTestRuntime("wt-idle-11-");
	try {
		const db = ctx.rt.openDb();
		const runId = "wz-race-create";
		const key = eventKey(runId, "approval-c1", PERMISSION_CONDITION);
		const now = Date.now();

		const restore = beforeNextBeginImmediate(db, () => {
			const other = openDatabase(databaseFile(ctx.stateDir));
			try {
				createEvent(
					other,
					"ev-other",
					key,
					runId,
					PERMISSION_CONDITION,
					PERMISSION_CONDITION,
					"other",
					true,
					now,
				);
			} finally {
				other.close();
			}
		});
		try {
			const result = createEvent(
				db,
				"ev-main",
				key,
				runId,
				PERMISSION_CONDITION,
				PERMISSION_CONDITION,
				"main",
				true,
				now,
			);
			assert.equal(result.created, false);
			assert.equal(result.event.id, "ev-other");
			assert.equal(eventsOfRun(db, runId).length, 1);
		} finally {
			restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 12: second connection handles event between read and transaction of resolveObsoleteEvent", () => {
	const ctx = createLockTestRuntime("wt-idle-12-");
	try {
		const db = ctx.rt.openDb();
		const runId = "wz-race-resolve";
		const evidenceId = "approval-c2";
		const key = eventKey(runId, evidenceId, PERMISSION_CONDITION);
		const now = Date.now();
		const { event } = createEvent(
			db,
			"ev-race-2",
			key,
			runId,
			PERMISSION_CONDITION,
			PERMISSION_CONDITION,
			null,
			true,
			now,
		);

		const restore = beforeNextBeginImmediate(db, () => {
			const other = openDatabase(databaseFile(ctx.stateDir));
			try {
				recordHandling(other, event.id, "discarded", "other-note", "other-owner", 7, now - 10);
			} finally {
				other.close();
			}
		});
		try {
			const resolved = resolveObsoleteEvent(db, runId, evidenceId, PERMISSION_CONDITION, "main-note", now);
			assert.equal(resolved?.id, event.id);
			const handling = readHandling(db, event.id);
			assert.equal(handling?.disposition, "discarded");
			assert.equal(handling?.note, "other-note");
			assert.equal(handling?.ownerId, "other-owner");
			assert.equal(handling?.ownerGeneration, 7);
		} finally {
			restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 13: settleByJobId settles the second open row when an earlier row with the same job id is settled", () => {
	const ctx = createLockTestRuntime("wt-idle-13-");
	try {
		const db = ctx.rt.openDb();
		const runId = "wz-dup-job";
		const now = Date.now();
		openExecution(db, "ex-1", runId, "background", "bash", "call-1", "bg_dup", "t1", "transcript", now);
		settleByJobId(db, runId, "bg_dup", "first done", now + 1);
		openExecution(db, "ex-2", runId, "background", "bash", "call-2", "bg_dup", "t2", "transcript", now + 2);

		assert.equal(readExecution(db, "ex-1")?.state, "settled");
		assert.equal(readExecution(db, "ex-2")?.state, "open");

		const settled = settleByJobId(db, runId, "bg_dup", "second done", now + 3);
		assert.ok(settled !== null);
		assert.equal(readExecution(db, "ex-2")?.state, "settled");
		assert.equal(readExecution(db, "ex-2")?.settlementEvidence, "second done");
	} finally {
		ctx.cleanup();
	}
});

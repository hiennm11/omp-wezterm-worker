/**
 * Tests that idle monitor polls of all three backends open no SQLite write transactions.
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { APPROVAL_WAKE_DELAY_MS } from "../extensions/lib/approval-wake.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { eventsOfRun } from "../extensions/lib/events.ts";
import { executionsOfRun, openExecution } from "../extensions/lib/executions.ts";
import { monitorJob, monitorNativeJob } from "../extensions/lib/monitor.ts";
import {
	createLockTestRuntime,
	flushAsync,
	seedActiveJob,
	spyBeginImmediate,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";

/** Build an OMP transcript containing two settled background jobs plus one unmatched job result. */
function writeSettledBgTranscript(sessionDir: string, at: number): string {
	const file = join(sessionDir, "session.jsonl");
	const entries: unknown[] = [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(at).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Do the task." }] },
		},
	];
	for (const idx of [1, 2]) {
		const callId = `call-${idx}`;
		const jobId = `bg_${idx}`;
		entries.push(
			{
				type: "message",
				id: `m-${callId}`,
				message: {
					role: "assistant",
					content: [{ type: "toolCall", id: callId, name: "bash", arguments: { command: `job ${idx}` } }],
				},
			},
			{
				type: "message",
				id: `r-${callId}`,
				message: {
					role: "toolResult",
					toolCallId: callId,
					toolName: "bash",
					content: [{ type: "text", text: `Backgrounded as job ${jobId}` }],
					details: { async: { state: "running", jobId, type: "bash" } },
				},
			},
		);
	}
	for (const jobId of ["bg_1", "bg_2", "bg_orphan"]) {
		entries.push({
			type: "custom_message",
			customType: "async-result",
			details: {
				meta: { source: { type: "report", value: "background job delivery" } },
				jobs: [{ jobId, type: "bash", status: "completed", label: jobId, durationMs: 100 }],
			},
		});
	}
	writeFileSync(file, `${entries.map((e) => JSON.stringify(e)).join("\n")}\n`, "utf8");
	return file;
}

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

test("case 1: idle OMP worker without background jobs opens 0 write transactions", async () => {
	const ctx = createLockTestRuntime("wt-idle-1-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-omp");
		job.sessionFile = writeMinimalTranscript(job.sessionDir, Date.now() - 5_000);
		ctx.rt.persist();
		monitorJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 2: idle OMP worker with 3 settled background jobs (1 without ledger row) opens 0 writes", async () => {
	const ctx = createLockTestRuntime("wt-idle-2-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-omp-bg");
		job.sessionFile = writeSettledBgTranscript(job.sessionDir, Date.now() - 5_000);
		ctx.rt.persist();
		monitorJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();

		const rows = executionsOfRun(ctx.rt.openDb(), job.id);
		assert.equal(rows.length, 2);
		assert.ok(rows.every((r) => r.state === "settled"));

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 3: idle Antigravity worker whose session started opens 0 write transactions", async () => {
	const ctx = createLockTestRuntime("wt-idle-3-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-agy", { backend: "agy", bypassPermissions: true });
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		state.lastActivityAt = Date.now();
		ctx.rt.agyStates.set(job.id, state);
		monitorAgyJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 4: idle Antigravity worker with open startup_blocked event opens 0 write transactions", async () => {
	const ctx = createLockTestRuntime("wt-idle-4-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-agy-blk", { backend: "agy", bypassPermissions: true });
		const state = createAgyRunState(job.id);
		state.startNotReady = true;
		state.sessionStarted = false;
		state.lastActivityAt = Date.now();
		ctx.rt.agyStates.set(job.id, state);
		monitorAgyJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();
		assert.equal(eventsOfRun(ctx.rt.openDb(), job.id).length, 1);

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 5: idle Claude Code worker with 50 settled calls opens 0 write transactions", async () => {
	const ctx = createLockTestRuntime("wt-idle-5-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-claude-50", { backend: "claude" });
		const state = seedClaudeState(job.id);
		for (let i = 1; i <= 50; i += 1) {
			const callId = `call-${i}`;
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "s-1",
				source: "tool.call.opened",
				payload: { callId, tool: "Bash" },
			});
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "s-1",
				source: "tool.call.settled",
				payload: { callId },
			});
		}
		ctx.rt.claudeStates.set(job.id, state);
		monitorNativeJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();
		assert.equal(state.resolvedApprovals.size, 0);

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 6: idle Claude Code worker with one open permission request opens 0 write transactions", async () => {
	const ctx = createLockTestRuntime("wt-idle-6-");
	try {
		const job = seedActiveJob(ctx.rt, "wz-idle-claude-perm", { backend: "claude" });
		const state = seedClaudeState(job.id);
		applyObservation(
			state,
			{
				backend: "claude",
				runId: job.id,
				sessionId: "s-1",
				source: "tool.check",
				payload: { callId: "call-ask", tool: "Bash", decision: "ask" },
			},
			Date.now() - APPROVAL_WAKE_DELAY_MS,
		);
		ctx.rt.claudeStates.set(job.id, state);
		monitorNativeJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();
		assert.equal(eventsOfRun(ctx.rt.openDb(), job.id).length, 1);

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

test("case 7: idle Claude Code worker with completed report and open execution row opens 0 writes", async () => {
	const ctx = createLockTestRuntime("wt-idle-7-");
	try {
		const now = Date.now();
		const job = seedActiveJob(ctx.rt, "wz-idle-claude-blk", { backend: "claude" });
		openExecution(
			ctx.rt.openDb(),
			"ex-open-1",
			job.id,
			"background",
			"Bash",
			"call-bg",
			"bg-1",
			"t1",
			"n",
			now,
		);
		const state = seedClaudeState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-1",
			source: "turn.complete",
			payload: { turnId: "turn-1", usage: null },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s-1",
			source: "report",
			payload: { cycleId: "turn-1", state: "completed", result: "done" },
		});
		ctx.rt.claudeStates.set(job.id, state);
		monitorNativeJob(ctx.rt, job, createDeliver(ctx.rt));
		ctx.runTicks();
		await flushAsync();
		assert.equal(job.status, "running");

		const spy = spyBeginImmediate(ctx.rt.openDb());
		try {
			ctx.runTicks();
			await flushAsync();
			ctx.runTicks();
			await flushAsync();
			assert.equal(spy.count(), 0);
			assert.equal(job.status, "running");
		} finally {
			spy.restore();
		}
	} finally {
		ctx.cleanup();
	}
});

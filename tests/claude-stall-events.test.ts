import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { CYCLE_OPEN_CALL_STALL_MS, CYCLE_SETTLE_MS } from "../extensions/lib/cycle-state.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { monitorNativeJob } from "../extensions/lib/monitor.ts";
import {
	fakeClock,
	fakeRuntime,
	flush,
	freshStateDir,
	removeStateDir,
	runningJob,
} from "./report-reminder-helpers.ts";

function claudeJob(sessionDir: string) {
	return { ...runningJob(sessionDir), backend: "claude" as const };
}

test("claude monitor raises needs_input immediately with payload and wakes owner once", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, wakes } = fakeRuntime(stateDir);
	try {
		const job = claudeJob(sessionDir);
		const state = createClaudeRunState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "session.start",
			payload: { sessionId: "sess-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "turn.start",
			payload: { turnId: "turn-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "report",
			payload: { cycleId: "turn-1", state: "needs_input", needs: "Pick option A or B." },
		});
		rt.jobs.set(job.id, job);
		rt.claudeStates.set(job.id, state);
		monitorNativeJob(rt, job, () => {});

		tick();
		await flush();
		tick();
		await flush();

		const events = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "needs_input");
		assert.equal(events.length, 1);
		assert.equal(events[0]?.payload, "Pick option A or B.");
		assert.equal(wakes.length, 1);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("claude monitor raises idle_after_working after 30s of a closed cycle and not before", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	try {
		const job = claudeJob(sessionDir);
		const state = createClaudeRunState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "session.start",
			payload: { sessionId: "sess-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "turn.start",
			payload: { turnId: "turn-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "report",
			payload: { cycleId: "turn-1", state: "working" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "turn.complete",
			payload: { turnId: "turn-1", usage: null },
		});
		rt.jobs.set(job.id, job);
		rt.claudeStates.set(job.id, state);
		monitorNativeJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(CYCLE_SETTLE_MS - 1);
		tick();
		await flush();
		assert.equal(
			eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "idle_after_working").length,
			0,
		);

		clock.advance(1);
		tick();
		await flush();
		const events = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "idle_after_working");
		assert.equal(events.length, 1);
		assert.equal(readHandling(rt.openDb(), events[0].id), null);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("claude monitor raises open_call_stall after 600s and resolves it on a new observation", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	try {
		const job = claudeJob(sessionDir);
		const state = createClaudeRunState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "session.start",
			payload: { sessionId: "sess-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "turn.start",
			payload: { turnId: "turn-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "tool.call.opened",
			payload: { callId: "call-1", tool: "bash" },
		});
		rt.jobs.set(job.id, job);
		rt.claudeStates.set(job.id, state);
		monitorNativeJob(rt, job, () => {});

		clock.advance(CYCLE_OPEN_CALL_STALL_MS - 1);
		tick();
		await flush();
		assert.equal(eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "open_call_stall").length, 0);

		clock.advance(1);
		tick();
		await flush();
		const events = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "open_call_stall");
		assert.equal(events.length, 1);
		assert.equal(readHandling(rt.openDb(), events[0].id), null);

		clock.advance(5_000);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "sess-1",
			source: "tool.call.settled",
			payload: { callId: "call-1" },
		});
		tick();
		await flush();
		assert.equal(readHandling(rt.openDb(), events[0].id)?.disposition, "accepted");
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("claude monitor raises none of the three events for completed or waiting reports", async () => {
	for (const reportState of ["completed", "waiting"] as const) {
		const stateDir = freshStateDir();
		const sessionDir = join(stateDir, "sessions", "wz-1");
		mkdirSync(sessionDir, { recursive: true });
		const clock = fakeClock();
		const { rt, tick } = fakeRuntime(stateDir);
		try {
			const job = claudeJob(sessionDir);
			const state = createClaudeRunState(job.id);
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "sess-1",
				source: "session.start",
				payload: { sessionId: "sess-1" },
			});
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "sess-1",
				source: "turn.start",
				payload: { turnId: "turn-1" },
			});
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "sess-1",
				source: "report",
				payload: {
					cycleId: "turn-1",
					state: reportState,
					result: reportState === "completed" ? "done" : null,
				},
			});
			applyObservation(state, {
				backend: "claude",
				runId: job.id,
				sessionId: "sess-1",
				source: "turn.complete",
				payload: { turnId: "turn-1", usage: null },
			});
			rt.jobs.set(job.id, job);
			rt.claudeStates.set(job.id, state);
			monitorNativeJob(rt, job, () => {});

			tick();
			await flush();
			clock.advance(CYCLE_SETTLE_MS);
			tick();
			await flush();

			const events = eventsOfRun(rt.openDb(), job.id).filter(
				(e) =>
					e.condition === "needs_input" ||
					e.condition === "idle_after_working" ||
					e.condition === "open_call_stall",
			);
			assert.equal(events.length, 0);
		} finally {
			clock.restore();
			rt.closeDb();
			removeStateDir(stateDir);
		}
	}
});

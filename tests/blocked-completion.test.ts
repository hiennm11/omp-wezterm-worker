import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE, type AgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { COMPLETION_BLOCKED_MS, decideBlockedCompletion } from "../extensions/lib/blocked-completion.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { expirableEvents } from "../extensions/lib/event-expiry.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { openExecution, settleByCallId } from "../extensions/lib/executions.ts";
import { monitorJob, monitorNativeJob } from "../extensions/lib/monitor.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { spyBeginImmediate } from "./db-lock-helpers.ts";
import { writeTranscript } from "./execution-helpers.ts";
import {
	eventsWithCondition,
	fakeClock,
	fakeRuntime,
	flush,
	freshStateDir,
	removeStateDir,
	runningJob,
	START,
} from "./report-reminder-helpers.ts";

function userEntry(id: string, at: number) {
	return {
		type: "message",
		id,
		timestamp: new Date(at).toISOString(),
		message: { role: "user", content: [{ type: "text", text: "do it" }] },
	};
}

function callEntry(id: string, name: string) {
	return {
		type: "message",
		id: `m-${id}`,
		message: { role: "assistant", content: [{ type: "toolCall", id, name }] },
	};
}

function resultEntry(id: string) {
	return {
		type: "message",
		id: `r-${id}`,
		message: { role: "toolResult", toolCallId: id, content: [{ type: "text", text: "ok" }] },
	};
}

function writeCycle(sessionDir: string, cycle: AgyCycle): void {
	writeFileSync(join(sessionDir, AGY_CYCLE_FILE), JSON.stringify(cycle), "utf8");
}

function addCompletedReport(sessionDir: string, runId: string, cycleId: string | null, result = "done") {
	appendReport(sessionDir, {
		runId,
		cycleId,
		state: "completed",
		result,
		dependency: null,
		resumeCondition: null,
		needs: null,
		detail: null,
	});
}

test("COMPLETION_BLOCKED_MS is 120 seconds and pure decision raises only at threshold", () => {
	assert.equal(COMPLETION_BLOCKED_MS, 120_000);
	const first = decideBlockedCompletion(null, "c1", true, "blocked", START);
	assert.equal(first.raise, false);
	assert.deepEqual(first.state, { evidenceId: "c1", blockedSince: START });

	const before = decideBlockedCompletion(first.state, "c1", true, "blocked", START + 119_999);
	assert.equal(before.raise, false);

	const atLimit = decideBlockedCompletion(first.state, "c1", true, "blocked", START + 120_000);
	assert.equal(atLimit.raise, true);

	const reset = decideBlockedCompletion(first.state, "c1", false, null, START + 120_000);
	assert.equal(reset.state, null);
	assert.equal(reset.raise, false);
});

test("OMP monitor raises completion_blocked once after 120s, names open row, and survives restart", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, wakes } = fakeRuntime(stateDir);
	try {
		const job = runningJob(sessionDir);
		job.sessionFile = writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			callEntry("call-1", "bash"),
		]);
		addCompletedReport(sessionDir, job.id, null, "finished");
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS - 1);
		tick();
		await flush();
		assert.equal(eventsWithCondition(rt, job.id, "completion_blocked").length, 0);
		assert.equal(job.status, "running");

		clock.advance(1);
		tick();
		await flush();
		const events = eventsWithCondition(rt, job.id, "completion_blocked");
		assert.equal(events.length, 1);
		assert.equal(wakes.length, 1);
		assert.equal(job.status, "running");
		const payload = JSON.parse(events[0].payload ?? "{}") as { blocker?: string };
		assert.match(payload.blocker ?? "", /bash/);
		assert.match(payload.blocker ?? "", /call-1/);
		assert.match(wakes[0], /bash/);
		assert.match(wakes[0], /call-1/);
		assert.match(wakes[0], /wezterm_worker_steer/);
		assert.match(wakes[0], /wezterm_worker_cancel/);

		// More polls write nothing and add no wake.
		const spy = spyBeginImmediate(rt.openDb());
		try {
			clock.advance(10_000);
			tick();
			await flush();
			assert.equal(spy.count(), 0);
			assert.equal(wakes.length, 1);
		} finally {
			spy.restore();
		}

		// Restarting the monitor on the same blocked cycle adds no second event or wake.
		monitorJob(rt, job, () => {});
		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS);
		tick();
		await flush();
		assert.equal(eventsWithCondition(rt, job.id, "completion_blocked").length, 1);
		assert.equal(wakes.length, 1);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("OMP monitor settles completion_blocked when blocker clears or cycle changes", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, wakes } = fakeRuntime(stateDir);
	try {
		const job = runningJob(sessionDir);
		job.sessionFile = writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			callEntry("call-1", "bash"),
		]);
		addCompletedReport(sessionDir, job.id, null, "first");
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS);
		tick();
		await flush();
		const firstEvents = eventsWithCondition(rt, job.id, "completion_blocked");
		assert.equal(firstEvents.length, 1);

		// A new cycle that is also blocked settles the first event and raises its own after 120s.
		const c2At = START + COMPLETION_BLOCKED_MS + 1_000;
		writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			callEntry("call-1", "bash"),
			userEntry("e2", c2At),
		]);
		clock.advance(1_000);
		addCompletedReport(sessionDir, job.id, null, "second");
		tick();
		await flush();
		assert.equal(readHandling(rt.openDb(), firstEvents[0].id)?.disposition, "accepted");
		assert.equal(eventsWithCondition(rt, job.id, "completion_blocked").length, 1);

		clock.advance(COMPLETION_BLOCKED_MS);
		tick();
		await flush();
		const allEvents = eventsWithCondition(rt, job.id, "completion_blocked");
		assert.equal(allEvents.length, 2);
		assert.equal(wakes.length, 2);

		// Settling the open call finishes the run and settles the second event.
		writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			callEntry("call-1", "bash"),
			userEntry("e2", c2At),
			resultEntry("call-1"),
		]);
		tick();
		await flush();
		assert.equal(job.status, "completed");
		assert.equal(job.result, "second");
		assert.equal(readHandling(rt.openDb(), allEvents[1].id)?.disposition, "accepted");
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("Claude Code monitor raises completion_blocked after 120s and skips it while permission is open", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, wakes } = fakeRuntime(stateDir);
	try {
		const job = { ...runningJob(sessionDir), backend: "claude" as const };
		const state = createClaudeRunState(job.id);
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "session.start",
			payload: { sessionId: "s1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "turn.start",
			payload: { turnId: "turn-1" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "tool.call.opened",
			payload: { callId: "call-perm", tool: "Bash" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "tool.check",
			payload: { callId: "call-perm", tool: "Bash", decision: "ask" },
		});
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "report",
			payload: { cycleId: "turn-1", state: "completed", result: "done" },
		});
		rt.jobs.set(job.id, job);
		rt.claudeStates.set(job.id, state);
		monitorNativeJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS + 5_000);
		tick();
		await flush();
		assert.equal(eventsWithCondition(rt, job.id, "completion_blocked").length, 0);
		assert.equal(job.status, "running");

		// Resolve permission request; turn is still open, so claudeCompletionBlocker now starts the clock.
		applyObservation(state, {
			backend: "claude",
			runId: job.id,
			sessionId: "s1",
			source: "tool.call.settled",
			payload: { callId: "call-perm" },
		});
		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS - 1);
		tick();
		await flush();
		assert.equal(eventsWithCondition(rt, job.id, "completion_blocked").length, 0);

		clock.advance(1);
		tick();
		await flush();
		const events = eventsWithCondition(rt, job.id, "completion_blocked");
		assert.equal(events.length, 1);
		assert.match(events[0].payload ?? "", /turn of the current cycle has not ended/);
		assert.ok(wakes.some((w) => w.includes("completion_blocked")));
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("Antigravity CLI monitor raises completion_blocked after 120s and settles when cleared", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	try {
		const job = { ...runningJob(sessionDir), backend: "agy" as const, bypassPermissions: true };
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: START,
			input: "task",
			note: false,
		});
		addCompletedReport(sessionDir, job.id, "agy-c1", "agy-done");
		openExecution(rt.openDb(), "ex-agy-1", job.id, "tool", "run_command", "call-agy-1", null, "t1", "n", START);
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(COMPLETION_BLOCKED_MS);
		tick();
		await flush();
		const events = eventsWithCondition(rt, job.id, "completion_blocked");
		assert.equal(events.length, 1);
		assert.match(events[0].payload ?? "", /run_command/);
		assert.match(events[0].payload ?? "", /call-agy-1/);
		assert.equal(job.status, "running");

		settleByCallId(rt.openDb(), job.id, "call-agy-1", "done", START + COMPLETION_BLOCKED_MS + 1_000);
		tick();
		await flush();
		assert.equal(job.status, "completed");
		assert.equal(job.result, "agy-done");
		assert.equal(readHandling(rt.openDb(), events[0].id)?.disposition, "accepted");

		const expired = expirableEvents(
			eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "completion_blocked"),
			[job],
			START + COMPLETION_BLOCKED_MS + 10_000,
			1_000,
		);
		assert.equal(expired.length, 1);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

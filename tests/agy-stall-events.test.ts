import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE, type AgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { applyAgyObservation, createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { CYCLE_OPEN_CALL_STALL_MS, CYCLE_SETTLE_MS } from "../extensions/lib/cycle-state.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { MISSING_REPORT_GRACE_MS } from "../extensions/lib/report-reminder.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import {
	fakeClock,
	fakeRuntime,
	flush,
	freshStateDir,
	removeStateDir,
	runningJob,
	START,
} from "./report-reminder-helpers.ts";

function agyJob(sessionDir: string) {
	return { ...runningJob(sessionDir), backend: "agy" as const, bypassPermissions: true };
}

function writeCycle(sessionDir: string, cycle: AgyCycle): void {
	writeFileSync(join(sessionDir, AGY_CYCLE_FILE), JSON.stringify(cycle), "utf8");
}

test("agy monitor raises needs_input immediately with payload and wakes owner once", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, wakes } = fakeRuntime(stateDir);
	try {
		const job = agyJob(sessionDir);
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: null,
			input: "task",
			note: false,
		});
		appendReport(sessionDir, {
			runId: job.id,
			cycleId: "agy-c1",
			state: "needs_input",
			result: null,
			dependency: null,
			resumeCondition: null,
			needs: "Confirm target directory.",
			detail: null,
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		tick();
		await flush();
		tick();
		await flush();

		const events = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "needs_input");
		assert.equal(events.length, 1);
		assert.equal(events[0]?.payload, "Confirm target directory.");
		assert.equal(wakes.length, 1);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("agy monitor raises idle_after_working after 30s of a closed cycle and not before", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	try {
		const job = agyJob(sessionDir);
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: START,
			input: "task",
			note: false,
		});
		appendReport(sessionDir, {
			runId: job.id,
			cycleId: "agy-c1",
			state: "working",
			result: null,
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: "running build",
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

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

test("agy monitor raises open_call_stall after 600s and resolves it on a new observation", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	try {
		const job = agyJob(sessionDir);
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: null,
			input: "task",
			note: false,
		});
		applyAgyObservation(state, {
			backend: "agy",
			runId: job.id,
			sessionId: null,
			source: "agy.pretooluse",
			payload: { event: "PreToolUse", toolCall: { id: "call-1", name: "run_command" } },
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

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
		applyAgyObservation(state, {
			backend: "agy",
			runId: job.id,
			sessionId: null,
			source: "agy.posttooluse",
			payload: { event: "PostToolUse", toolCall: { id: "call-1", name: "run_command" } },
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

test("agy monitor raises none of the three events for completed or waiting reports", async () => {
	for (const reportState of ["completed", "waiting"] as const) {
		const stateDir = freshStateDir();
		const sessionDir = join(stateDir, "sessions", "wz-1");
		mkdirSync(sessionDir, { recursive: true });
		const clock = fakeClock();
		const { rt, tick } = fakeRuntime(stateDir);
		try {
			const job = agyJob(sessionDir);
			const state = createAgyRunState(job.id);
			state.sessionStarted = true;
			writeCycle(sessionDir, {
				cycleId: "agy-c1",
				startedAt: START,
				closedAt: START,
				input: "task",
				note: false,
			});
			appendReport(sessionDir, {
				runId: job.id,
				cycleId: "agy-c1",
				state: reportState,
				result: reportState === "completed" ? "done" : null,
				dependency: reportState === "waiting" ? "ci" : null,
				resumeCondition: reportState === "waiting" ? "ci done" : null,
				needs: null,
				detail: null,
			});
			rt.jobs.set(job.id, job);
			rt.agyStates.set(job.id, state);
			monitorAgyJob(rt, job, () => {});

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

test("agy monitor keeps an earlier cycle missing_report pending when a new cycle reports needs_input", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, prompts } = fakeRuntime(stateDir);
	try {
		const job = agyJob(sessionDir);
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: START,
			input: "task",
			note: false,
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		clock.advance(CYCLE_SETTLE_MS);
		tick();
		await flush();
		assert.equal(prompts.length, 1);

		clock.advance(MISSING_REPORT_GRACE_MS);
		tick();
		await flush();
		const missingEvents = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "missing_report");
		assert.equal(missingEvents.length, 1);
		assert.equal(readHandling(rt.openDb(), missingEvents[0].id), null);

		const nextStart = START + CYCLE_SETTLE_MS + MISSING_REPORT_GRACE_MS + 1_000;
		writeCycle(sessionDir, {
			cycleId: "agy-c2",
			startedAt: nextStart,
			closedAt: null,
			input: "follow-up",
			note: false,
		});
		appendReport(sessionDir, {
			runId: job.id,
			cycleId: "agy-c2",
			state: "needs_input",
			result: null,
			dependency: null,
			resumeCondition: null,
			needs: "Choose the branch.",
			detail: null,
		});
		tick();
		await flush();

		const needsEvents = eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "needs_input");
		assert.equal(needsEvents.length, 1);
		assert.equal(readHandling(rt.openDb(), missingEvents[0].id), null);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

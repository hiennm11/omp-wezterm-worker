/**
 * The rate limit of an Antigravity CLI worker.
 *
 * A worker of the Antigravity CLI that hits its quota closes its cycle with
 * `stopError`. The monitor raises one `rate_limited` event instead of sending
 * a reminder or `missing_report`. A new cycle resolves the event, also after
 * a restart.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE, type AgyCycle, readAgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { agyRateLimitDecision } from "../extensions/lib/agy-rate-limit.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { eventsOfRun, pendingEvents, readHandling } from "../extensions/lib/events.ts";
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

const HOOK_PATH = join(import.meta.dirname, "..", "extensions", "agy-mod", "hooks", "hook.cjs");

const QUOTA_ERROR =
	"generating and executing: transport error (ResourceExhausted, HTTP 429): Individual quota reached. " +
	"Please upgrade your subscription to increase your limits. Resets in 1h33m16s.: " +
	"RESOURCE_EXHAUSTED (code 429): Individual quota reached. " +
	"Please upgrade your subscription to increase your limits. Resets in 1h33m16s.";

function agyJob(sessionDir: string) {
	return { ...runningJob(sessionDir), backend: "agy" as const, bypassPermissions: true, timeoutMs: 600_000 };
}

function writeCycle(sessionDir: string, cycle: AgyCycle): void {
	writeFileSync(join(sessionDir, AGY_CYCLE_FILE), JSON.stringify(cycle), "utf8");
}

function runHook(sessionDir: string, payload: Record<string, unknown>): void {
	const result = spawnSync(process.execPath, [HOOK_PATH], {
		input: JSON.stringify(payload),
		env: { ...process.env, WEZTERM_WORKER_SESSION_DIR: sessionDir },
		encoding: "utf8",
	});
	assert.equal(result.status, 0, result.stderr);
}

test("hook.cjs writes stopError and closedAt to the cycle file in one write", () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	try {
		runHook(sessionDir, { hookEventName: "SessionStart", lastUserInput: "task" });
		runHook(sessionDir, { hookEventName: "Stop", fullyIdle: true, error: QUOTA_ERROR });

		const raw = JSON.parse(readFileSync(join(sessionDir, AGY_CYCLE_FILE), "utf8")) as Record<string, unknown>;
		assert.equal(typeof raw.closedAt, "number");
		assert.equal(raw.stopError, QUOTA_ERROR);

		const cycle = readAgyCycle(sessionDir);
		assert.ok(cycle !== null);
		assert.equal(cycle.closedAt, raw.closedAt);
		assert.equal(cycle.stopError, QUOTA_ERROR);
	} finally {
		removeStateDir(stateDir);
	}
});

test("hook.cjs omits stopError when Stop has an empty or absent error", () => {
	for (const error of [undefined, ""]) {
		const stateDir = freshStateDir();
		const sessionDir = join(stateDir, "sessions", "wz-1");
		mkdirSync(sessionDir, { recursive: true });
		try {
			runHook(sessionDir, { hookEventName: "SessionStart", lastUserInput: "task" });
			const payload: Record<string, unknown> = { hookEventName: "Stop", fullyIdle: true };
			if (error !== undefined) payload.error = error;
			runHook(sessionDir, payload);

			const raw = JSON.parse(readFileSync(join(sessionDir, AGY_CYCLE_FILE), "utf8")) as Record<
				string,
				unknown
			>;
			assert.equal("stopError" in raw, false);
			assert.equal(readAgyCycle(sessionDir)?.stopError, null);
		} finally {
			removeStateDir(stateDir);
		}
	}
});

test("agyRateLimitDecision parses the exact 2026-12-25 quota error and reset time", () => {
	const closedAt = 1_700_000_000_000;
	const cycle: AgyCycle = {
		cycleId: "agy-c1",
		startedAt: closedAt - 5_000,
		closedAt,
		input: "task",
		note: false,
		stopError: QUOTA_ERROR,
	};
	const decision = agyRateLimitDecision(cycle);
	assert.deepEqual(decision, {
		limited: true,
		resetsAt: closedAt + (1 * 3600 + 33 * 60 + 16) * 1000,
		rateLimitType: null,
		apiErrorStatus: 429,
	});
});

test("agyRateLimitDecision handles quota errors without a reset time or with minutes and seconds", () => {
	const closedAt = 1_700_000_000_000;
	const noTime: AgyCycle = {
		cycleId: "agy-c1",
		startedAt: closedAt - 1_000,
		closedAt,
		input: "task",
		note: false,
		stopError: "RESOURCE_EXHAUSTED (code 429): Individual quota reached.",
	};
	assert.deepEqual(agyRateLimitDecision(noTime), {
		limited: true,
		resetsAt: null,
		rateLimitType: null,
		apiErrorStatus: 429,
	});

	const minSec: AgyCycle = {
		...noTime,
		stopError: "RESOURCE_EXHAUSTED (code 429): Individual quota reached. Resets in 12m34s.",
	};
	assert.deepEqual(agyRateLimitDecision(minSec), {
		limited: true,
		resetsAt: closedAt + (12 * 60 + 34) * 1000,
		rateLimitType: null,
		apiErrorStatus: 429,
	});

	assert.equal(
		agyRateLimitDecision({ ...noTime, stopError: "transport error: connection reset" }),
		null,
	);
	assert.equal(agyRateLimitDecision({ ...noTime, closedAt: null }), null);
});

test("monitorAgyJob sends one rate_limited event, no reminder, no missing_report, and keeps running", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, prompts, wakes } = fakeRuntime(stateDir);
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
			stopError: QUOTA_ERROR,
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		tick();
		await flush();
		clock.advance(MISSING_REPORT_GRACE_MS + 1_000);
		tick();
		await flush();

		const events = eventsOfRun(rt.openDb(), job.id);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.condition, "rate_limited");
		assert.equal(events[0]?.id, "ev-wz-1-rate-limit-agy-c1-rate_limited");
		assert.deepEqual(JSON.parse(events[0]?.payload ?? "{}"), {
			resetsAt: START + (1 * 3600 + 33 * 60 + 16) * 1000,
			rateLimitType: null,
			apiErrorStatus: 429,
		});
		assert.equal(prompts.length, 0);
		assert.equal(wakes.length, 1);
		assert.equal(job.status, "running");
		assert.equal(job.timeoutMs, 600_000);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("monitorAgyJob still sends a reminder for a Stop error without RESOURCE_EXHAUSTED", async () => {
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
			stopError: "transport error: connection reset",
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		tick();
		await flush();

		assert.equal(prompts.length, 1);
		assert.equal(
			eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "rate_limited").length,
			0,
		);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("monitorAgyJob lets a bound report in the same cycle win and complete the run", async () => {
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
			stopError: QUOTA_ERROR,
		});
		appendReport(sessionDir, {
			runId: job.id,
			cycleId: "agy-c1",
			state: "completed",
			result: "all done",
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: null,
		});
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		tick();
		await flush();

		assert.equal(job.status, "completed");
		assert.equal(
			eventsOfRun(rt.openDb(), job.id).filter((e) => e.condition === "rate_limited").length,
			0,
		);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("a new cycle resolves rate_limited in the same monitor and after a restart", async () => {
	for (const restart of [false, true]) {
		const stateDir = freshStateDir();
		const sessionDir = join(stateDir, "sessions", "wz-1");
		mkdirSync(sessionDir, { recursive: true });
		const clock = fakeClock();
		const first = fakeRuntime(stateDir);
		let second: ReturnType<typeof fakeRuntime> | null = null;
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
				stopError: QUOTA_ERROR,
			});
			first.rt.jobs.set(job.id, job);
			first.rt.agyStates.set(job.id, state);
			monitorAgyJob(first.rt, job, () => {});

			first.tick();
			await flush();
			const raised = eventsOfRun(first.rt.openDb(), job.id).filter((e) => e.condition === "rate_limited");
			assert.equal(raised.length, 1);
			assert.equal(pendingEvents(first.rt.openDb()).length, 1);

			writeCycle(sessionDir, {
				cycleId: "agy-c2",
				startedAt: START + 10_000,
				closedAt: null,
				input: "continue",
				note: false,
			});

			if (restart) {
				first.rt.closeDb();
				second = fakeRuntime(stateDir);
				const restoredJob = agyJob(sessionDir);
				const restoredState = createAgyRunState(restoredJob.id);
				restoredState.sessionStarted = true;
				second.rt.jobs.set(restoredJob.id, restoredJob);
				second.rt.agyStates.set(restoredJob.id, restoredState);
				monitorAgyJob(second.rt, restoredJob, () => {});
				second.tick();
				await flush();
				assert.equal(pendingEvents(second.rt.openDb()).length, 0);
				assert.equal(readHandling(second.rt.openDb(), raised[0].id)?.disposition, "accepted");
			} else {
				first.tick();
				await flush();
				assert.equal(pendingEvents(first.rt.openDb()).length, 0);
				assert.equal(readHandling(first.rt.openDb(), raised[0].id)?.disposition, "accepted");
			}
		} finally {
			clock.restore();
			second?.rt.closeDb();
			first.rt.closeDb();
			removeStateDir(stateDir);
		}
	}
});

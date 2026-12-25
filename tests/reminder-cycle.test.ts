/**
 * A reminder opens a new cycle in the transcript or cycle file of the worker.
 *
 * The monitor must recognize its own reminder and never send a second reminder
 * for the same instruction of the owner. The owner wakes once the grace from
 * the first reminder passes.
 */

import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE, type AgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { CYCLE_SETTLE_MS } from "../extensions/lib/cycle-state.ts";
import { monitorJob } from "../extensions/lib/monitor.ts";
import { MISSING_REPORT_GRACE_MS, reminderText } from "../extensions/lib/report-reminder.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { writeTranscript } from "./execution-helpers.ts";
import {
	ANSWER,
	eventsWithCondition,
	fakeClock,
	fakeRuntime,
	flush,
	freshStateDir,
	removeStateDir,
	runningJob,
	START,
	USER,
} from "./report-reminder-helpers.ts";

function userMsg(id: string, text: string, timestamp: number, asString = false) {
	return {
		type: "message",
		id,
		timestamp,
		message: { role: "user", content: asString ? text : [{ type: "text", text }] },
	};
}

function answerMsg(id: string, text: string, timestamp: number) {
	return {
		type: "message",
		id,
		timestamp,
		message: { role: "assistant", content: [{ type: "text", text }] },
	};
}

function writeAgyCycle(sessionDir: string, cycle: AgyCycle): void {
	writeFileSync(join(sessionDir, AGY_CYCLE_FILE), JSON.stringify(cycle), "utf8");
}

type OmpCtx = {
	sessionDir: string;
	entries: unknown[];
	write: () => void;
	job: ReturnType<typeof runningJob>;
	rt: ReturnType<typeof fakeRuntime>["rt"];
	tick: () => Promise<void>;
	advance: (ms: number) => void;
	prompts: string[];
	wakes: string[];
};

type AgyCtx = Omit<OmpCtx, "entries" | "write">;

async function withOmp(initial: unknown[], fn: (ctx: OmpCtx) => Promise<void>) {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	const clock = fakeClock();
	const { rt, tick, prompts, wakes } = fakeRuntime(stateDir);
	try {
		const entries = [...initial];
		const write = () => writeTranscript(sessionDir, "a.jsonl", entries);
		const job = runningJob(sessionDir);
		job.sessionFile = write();
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});
		await fn({
			sessionDir,
			entries,
			write,
			job,
			rt,
			tick: async () => {
				tick();
				await flush();
			},
			advance: clock.advance,
			prompts,
			wakes,
		});
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
}

async function withAgy(initial: AgyCycle, fn: (ctx: AgyCtx) => Promise<void>) {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick, prompts, wakes } = fakeRuntime(stateDir);
	try {
		const job = { ...runningJob(sessionDir), backend: "agy" as const, bypassPermissions: true };
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeAgyCycle(sessionDir, initial);
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});
		await fn({
			sessionDir,
			job,
			rt,
			tick: async () => {
				tick();
				await flush();
			},
			advance: clock.advance,
			prompts,
			wakes,
		});
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
}

test("omp prose reply to reminder gets one reminder in 10 minutes and wakes once at 120s", async () => {
	await withOmp([USER, ANSWER], async ({ entries, write, job, rt, tick, advance, prompts, wakes }) => {
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 1);

		const sentAt = START + CYCLE_SETTLE_MS;
		entries.push(userMsg("e2", prompts[0], sentAt + 1_000), answerMsg("e3", "All done.", sentAt + 2_000));
		write();
		advance(2_000);
		await tick();

		advance(MISSING_REPORT_GRACE_MS - 2_001);
		await tick();
		assert.equal(prompts.length, 1, "no second reminder before grace");
		assert.equal(wakes.length, 0, "no wake before 120s after reminder");

		advance(1);
		await tick();
		assert.equal(prompts.length, 1);
		assert.equal(wakes.length, 1, "owner wakes once at 120s");
		assert.equal(eventsWithCondition(rt, job.id, "missing_report").length, 1);

		for (let step = 0; step < 16; step += 1) {
			advance(30_000);
			await tick();
		}
		assert.equal(prompts.length, 1, "one reminder in 10 minutes");
		assert.equal(wakes.length, 1, "one wake in 10 minutes");
	});
});

test("omp recognizes reminder when user message content is a plain string", async () => {
	await withOmp([USER, ANSWER], async ({ entries, write, tick, advance, prompts, wakes }) => {
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 1);

		const sentAt = START + CYCLE_SETTLE_MS;
		entries.push(
			userMsg("e2", prompts[0], sentAt + 1_000, true),
			answerMsg("e3", "Still prose.", sentAt + 2_000),
		);
		write();
		advance(2_000);
		await tick();
		advance(MISSING_REPORT_GRACE_MS - 2_000);
		await tick();
		assert.equal(prompts.length, 1, "no second reminder for string content");
		assert.equal(wakes.length, 1);
	});
});

test("omp new owner instruction after reminder gets its own reminder", async () => {
	await withOmp([USER, ANSWER], async ({ entries, write, tick, advance, prompts }) => {
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 1);

		const sentAt = START + CYCLE_SETTLE_MS;
		entries.push(
			userMsg("e2", prompts[0], sentAt + 1_000),
			answerMsg("e3", "Prose.", sentAt + 2_000),
			userMsg("e4", "Run the next step.", sentAt + 5_000),
			answerMsg("e5", "Done again.", sentAt + 6_000),
		);
		write();
		advance(6_000);
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 2, "new owner instruction gets its own reminder");
	});
});

test("omp report in reminder cycle gives no wake", async () => {
	await withOmp(
		[USER, ANSWER],
		async ({ sessionDir, entries, write, job, tick, advance, prompts, wakes }) => {
			await tick();
			advance(CYCLE_SETTLE_MS);
			await tick();
			const sentAt = START + CYCLE_SETTLE_MS;
			entries.push(userMsg("e2", prompts[0], sentAt + 1_000), answerMsg("e3", "Reported.", sentAt + 2_000));
			write();
			advance(2_000);
			appendReport(sessionDir, {
				runId: job.id,
				cycleId: null,
				state: "waiting",
				result: null,
				dependency: "ci",
				resumeCondition: "ci passes",
				needs: null,
				detail: null,
			});
			await tick();
			advance(MISSING_REPORT_GRACE_MS);
			await tick();
			assert.equal(prompts.length, 1);
			assert.equal(wakes.length, 0, "report in reminder cycle gives no wake");
		},
	);
});

test("omp restart in reminder cycle sends no second reminder", async () => {
	await withOmp([USER, ANSWER], async ({ entries, write, job, rt, tick, advance, prompts, wakes }) => {
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		const sentAt = START + CYCLE_SETTLE_MS;
		entries.push(userMsg("e2", prompts[0], sentAt + 1_000), answerMsg("e3", "Prose.", sentAt + 2_000));
		write();

		const restored = { ...job, missingReportReminder: job.missingReportReminder };
		rt.jobs.set(restored.id, restored);
		monitorJob(rt, restored, () => {});

		advance(2_000);
		await tick();
		advance(MISSING_REPORT_GRACE_MS - 2_000);
		await tick();
		assert.equal(prompts.length, 1, "restart sends no second reminder");
		assert.equal(wakes.length, 1);
	});
});

test("omp user message naming another worker id is not the reminder of this run", async () => {
	const initial = [userMsg("e0", reminderText("wz-other"), START), answerMsg("e1", "Done.", START + 1_000)];
	await withOmp(initial, async ({ tick, advance, prompts }) => {
		await tick();
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 1, "another worker id is not this run's reminder");
	});
});

test("agy prose reply to reminder gets one reminder in 10 minutes and wakes once at 120s", async () => {
	const first: AgyCycle = {
		cycleId: "agy-c1",
		startedAt: START,
		closedAt: START,
		input: "task",
		note: false,
	};
	await withAgy(first, async ({ sessionDir, tick, advance, prompts, wakes }) => {
		await tick();
		assert.equal(prompts.length, 1);

		writeAgyCycle(sessionDir, {
			cycleId: "agy-c2",
			startedAt: START + 1_000,
			closedAt: START + 2_000,
			input: prompts[0],
			note: false,
		});
		advance(MISSING_REPORT_GRACE_MS - 1);
		await tick();
		assert.equal(prompts.length, 1, "no second reminder before grace");
		assert.equal(wakes.length, 0, "no wake before 120s after reminder");

		advance(1);
		await tick();
		assert.equal(prompts.length, 1);
		assert.equal(wakes.length, 1, "owner wakes once at 120s");

		for (let step = 0; step < 16; step += 1) {
			advance(30_000);
			await tick();
		}
		assert.equal(prompts.length, 1, "one reminder in 10 minutes");
		assert.equal(wakes.length, 1, "one wake in 10 minutes");
	});
});

test("omp reminder cycle without stored reminder wakes owner after settle time", async () => {
	const initial = [userMsg("e0", reminderText("wz-1"), START), answerMsg("e1", "Prose.", START + 1_000)];
	await withOmp(initial, async ({ tick, advance, prompts, wakes }) => {
		await tick();
		assert.equal(wakes.length, 0, "waits while cycle settles");
		advance(CYCLE_SETTLE_MS);
		await tick();
		assert.equal(prompts.length, 0, "never sends a reminder for a reminder cycle");
		assert.equal(wakes.length, 1, "wakes owner after settle time");
	});
});

test("agy user message naming another worker id is not the reminder of this run", async () => {
	const other: AgyCycle = {
		cycleId: "agy-c1",
		startedAt: START,
		closedAt: START,
		input: reminderText("wz-other"),
		note: false,
	};
	await withAgy(other, async ({ tick, prompts }) => {
		await tick();
		assert.equal(prompts.length, 1, "another worker id gets a reminder");
	});
});

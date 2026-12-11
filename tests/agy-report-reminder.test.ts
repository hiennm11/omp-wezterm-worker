/**
 * The reminder for a worker of the Antigravity CLI that ends a cycle without a report.
 *
 * The first turn of that worker cannot call the report tool, so the reminder
 * does not wait for the settle time. The omp path keeps the settle time.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import type { AgyCycle } from "../extensions/lib/agy-cycle.ts";
import { agyCycleState } from "../extensions/lib/agy-monitor.ts";
import type { AgyRunState } from "../extensions/lib/agy-run-state.ts";
import { CYCLE_SETTLE_MS, type CycleState } from "../extensions/lib/cycle-state.ts";
import { MISSING_REPORT_GRACE_MS, missingReportAction } from "../extensions/lib/report-reminder.ts";

const START = 1_000_000;

function cycle(closedAt: number | null): AgyCycle {
	return { cycleId: "c1", startedAt: START - 22_000, closedAt, input: "task", note: false };
}

function runState(openCalls: number): AgyRunState {
	const calls = new Map<string, string>();
	for (let i = 0; i < openCalls; i += 1) calls.set(`call-${i}`, "tool");
	return { lastActivityAt: START, openCalls: calls } as AgyRunState;
}

test("an agy cycle that closed 1 s ago without a report gets a reminder at once", () => {
	const state = agyCycleState(cycle(START), runState(0), START + 1000);
	assert.equal(missingReportAction(state, null, START + 1000), "nudge");
});

test("an agy cycle keeps one reminder and then waits for the grace", () => {
	const state = agyCycleState(cycle(START), runState(0), START + 1000);
	const reminder = { evidenceId: state.evidenceId, sentAt: START + 1000 };
	assert.equal(missingReportAction(state, reminder, START + 2000), "wait");
	assert.equal(missingReportAction(state, reminder, START + 1000 + MISSING_REPORT_GRACE_MS), "wake");
});

test("an open call of an agy cycle blocks the reminder", () => {
	const state = agyCycleState(cycle(START), runState(1), START + 1000);
	assert.equal(missingReportAction(state, null, START + CYCLE_SETTLE_MS * 2), "wait");
});

test("an open agy cycle gets no reminder", () => {
	const state = agyCycleState(cycle(null), runState(0), START + 1000);
	assert.equal(missingReportAction(state, null, START + CYCLE_SETTLE_MS * 2), "wait");
});

test("the omp path still waits for the settle time", () => {
	const state: CycleState = {
		evidenceId: "e0",
		terminalTurn: 1,
		closed: true,
		thinking: false,
		open: false,
		closedSince: START,
		lastEntryId: "e1",
		lastEntryAt: START,
	};
	assert.equal(missingReportAction(state, null, START + 1000), "wait");
	assert.equal(missingReportAction(state, null, START + CYCLE_SETTLE_MS), "nudge");
});

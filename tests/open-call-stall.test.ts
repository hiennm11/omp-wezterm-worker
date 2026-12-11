import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readCallLedger } from "../extensions/lib/calls.ts";
import { eventEvidenceId, settleCycleEvents } from "../extensions/lib/cycle-event.ts";
import {
	CYCLE_OPEN_CALL_STALL_MS,
	cycleInterventionCondition,
	needsOpenCallStall,
	readCycleState,
} from "../extensions/lib/cycle-state.ts";
import { expirableEvents } from "../extensions/lib/event-expiry.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { decideFromReports } from "../extensions/lib/report-decision.ts";
import { fakeRuntime, runningJob, START } from "./report-reminder-helpers.ts";

function writeTranscript(dir: string, lines: unknown[]): string {
	const file = join(dir, "a.jsonl");
	writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"), "utf8");
	return file;
}

test("an open tool call raises open_call_stall at CYCLE_OPEN_CALL_STALL_MS", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-open-stall-"));
	try {
		const file = writeTranscript(dir, [
			{
				type: "message",
				id: "e0",
				timestamp: START,
				message: { role: "user", content: [{ type: "text", text: "do it" }] },
			},
			{
				type: "message",
				id: "e1",
				timestamp: START,
				message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
			},
		]);
		const ledger = readCallLedger(file);
		const decision = decideFromReports(ledger, []);
		assert.equal(decision.condition, null);

		const state = readCycleState(ledger, null, START);
		assert.equal(state.open, true);
		assert.equal(needsOpenCallStall(state, START + CYCLE_OPEN_CALL_STALL_MS - 1), false);
		assert.equal(
			cycleInterventionCondition(state, false, START + CYCLE_OPEN_CALL_STALL_MS - 1, decision.condition),
			null,
		);
		assert.equal(needsOpenCallStall(state, START + CYCLE_OPEN_CALL_STALL_MS), true);
		assert.equal(
			cycleInterventionCondition(state, false, START + CYCLE_OPEN_CALL_STALL_MS, decision.condition),
			"open_call_stall",
		);
		assert.equal(eventEvidenceId(state, "open_call_stall"), "e0@e1");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settleCycleEvents raises open_call_stall, resolves it on a new entry, and allows a later stall", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-open-stall-ev-"));
	const stateDir = join(dir, "state");
	const { rt } = fakeRuntime(stateDir);
	try {
		const sessionDir = join(dir, "session");
		const firstFile = writeTranscript(dir, [
			{
				type: "message",
				id: "e0",
				timestamp: START,
				message: { role: "user", content: [{ type: "text", text: "do it" }] },
			},
			{
				type: "message",
				id: "e1",
				timestamp: START,
				message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
			},
		]);
		const firstLedger = readCallLedger(firstFile);
		const firstCycle = readCycleState(firstLedger, null, START);
		const stallTime = START + CYCLE_OPEN_CALL_STALL_MS;
		const firstCond = cycleInterventionCondition(firstCycle, false, stallTime, null);
		assert.equal(firstCond, "open_call_stall");

		const job = runningJob(sessionDir);
		settleCycleEvents(rt, job, firstCycle, firstCond, stallTime);

		const db = rt.openDb();
		const firstEvents = eventsOfRun(db, job.id);
		assert.equal(firstEvents.length, 1);
		assert.equal(firstEvents[0]?.condition, "open_call_stall");
		assert.equal(readHandling(db, firstEvents[0].id), null);

		// A later tick on the same stalled entry must not resolve the current stall.
		settleCycleEvents(rt, job, firstCycle, firstCond, stallTime + 2_000);
		assert.equal(readHandling(db, firstEvents[0].id), null);

		// A new transcript entry settles the call and resolves the stall as obsolete.
		const nextTime = stallTime + 5_000;
		const secondFile = writeTranscript(dir, [
			{
				type: "message",
				id: "e0",
				timestamp: START,
				message: { role: "user", content: [{ type: "text", text: "do it" }] },
			},
			{
				type: "message",
				id: "e1",
				timestamp: START,
				message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
			},
			{
				type: "message",
				id: "e2",
				timestamp: nextTime,
				message: { role: "toolResult", toolCallId: "call-1", content: [{ type: "text", text: "ok" }] },
			},
			{
				type: "message",
				id: "e3",
				timestamp: nextTime,
				message: { role: "assistant", content: [{ type: "toolCall", id: "call-2", name: "bash" }] },
			},
		]);
		const secondLedger = readCallLedger(secondFile);
		const secondCycle = readCycleState(secondLedger, firstCycle, nextTime);
		assert.equal(cycleInterventionCondition(secondCycle, false, nextTime, null), null);
		settleCycleEvents(rt, job, secondCycle, null, nextTime);
		assert.equal(readHandling(db, firstEvents[0].id)?.disposition, "accepted");

		// A second stall on the new entry creates a second event.
		const secondStallTime = nextTime + CYCLE_OPEN_CALL_STALL_MS;
		const secondCond = cycleInterventionCondition(secondCycle, false, secondStallTime, null);
		assert.equal(secondCond, "open_call_stall");
		settleCycleEvents(rt, job, secondCycle, secondCond, secondStallTime);

		const allEvents = eventsOfRun(db, job.id);
		assert.equal(allEvents.length, 2);
		assert.equal(allEvents[1]?.id, `ev-${job.id}-e0@e3-open_call_stall`);
		assert.equal(readHandling(db, allEvents[1].id), null);

		// open_call_stall is expirable after the run ends.
		const finishedJob = { ...job, status: "completed" as const, finishedAt: secondStallTime };
		const expirable = expirableEvents(
			[allEvents[1]],
			[finishedJob],
			secondStallTime + 24 * 60 * 60 * 1000,
			24 * 60 * 60 * 1000,
		);
		assert.equal(expirable.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

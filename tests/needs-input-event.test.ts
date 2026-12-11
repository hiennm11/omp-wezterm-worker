import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readCallLedger } from "../extensions/lib/calls.ts";
import { settleCycleEvents } from "../extensions/lib/cycle-event.ts";
import { cycleInterventionCondition, readCycleState } from "../extensions/lib/cycle-state.ts";
import { expirableEvents } from "../extensions/lib/event-expiry.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { decideFromReports } from "../extensions/lib/report-decision.ts";
import type { WorkerReport } from "../extensions/lib/report-model.ts";
import { fakeRuntime, runningJob, START } from "./report-reminder-helpers.ts";

function writeTranscript(dir: string, lines: unknown[]): string {
	const file = join(dir, "a.jsonl");
	writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"), "utf8");
	return file;
}

function needsInputReport(needs: string | null): WorkerReport {
	return {
		runId: "wz-1",
		state: "needs_input",
		result: null,
		dependency: null,
		resumeCondition: null,
		needs,
		detail: null,
	};
}

test("needs_input report raises needs_input immediately regardless of cycle end", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-needs-input-"));
	try {
		const openFile = writeTranscript(dir, [
			{
				type: "message",
				id: "e0",
				timestamp: 1000,
				message: { role: "user", content: [{ type: "text", text: "do it" }] },
			},
			{
				type: "message",
				id: "e1",
				timestamp: 1000,
				message: { role: "assistant", content: [{ type: "toolCall", id: "call-1", name: "bash" }] },
			},
		]);
		const openLedger = readCallLedger(openFile);
		const openDecision = decideFromReports(openLedger, [needsInputReport("Choose A or B.")]);
		assert.equal(openDecision.condition, "needs_input");
		assert.equal(openDecision.needs, "Choose A or B.");
		const openCycle = readCycleState(openLedger, null, 1000);
		assert.equal(cycleInterventionCondition(openCycle, true, 1000, openDecision.condition), "needs_input");

		const terminalFile = writeTranscript(dir, [
			{
				type: "message",
				id: "e0",
				timestamp: 1000,
				message: { role: "user", content: [{ type: "text", text: "do it" }] },
			},
			{
				type: "message",
				id: "e1",
				timestamp: 1000,
				message: { role: "assistant", content: [{ type: "text", text: "Waiting for answer." }] },
			},
		]);
		const terminalLedger = readCallLedger(terminalFile);
		const terminalDecision = decideFromReports(terminalLedger, [needsInputReport("Need branch name.")]);
		assert.equal(terminalDecision.condition, "needs_input");
		assert.equal(terminalDecision.needs, "Need branch name.");
		const terminalCycle = readCycleState(terminalLedger, null, 1000);
		assert.equal(
			cycleInterventionCondition(terminalCycle, true, 1000, terminalDecision.condition),
			"needs_input",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settleCycleEvents records needs_input with payload and never auto-resolves it", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-needs-input-ev-"));
	const stateDir = join(dir, "state");
	const { rt } = fakeRuntime(stateDir);
	try {
		const sessionDir = join(dir, "session");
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
				message: { role: "assistant", content: [{ type: "text", text: "Need input." }] },
			},
		]);
		const ledger = readCallLedger(file);
		const decision = decideFromReports(ledger, [needsInputReport("Which target branch?")]);
		const cycle = readCycleState(ledger, null, START);
		const condition = cycleInterventionCondition(cycle, true, START, decision.condition);
		const job = runningJob(sessionDir);

		settleCycleEvents(rt, job, cycle, condition, START, false, decision.needs);

		const db = rt.openDb();
		const events = eventsOfRun(db, job.id);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.condition, "needs_input");
		assert.equal(events[0]?.payload, "Which target branch?");
		assert.equal(events[0]?.actionable, true);

		// A later transcript tick must not resolve needs_input.
		settleCycleEvents(rt, job, cycle, null, START + 5000);
		assert.equal(readHandling(db, events[0].id), null);

		// needs_input is not expirable even after the run ends.
		const finishedJob = { ...job, status: "completed" as const, finishedAt: START };
		assert.deepEqual(
			expirableEvents(events, [finishedJob], START + 48 * 60 * 60 * 1000, 24 * 60 * 60 * 1000),
			[],
		);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

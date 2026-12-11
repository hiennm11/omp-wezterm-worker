import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readCallLedger } from "../extensions/lib/calls.ts";
import { settleCycleEvents } from "../extensions/lib/cycle-event.ts";
import {
	CYCLE_SETTLE_MS,
	cycleInterventionCondition,
	readCycleState,
} from "../extensions/lib/cycle-state.ts";
import { eventsOfRun, readHandling } from "../extensions/lib/events.ts";
import { decideFromReports } from "../extensions/lib/report-decision.ts";
import type { WorkerReport } from "../extensions/lib/report-model.ts";
import { fakeRuntime, runningJob, START } from "./report-reminder-helpers.ts";

function writeTranscript(dir: string, lines: unknown[]): string {
	const file = join(dir, "a.jsonl");
	writeFileSync(file, lines.map((line) => JSON.stringify(line)).join("\n"), "utf8");
	return file;
}

function closedTranscript(dir: string): string {
	return writeTranscript(dir, [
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
			message: { role: "assistant", content: [{ type: "text", text: "Still working." }] },
		},
	]);
}

function reportOf(state: WorkerReport["state"]): WorkerReport {
	return {
		runId: "wz-1",
		state,
		result: state === "completed" ? "done" : null,
		dependency: state === "waiting" ? "ci" : null,
		resumeCondition: state === "waiting" ? "ci finishes" : null,
		needs: null,
		detail: null,
	};
}

test("idle_after_working passes through after CYCLE_SETTLE_MS even when hasReport is true", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-idle-working-"));
	try {
		const ledger = readCallLedger(closedTranscript(dir));
		const decision = decideFromReports(ledger, [reportOf("working")]);
		assert.equal(decision.condition, "idle_after_working");

		const cycle = readCycleState(ledger, null, START);
		assert.equal(
			cycleInterventionCondition(cycle, true, START + CYCLE_SETTLE_MS - 1, decision.condition),
			null,
		);
		assert.equal(
			cycleInterventionCondition(cycle, true, START + CYCLE_SETTLE_MS, decision.condition),
			"idle_after_working",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("completed and waiting reports raise nothing after CYCLE_SETTLE_MS", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-idle-quiet-"));
	try {
		const ledger = readCallLedger(closedTranscript(dir));
		const cycle = readCycleState(ledger, null, START);

		for (const state of ["completed", "waiting"] as const) {
			const decision = decideFromReports(ledger, [reportOf(state)]);
			assert.equal(decision.condition, null);
			assert.equal(
				cycleInterventionCondition(cycle, true, START + CYCLE_SETTLE_MS, decision.condition),
				null,
			);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("settleCycleEvents raises idle_after_working and does not resolve it", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-idle-ev-"));
	const stateDir = join(dir, "state");
	const { rt } = fakeRuntime(stateDir);
	try {
		const sessionDir = join(dir, "session");
		const ledger = readCallLedger(closedTranscript(dir));
		const decision = decideFromReports(ledger, [reportOf("working")]);
		const cycle = readCycleState(ledger, null, START);
		const condition = cycleInterventionCondition(cycle, true, START + CYCLE_SETTLE_MS, decision.condition);
		const job = runningJob(sessionDir);

		settleCycleEvents(rt, job, cycle, condition, START + CYCLE_SETTLE_MS);

		const db = rt.openDb();
		const events = eventsOfRun(db, job.id);
		assert.equal(events.length, 1);
		assert.equal(events[0]?.condition, "idle_after_working");
		assert.equal(events[0]?.actionable, true);
		assert.equal(readHandling(db, events[0].id), null);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

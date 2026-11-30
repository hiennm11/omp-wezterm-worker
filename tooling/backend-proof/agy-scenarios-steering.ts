/**
 * The scenario of the steering of a worker of Antigravity CLI.
 *
 * The scenario sends the decision `continue` to the `Stop` hook and records
 * what the hook and the model do. The decision must keep the agent going,
 * and the reason of the decision must reach the model.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture } from "./agy-fixture.ts";
import { outcome, readEvents } from "./agy-scenarios.ts";
import type { AgyPrintContext } from "./agy-scenarios-print.ts";
import { runAgy } from "./agy-session.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The text that the reason of the decision carries. */
export const CONTINUE_SENTINEL = "PROOF-CONTINUE-REASON-SENTINEL";

/** The number of times that the hook asks the agent to continue. */
const CONTINUE_TIMES = 2;

/**
 * Write the hook that asks the agent to continue.
 *
 * The hook returns the decision `continue` with a reason that carries the
 * sentinel. The hook returns no decision after the last continuation, so
 * the turn ends.
 */
export function writeContinueHook(custom: string, scripts: string, eventLog: string): void {
	const script = join(scripts, "continue.cjs");
	writeFileSync(
		script,
		[
			"const fs = require('node:fs');",
			"const input = fs.readFileSync(0, 'utf8');",
			"const payload = input.trim() ? JSON.parse(input) : {};",
			`fs.appendFileSync(${JSON.stringify(eventLog)}, JSON.stringify({ event: 'Stop', payload }) + String.fromCharCode(10));`,
			`const limit = ${CONTINUE_TIMES};`,
			"const out = payload.executionNum < limit",
			"  ? { decision: 'continue', reason: 'PROOF-CONTINUE-REASON-SENTINEL' }",
			"  : {};",
			"process.stdout.write(JSON.stringify(out));",
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(custom, ".agents", "hooks.json"),
		`${JSON.stringify(
			{
				"proof-continue": {
					enabled: true,
					Stop: [{ type: "command", command: `node "${script}"` }],
				},
			},
			null,
			2,
		)}\n`,
		"utf8",
	);
}

/**
 * The scenario of the steering.
 *
 * The scenario asks the agent to continue through the `Stop` hook. The
 * scenario records the number of the executions and the answer of the model.
 */
export async function runSteering(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeContinueHook(fixture.custom, fixture.scripts, fixture.eventLog);
	const result = await runAgy(
		[
			"--add-dir",
			fixture.custom,
			"-p",
			"Answer with the word OK only. Then answer with every text that a system message gave you.",
		],
		fixture.work,
	);
	const events = readEvents(fixture.eventLog);
	const stops = events.filter((event) => event.event === "Stop");
	const executionNums = stops.map((event) => Number(event.payload.executionNum));
	const answers = result.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
	const quoted = answers.some((line) => line.includes(CONTINUE_SENTINEL));
	context.evidence.observe(context.scenario, "steering.events", {
		exitCode: result.code,
		executionNums,
		answers: answers.slice(0, 6),
		stderr: result.stderr.slice(0, 300),
	});
	const observations: ScenarioObservation[] = [
		{
			ok: stops.length > 1,
			detail:
				stops.length > 1
					? `the Stop hook ran ${stops.length} time(s) in one turn`
					: `the Stop hook ran ${stops.length} time(s) in one turn`,
		},
		{
			ok: executionNums.some((num) => num > 0),
			detail: executionNums.some((num) => num > 0)
				? `the field executionNum grew to ${Math.max(...executionNums)}, so the agent continued after the decision`
				: "the field executionNum stayed at 0, so the decision did not keep the agent going",
		},
		{
			ok: quoted,
			detail: quoted
				? "the reason of the decision reached the model, which quoted the sentinel"
				: "the reason of the decision did not reach the model",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

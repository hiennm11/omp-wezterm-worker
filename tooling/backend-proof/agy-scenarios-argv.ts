/**
 * The scenario of the argument vector of Antigravity CLI.
 *
 * The scenario checks that `herdr agent start` passes the arguments through
 * and that the start reaches the state `idle`.
 */

import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture } from "./agy-fixture.ts";
import { outcome } from "./agy-scenarios.ts";
import { type AgyPaneContext, startTui, writeTrustSettings } from "./agy-scenarios-pane.ts";
import { closePane, paneText, wait } from "./agy-session.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/**
 * The scenario of the argument vector.
 *
 * The scenario checks that `herdr agent start` passes the arguments through
 * and that the start reaches the state `idle`.
 */
export async function runArgv(context: AgyPaneContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	const settings = writeTrustSettings(fixture.work);
	const started = await startTui(fixture.work, settings, ["--effort", "low"]);
	if (!started.paneId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the proof could not open a pane of Herdr",
		};
	}
	try {
		await wait(8000);
		const text = await paneText(started.paneId, 40);
		context.evidence.observe(context.scenario, "argv.start", {
			paneId: started.paneId,
			start: started.start.slice(0, 900),
			state: started.state,
			text: text.slice(-900),
		});
		const observations: ScenarioObservation[] = [
			{
				ok: started.start.includes("--effort") && started.start.includes("low"),
				detail: "the answer of herdr agent start names the arguments of the session",
			},
			{
				ok: started.state === "idle",
				detail:
					started.state === "idle"
						? "the start of the agent reached the state idle"
						: `the start of the agent reached the state ${started.state}`,
			},
			{
				ok: text.includes("low"),
				detail: text.includes("low")
					? "the pane shows the effort that the flag --effort named"
					: "the pane shows no effort of the flag --effort",
			},
		];
		return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
	} finally {
		await closePane(started.paneId);
	}
}

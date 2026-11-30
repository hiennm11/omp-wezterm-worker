/**
 * The scenario of the startup block of Antigravity CLI.
 *
 * The scenario starts the TUI of Antigravity CLI in a new folder without the
 * settings of the trust. The pane holds the trust dialog and the
 * `SessionStart` hook never runs. The scenario then starts a second session
 * with the settings of the trust. The hook of that session runs. The
 * difference proves the block. The proof never answers the dialog.
 */

import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture, writeHooks } from "./agy-fixture.ts";
import { outcome, readEvents } from "./agy-scenarios.ts";
import {
	type AgyPaneContext,
	agentName,
	promptAgent,
	startTui,
	writeTrustSettings,
} from "./agy-scenarios-pane.ts";
import { closePane, herdr, openPane, paneScrollback, wait } from "./agy-session.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The text of the trust dialog of Antigravity CLI. */
const TRUST_MARKER = "Do you trust the contents of this project?";

/**
 * The scenario of the startup block.
 *
 * The scenario starts the TUI of Antigravity CLI in a new folder without the
 * settings of the trust. The pane holds the trust dialog and the
 * `SessionStart` hook never runs. The scenario then starts a second session
 * with the settings of the trust. The hook of that session runs. The
 * difference proves the block. The proof never answers the dialog.
 */
export async function runStartupBlock(context: AgyPaneContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	const paneId = await openPane(fixture.work);
	if (!paneId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the proof could not open a pane of Herdr",
		};
	}
	try {
		await wait(2500);
		const name = agentName(paneId);
		const started = await herdr([
			"agent",
			"start",
			name,
			"--kind",
			"agy",
			"--pane",
			paneId,
			"--timeout",
			"60000",
			"--",
			"--add-dir",
			fixture.custom,
		]);
		await wait(15000);
		const text = await paneScrollback(paneId);
		const blocked = text.includes(TRUST_MARKER);
		const blockedHooks = readEvents(fixture.eventLog).filter((event) => event.event === "SessionStart");
		context.evidence.observe(context.scenario, "startup-block.pane", {
			paneId,
			start: started.output.slice(0, 600),
			text: text.slice(-1500),
		});
		context.evidence.observe(context.scenario, "startup-block.hooks", {
			sessionStart: blockedHooks.length,
		});

		/* The second session trusts the folder for the session only. The
		   hook of that session must run. */
		const settings = writeTrustSettings(fixture.work);
		const trusted = await startTui(fixture.work, settings, [], fixture.custom);
		let trustedHooks = 0;
		if (trusted.paneId) {
			await wait(8000);
			/* The SessionStart hook runs at the first turn, so the trusted
			   session must receive a prompt. */
			await promptAgent(trusted.name, "Say OK.");
			await wait(15000);
			trustedHooks = readEvents(fixture.eventLog).filter((event) => event.event === "SessionStart").length;
			const trustedText = await paneScrollback(trusted.paneId);
			context.evidence.observe(context.scenario, "startup-block.trusted", {
				paneId: trusted.paneId,
				sessionStart: trustedHooks,
				text: trustedText.slice(-800),
			});
			await closePane(trusted.paneId);
		}

		const startError = started.output.includes("agent_not_ready");
		context.evidence.observe(context.scenario, "startup-block.start", {
			output: started.output.slice(0, 600),
		});
		const observations: ScenarioObservation[] = [
			{
				ok: blocked,
				detail: blocked
					? "the pane holds the trust dialog of the workspace"
					: "the pane holds no trust dialog",
			},
			{
				ok: startError,
				detail: startError
					? "the command herdr agent start refused the agent with the error agent_not_ready"
					: "the command herdr agent start did not refuse the agent",
			},
			{
				ok: blockedHooks.length === 0,
				detail:
					blockedHooks.length === 0
						? "the SessionStart hook never ran, so no session started"
						: `the SessionStart hook ran ${blockedHooks.length} time(s) although the dialog was open`,
			},
			{
				ok: trustedHooks > 0,
				detail:
					trustedHooks > 0
						? "the SessionStart hook ran in the session that trusts the folder"
						: "the SessionStart hook never ran, so the settings of the trust did not start the session",
			},
		];
		return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
	} finally {
		await closePane(paneId);
	}
}

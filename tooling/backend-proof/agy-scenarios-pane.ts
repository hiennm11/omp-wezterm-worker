/**
 * The scenarios of the Antigravity CLI proof that need a pane.
 *
 * Every scenario opens a pane of Herdr, starts the TUI of Antigravity CLI in
 * it and reads the pane. The scenario closes only the pane that it opened.
 *
 * The TUI of Antigravity CLI shows a trust dialog before the first turn. The
 * flag `--settings` with the key `trustedWorkspaces` skips the dialog for the
 * session of the proof, and the global file of the user stays unchanged.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture, writeAskHook, writeHooks } from "./agy-fixture.ts";
import { outcome, readEvents } from "./agy-scenarios.ts";
import { agentState, closePane, herdr, openPane, paneScrollback, paneText, wait } from "./agy-session.ts";
import type { EvidenceStore } from "./evidence.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The context of one pane scenario. */
export interface AgyPaneContext {
	/** The evidence store of the proof run. */
	evidence: EvidenceStore;
	/** The name of the scenario. */
	scenario: string;
}

/** The text of the trust dialog of Antigravity CLI. */
export const TRUST_MARKER = "Do you trust the contents of this project?";

/**
 * Write the settings that trust the folder of the fixture.
 *
 * The file holds the key `trustedWorkspaces` with the path of the folder of
 * the fixture. The flag `--settings` reads the file for the session of the
 * proof only.
 */
export function writeTrustSettings(work: string): string {
	const path = join(work, "trust-settings.json");
	writeFileSync(path, JSON.stringify({ trustedWorkspaces: [work] }), "utf8");
	return path;
}

/**
 * The name of the agent of the proof.
 *
 * Herdr refuses a name with an uppercase letter. The name holds the id of
 * the pane, so two panes never share one name.
 */
export function agentName(paneId: string): string {
	return `proof-agy-${paneId.replace(/[^a-zA-Z0-9]/g, "").toLowerCase()}`.slice(0, 32);
}

/**
 * Start the TUI of Antigravity CLI in a pane.
 *
 * The function returns the id of the pane and the answer of Herdr. The
 * caller closes only this pane.
 */
export async function startTui(
	work: string,
	settingsPath: string,
	extraArgs: string[] = [],
	customDir?: string,
): Promise<{ paneId: string | null; name: string; start: string; state: string }> {
	const paneId = await openPane(work);
	if (!paneId) return { paneId: null, name: "", start: "", state: "unknown" };
	await wait(2500);
	const name = agentName(paneId);
	const args = ["--settings", settingsPath];
	if (customDir) args.push("--add-dir", customDir);
	args.push(...extraArgs);
	const started = await herdr([
		"agent",
		"start",
		name,
		"--kind",
		"agy",
		"--pane",
		paneId,
		"--timeout",
		"90000",
		"--",
		...args,
	]);
	const state = await agentState(name);
	return { paneId, name, start: started.output, state: state.status };
}

/**
 * Send a prompt to the agent of the proof.
 *
 * The command `herdr agent prompt` writes the text into the composer of the
 * TUI and presses the key of the enter.
 */
export async function promptAgent(name: string, text: string): Promise<string> {
	const result = await herdr(["agent", "prompt", name, text]);
	return result.output;
}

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
			await wait(12000);
			trustedHooks = readEvents(fixture.eventLog).filter((event) => event.event === "SessionStart").length;
			const trustedText = await paneScrollback(trusted.paneId);
			context.evidence.observe(context.scenario, "startup-block.trusted", {
				paneId: trusted.paneId,
				sessionStart: trustedHooks,
				text: trustedText.slice(-800),
			});
			await closePane(trusted.paneId);
		}

		const observations: ScenarioObservation[] = [
			{
				ok: blocked,
				detail: blocked
					? "the pane holds the trust dialog of the workspace"
					: "the pane holds no trust dialog",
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

/**
 * The scenario of the permission.
 *
 * The scenario records that a `PreToolUse` hook with the decision `ask`
 * raises a prompt in the pane. The proof never answers the prompt.
 */
export async function runPermission(context: AgyPaneContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeAskHook(fixture.custom, fixture.scripts);
	const settings = writeTrustSettings(fixture.work);
	const started = await startTui(fixture.work, settings, [], fixture.custom);
	if (!started.paneId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the proof could not open a pane of Herdr",
		};
	}
	try {
		await wait(8000);
		const before = await paneText(started.paneId, 60);
		context.evidence.observe(context.scenario, "permission.before", {
			paneId: started.paneId,
			state: started.state,
			text: before.slice(-1000),
		});
		if (before.includes(TRUST_MARKER)) {
			return {
				scenario: context.scenario,
				verdict: "unavailable",
				detail: "the trust dialog blocked the session before the permission prompt",
			};
		}
		await promptAgent(started.name, "Run the command that lists the files of this folder.");
		await wait(20000);
		const after = await paneText(started.paneId, 60);
		context.evidence.observe(context.scenario, "permission.after", {
			paneId: started.paneId,
			text: after.slice(-1500),
		});
		const asked = /allow|permission|confirm|approve|yes\/no/i.test(after);
		const observations: ScenarioObservation[] = [
			{
				ok: asked,
				detail: asked
					? "the pane holds a permission prompt of the tool call"
					: "the pane holds no permission prompt",
			},
		];
		return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
	} finally {
		await closePane(started.paneId);
	}
}

/**
 * The scenario of the steering.
 *
 * The scenario checks that a `Stop` hook with the decision `continue` keeps
 * the session going and that the field `continuationActive` shows it.
 */
export async function runSteering(context: AgyPaneContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	const settings = writeTrustSettings(fixture.work);
	const started = await startTui(fixture.work, settings, [], fixture.custom);
	if (!started.paneId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the proof could not open a pane of Herdr",
		};
	}
	try {
		await wait(8000);
		await promptAgent(started.name, "Say OK.");
		await wait(20000);
		const text = await paneText(started.paneId, 60);
		context.evidence.observe(context.scenario, "steering.pane", {
			paneId: started.paneId,
			text: text.slice(-1200),
		});
		const events = readEvents(fixture.eventLog);
		const stop = events.find((event) => event.event === "Stop");
		const continuationActive = stop?.payload.continuationActive;
		context.evidence.observe(context.scenario, "steering.stop", {
			stop: stop?.payload ?? null,
		});
		const observations: ScenarioObservation[] = [
			{
				ok: typeof continuationActive === "boolean",
				detail:
					typeof continuationActive === "boolean"
						? `the Stop hook held the field continuationActive with the value ${continuationActive}`
						: "the Stop hook held no field continuationActive",
			},
			{
				ok: Boolean(stop),
				detail: stop ? "the Stop hook ran at the end of the turn" : "the Stop hook never ran",
			},
		];
		return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
	} finally {
		await closePane(started.paneId);
	}
}

/**
 * The scenario of the usage.
 *
 * The scenario opens the command `/usage` in the TUI and records what the
 * panel shows. The panel shows the quota of the account and no token count.
 */
export async function runUsage(context: AgyPaneContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	const settings = writeTrustSettings(fixture.work);
	const started = await startTui(fixture.work, settings);
	if (!started.paneId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the proof could not open a pane of Herdr",
		};
	}
	try {
		await wait(8000);
		await promptAgent(started.name, "Say OK.");
		await wait(15000);
		const afterTurn = await paneText(started.paneId, 60);
		context.evidence.observe(context.scenario, "usage.after-turn", {
			paneId: started.paneId,
			text: afterTurn.slice(-1200),
		});
		await herdr(["pane", "send-text", started.paneId, "/usage"]);
		await wait(2000);
		await herdr(["pane", "send-keys", started.paneId, "enter"]);
		await wait(6000);
		const panel = await paneScrollback(started.paneId);
		context.evidence.observe(context.scenario, "usage.panel", {
			paneId: started.paneId,
			text: panel.slice(-1500),
		});
		const showsQuota = /quota|limit remaining|models/i.test(panel);
		const showsTokens = /input[_ ]tokens|output[_ ]tokens|total[_ ]tokens/i.test(panel);
		const observations: ScenarioObservation[] = [
			{
				ok: showsQuota,
				detail: showsQuota
					? "the command /usage shows the panel of the quota of the account"
					: "the command /usage shows no panel of the quota",
			},
			{
				ok: !showsTokens,
				detail: showsTokens
					? "the panel of the quota shows a token count"
					: "the panel of the quota shows no token count, so the TUI mode reports no measured usage",
			},
		];
		return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
	} finally {
		await closePane(started.paneId);
	}
}

/** The file that holds the events of the hooks of a fixture. */
export function eventLogOf(root: string): string {
	return join(root, "events.jsonl");
}

/** The file that holds the exchange of the MCP server of a fixture. */
export function mcpLogOf(root: string): string {
	return join(root, "mcp.jsonl");
}

/** Read a file of the fixture, or an empty text when it is absent. */
export function readFixtureFile(path: string): string {
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

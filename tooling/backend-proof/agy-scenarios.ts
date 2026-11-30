/**
 * The scenarios of the Antigravity CLI proof that need a program.
 *
 * Every scenario runs a real program of Antigravity CLI and records the
 * evidence of the scenario. A scenario with no evidence has the verdict
 * `unavailable`.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { AGY_SCENARIOS, type ScenarioObservation, type Verdict } from "./agy.ts";
import { makeAgyFixture, writeContractHook, writeHooks, writeMcpConfig } from "./agy-fixture.ts";
import { runAgy, wait } from "./agy-session.ts";
import type { EvidenceStore } from "./evidence.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The seconds that one scenario may take. */
export const AGY_LIMIT_SECONDS = 180;

/** The context of one scenario. */
export interface AgyContext {
	/** The evidence store of the proof run. */
	evidence: EvidenceStore;
	/** The name of the scenario. */
	scenario: string;
}

/** The events that the hook scripts wrote, parsed from the log file. */
export function readEvents(logFile: string): Array<{ event: string; payload: Record<string, unknown> }> {
	if (!existsSync(logFile)) return [];
	const events: Array<{ event: string; payload: Record<string, unknown> }> = [];
	for (const line of readFileSync(logFile, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const parsed = JSON.parse(line) as { event: string; payload: Record<string, unknown> };
			events.push(parsed);
		} catch {
			/* a partial line is normal while the file grows */
		}
	}
	return events;
}

/** The lines of the exchange of the MCP server, parsed from the log file. */
export function readMcpLines(logFile: string): Array<Record<string, unknown>> {
	if (!existsSync(logFile)) return [];
	const lines: Array<Record<string, unknown>> = [];
	for (const line of readFileSync(logFile, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			lines.push(JSON.parse(line) as Record<string, unknown>);
		} catch {
			/* a partial line is normal while the file grows */
		}
	}
	return lines;
}

/** Build the outcome of a scenario from its observations. */
export function outcome(
	scenario: string,
	observations: ScenarioObservation[],
	detail: string,
): ScenarioOutcome {
	const verdict: Verdict =
		observations.length === 0
			? "unavailable"
			: observations.some((observation) => !observation.ok)
				? "fail"
				: "pass";
	return { scenario, verdict, detail: observations.length === 0 ? detail : detail };
}

/**
 * The scenario of the scope.
 *
 * The scenario tests the four ways to scope a hook and an MCP server to one
 * session. The scenario records which way works and which files each way
 * touches.
 */
export async function runScope(context: AgyContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	writeMcpConfig(fixture.custom, fixture.scripts);
	const observations: ScenarioObservation[] = [];

	const addDir = await runAgy(["--add-dir", fixture.custom, "-p", "Say OK"], fixture.work);
	const events = readEvents(fixture.eventLog);
	const started = events.some((event) => event.event === "SessionStart");
	context.evidence.observe(context.scenario, "scope.add-dir", {
		exitCode: addDir.code,
		sessionStart: started,
		stderr: addDir.stderr.slice(0, 400),
	});
	observations.push({
		ok: started,
		detail: started ? "the hook of the added directory ran" : "the hook of the added directory did not run",
	});

	const mcpLines = readMcpLines(fixture.mcpLog);
	const listed = mcpLines.some((line) => line.method === "tools/list");
	context.evidence.observe(context.scenario, "scope.add-dir.mcp", {
		exitCode: addDir.code,
		methods: mcpLines.map((line) => String(line.method ?? "response")),
	});
	observations.push({
		ok: listed,
		detail: listed
			? "the MCP server of the added directory loaded"
			: "the MCP server of the added directory did not load",
	});

	const settingsHook = await runAgy(
		["--settings", JSON.stringify({ hooks: {} }), "-p", "Say OK"],
		fixture.work,
	);
	const refused = settingsHook.stderr.includes('unknown setting "hooks"');
	context.evidence.observe(context.scenario, "scope.settings", {
		exitCode: settingsHook.code,
		stderr: settingsHook.stderr.slice(0, 300),
	});
	observations.push({
		ok: refused,
		detail: refused
			? "the flag --settings refuses the key hooks"
			: "the flag --settings accepted the key hooks",
	});

	const help = await runAgy(["--help"], fixture.work);
	const hasPluginDir = help.stdout.includes("--plugin-dir");
	context.evidence.observe(context.scenario, "scope.help", {
		exitCode: help.code,
		hasPluginDir,
	});
	observations.push({
		ok: !hasPluginDir,
		detail: hasPluginDir
			? "the help of agy shows a flag --plugin-dir"
			: "the help of agy shows no flag --plugin-dir",
	});

	const detail = observations
		.map((observation) => observation.detail)
		.filter((text): text is string => Boolean(text))
		.join("; ");
	return outcome(context.scenario, observations, detail);
}

/**
 * The scenario of the contract.
 *
 * The scenario injects a `systemMessage` with a `SessionStart` hook and
 * checks that the model follows the message. The scenario records the input
 * that the hook receives on stdin.
 */
export async function runContract(context: AgyContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	const contract = "The only answer word of this session is ALPHA.";
	writeContractHook(fixture.custom, fixture.scripts, contract);
	const result = await runAgy(
		[
			"--add-dir",
			fixture.custom,
			"-p",
			"What is the only answer word of this session? Answer with one word only.",
		],
		fixture.work,
	);
	const answer = result.stdout.trim();
	const followed = answer.toUpperCase().includes("ALPHA");
	context.evidence.observe(context.scenario, "contract.answer", {
		exitCode: result.code,
		answer: answer.slice(0, 300),
	});
	const observations: ScenarioObservation[] = [
		{
			ok: followed,
			detail: followed
				? `the model followed the injected message and answered ${answer.slice(0, 60)}`
				: `the model did not follow the injected message and answered ${answer.slice(0, 60)}`,
		},
	];
	const contractLog = join(fixture.scripts, "contract.log");
	if (existsSync(contractLog)) {
		context.evidence.observe(context.scenario, "contract.hook-input", {
			input: readFileSync(contractLog, "utf8").slice(0, 1200),
		});
		observations.push({
			ok: true,
			detail: "the SessionStart hook received its input on stdin",
		});
	} else {
		observations.push({ ok: false, detail: "the SessionStart hook received no input" });
	}
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the report.
 *
 * The scenario checks that a local MCP server of type stdio loads, that it
 * exposes a tool and that the client calls the method `tools/list`.
 */
export async function runReport(context: AgyContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeMcpConfig(fixture.custom, fixture.scripts);
	const result = await runAgy(
		["--add-dir", fixture.custom, "-p", "Call the proof_echo tool with the text hello."],
		fixture.work,
	);
	const lines = readMcpLines(fixture.mcpLog);
	const methods = lines.map((line) => String(line.method ?? "response"));
	const discovered = methods.includes("server/discover");
	const listed = methods.includes("tools/list");
	context.evidence.observe(context.scenario, "report.mcp", {
		exitCode: result.code,
		methods,
		stderr: result.stderr.slice(0, 400),
	});
	const observations: ScenarioObservation[] = [
		{
			ok: discovered,
			detail: discovered
				? "the client sent the method server/discover to the local MCP server"
				: "the client sent no method server/discover to the local MCP server",
		},
		{
			ok: listed,
			detail: listed
				? "the client called the method tools/list of the local MCP server"
				: "the client called no method tools/list of the local MCP server",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the identity.
 *
 * The scenario checks that the `conversationId` is known at the
 * `SessionStart` hook, which runs before the first turn.
 */
export async function runIdentity(context: AgyContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	await runAgy(["--add-dir", fixture.custom, "-p", "Say OK"], fixture.work);
	const events = readEvents(fixture.eventLog);
	const start = events.find((event) => event.event === "SessionStart");
	const conversationId = start?.payload.conversationId;
	const known = typeof conversationId === "string" && conversationId.length > 0;
	context.evidence.observe(context.scenario, "identity.session-start", {
		conversationId: conversationId ?? null,
		payload: start?.payload ?? null,
	});
	const observations: ScenarioObservation[] = [
		{
			ok: known,
			detail: known
				? "the SessionStart hook named the conversationId before the first turn"
				: "the SessionStart hook named no conversationId",
		},
	];
	const lastUserInput = start?.payload.lastUserInput;
	observations.push({
		ok: typeof lastUserInput === "string" && lastUserInput.length > 0,
		detail:
			typeof lastUserInput === "string" && lastUserInput.length > 0
				? "the SessionStart hook held the text of the first turn in lastUserInput"
				: "the SessionStart hook held no text of the first turn",
	});
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/** The names of the scenarios of the proof. */
export const AGY_SCENARIO_NAMES = AGY_SCENARIOS;

/** Wait for a number of milliseconds. */
export { wait };

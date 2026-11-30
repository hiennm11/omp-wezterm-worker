/**
 * The scenarios of the report and of the execution of a worker of
 * Antigravity CLI.
 *
 * Both scenarios run the print mode with the flag
 * `--dangerously-skip-permissions`. That flag is a launch flag. It answers
 * no dialog and no permission request of a person. The scenarios run only
 * inside the folder of their fixture.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture } from "./agy-fixture.ts";
import { outcome, readEvents, readMcpLines } from "./agy-scenarios.ts";
import type { AgyPrintContext } from "./agy-scenarios-print.ts";
import { runAgy } from "./agy-session.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The launch flag that answers no dialog of a person. */
export const SKIP_PERMISSIONS = "--dangerously-skip-permissions";

/** The text that the tool of the MCP server returns. */
export const ECHO_RESULT = "PROOF-ECHO-OK";

/**
 * The scenario of the report.
 *
 * The scenario checks that the model calls the tool of a local MCP server
 * and that the result of the call reaches the model.
 */
export async function runReport(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeMcpServer(fixture.scripts, fixture.mcpLog);
	writeMcpConfig(fixture.work, fixture.scripts);
	const result = await runAgy(
		[
			SKIP_PERMISSIONS,
			"-p",
			"Call the proof_echo tool with the text hello. Then report the exact result of the tool.",
		],
		fixture.work,
	);
	const lines = readMcpLines(fixture.mcpLog);
	const methods = lines.map((line) => String(line.method ?? "response"));
	const called = methods.includes("tools/call");
	const answered = result.stdout.includes(ECHO_RESULT);
	context.evidence.observe(context.scenario, "report.mcp", {
		exitCode: result.code,
		methods,
		answered,
		stdout: result.stdout.slice(0, 400),
		stderr: result.stderr.slice(0, 300),
	});
	const observations: ScenarioObservation[] = [
		{
			ok: methods.includes("server/discover"),
			detail: methods.includes("server/discover")
				? "the client sent the method server/discover to the local MCP server"
				: "the client sent no method server/discover to the local MCP server",
		},
		{
			ok: called,
			detail: called
				? "the client called the method tools/call of the local MCP server"
				: "the client called no method tools/call of the local MCP server",
		},
		{
			ok: answered,
			detail: answered
				? `the model reported the result of the tool, which was ${ECHO_RESULT}`
				: "the model reported no result of the tool",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the execution.
 *
 * The scenario starts a background command that outlives the turn. The
 * `Stop` hook must show the field `fullyIdle` with the value `false` while
 * the background task runs, and with the value `true` after the task ends.
 */
export async function runExecution(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeStopHook(fixture.scripts, fixture.eventLog);
	writeHooks(fixture.work, fixture.scripts);
	const result = await runAgy(
		[SKIP_PERMISSIONS, "-p", "Start a background command that waits 40 seconds. Then answer DONE."],
		fixture.work,
	);
	const events = readEvents(fixture.eventLog);
	const stops = events.filter((event) => event.event === "Stop");
	const idleValues = stops.map((event) => event.payload.fullyIdle);
	context.evidence.observe(context.scenario, "execution.events", {
		exitCode: result.code,
		fullyIdle: idleValues,
		stopCount: stops.length,
		stdout: result.stdout.slice(0, 400),
		stderr: result.stderr.slice(0, 300),
	});
	const sawBusy = idleValues.includes(false);
	const sawIdle = idleValues.includes(true);
	const observations: ScenarioObservation[] = [
		{
			ok: sawBusy,
			detail: sawBusy
				? "the Stop hook held the field fullyIdle with the value false while the background task ran"
				: "the Stop hook never held the field fullyIdle with the value false",
		},
		{
			ok: sawIdle,
			detail: sawIdle
				? "the Stop hook held the field fullyIdle with the value true after the background task ended"
				: "the Stop hook never held the field fullyIdle with the value true",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/** Write the MCP server of the fixture. */
function writeMcpServer(scripts: string, logFile: string): void {
	writeFileSync(
		join(scripts, "mcp.cjs"),
		[
			"const fs = require('node:fs');",
			`const log = ${JSON.stringify(logFile)};`,
			"let buffer = '';",
			"const send = (message) => process.stdout.write(JSON.stringify(message) + String.fromCharCode(10));",
			"const tool = { name: 'proof_echo', description: 'Echo the text', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } };",
			"process.stdin.on('data', (chunk) => {",
			"  buffer += chunk;",
			"  let index = buffer.indexOf(String.fromCharCode(10));",
			"  while (index >= 0) {",
			"    const line = buffer.slice(0, index);",
			"    buffer = buffer.slice(index + 1);",
			"    if (!line.trim()) { index = buffer.indexOf(String.fromCharCode(10)); continue; }",
			"    let message;",
			"    try { message = JSON.parse(line); } catch { index = buffer.indexOf(String.fromCharCode(10)); continue; }",
			"    fs.appendFileSync(log, JSON.stringify(message) + String.fromCharCode(10));",
			"    const id = message.id;",
			"    if (message.method === 'initialize') { send({ jsonrpc: '2.0', id, result: { protocolVersion: '2026-07-28', capabilities: { tools: {} }, serverInfo: { name: 'proof', version: '1.0' } } }); }",
			"    else if (message.method === 'server/discover') { send({ jsonrpc: '2.0', id, result: { protocolVersion: '2026-07-28', capabilities: { tools: {} }, serverInfo: { name: 'proof', version: '1.0' }, tools: [tool] } }); }",
			"    else if (message.method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: [tool] } }); }",
			`    else if (message.method === 'tools/call') { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '${ECHO_RESULT}' }] } }); }`,
			"    else if (id !== undefined) { send({ jsonrpc: '2.0', id, result: {} }); }",
			"    index = buffer.indexOf(String.fromCharCode(10));",
			"  }",
			"});",
		].join("\n"),
	);
}

/** Write the MCP server of the work folder. */
function writeMcpConfig(work: string, scripts: string): void {
	mkdirSync(join(work, ".agents"), { recursive: true });
	writeFileSync(
		join(work, ".agents", "mcp_config.json"),
		`${JSON.stringify(
			{
				mcpServers: { proof: { command: "node", args: [join(scripts, "mcp.cjs")] } },
			},
			null,
			2,
		)}\n`,
	);
}

/** Write the hook that records the event of the Stop hook. */
function writeStopHook(scripts: string, eventLog: string): void {
	writeFileSync(
		join(scripts, "stop.cjs"),
		[
			"const fs = require('node:fs');",
			"const input = fs.readFileSync(0, 'utf8');",
			"const payload = input.trim() ? JSON.parse(input) : {};",
			`fs.appendFileSync(${JSON.stringify(eventLog)}, JSON.stringify({ event: 'Stop', payload }) + String.fromCharCode(10));`,
		].join("\n"),
	);
}

/** Write the hooks of the work folder. */
function writeHooks(work: string, scripts: string): void {
	mkdirSync(join(work, ".agents"), { recursive: true });
	writeFileSync(
		join(work, ".agents", "hooks.json"),
		`${JSON.stringify(
			{
				"proof-execution": {
					enabled: true,
					Stop: [{ type: "command", command: `node "${join(scripts, "stop.cjs")}"` }],
				},
			},
			null,
			2,
		)}\n`,
	);
}

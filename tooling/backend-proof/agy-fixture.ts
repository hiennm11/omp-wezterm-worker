/**
 * The fixture of the Antigravity CLI proof.
 *
 * The fixture lives in a new folder under the temporary folder of the
 * machine. The fixture holds a Git repository, a folder of the customization
 * of the session and the hook scripts that record their input.
 */

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { runProgram } from "./shared.ts";

/** The fixture of one proof run. */
export interface AgyFixture {
	/** The root folder of the fixture. */
	root: string;
	/** The Git repository that the session works in. */
	work: string;
	/** The folder of the customization that the flag `--add-dir` loads. */
	custom: string;
	/** The folder of the scripts of the hooks. */
	scripts: string;
	/** The file that holds the events of the hooks. */
	eventLog: string;
	/** The file that holds the exchange of the MCP server. */
	mcpLog: string;
}

/** The script that records the event of a hook on stdin. */
function hookScript(event: string, logFile: string, output?: string): string {
	const outputCode = output ? `process.stdout.write(${JSON.stringify(output)});` : "";
	return [
		"const fs = require('node:fs');",
		"const input = fs.readFileSync(0, 'utf8');",
		"const payload = input.trim() ? JSON.parse(input) : {};",
		`fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ event: ${JSON.stringify(event)}, payload }) + String.fromCharCode(10));`,
		outputCode,
	].join("\n");
}

/** The script of the MCP server of the proof. */
function mcpScript(logFile: string): string {
	return [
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
		"    else if (message.method === 'tools/call') { send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'PROOF-ECHO-OK' }] } }); }",
		"    else if (id !== undefined) { send({ jsonrpc: '2.0', id, result: {} }); }",
		"    index = buffer.indexOf(String.fromCharCode(10));",
		"  }",
		"});",
	].join("\n");
}

/** The roots of the fixtures that this process built. */
const fixtureRoots: string[] = [];

/** The roots of the fixtures that this process built. */
export function createdFixtureRoots(): string[] {
	return [...fixtureRoots];
}

/**
 * Build the fixture of the proof.
 *
 * The fixture lives in a new folder under the temporary folder. The name of
 * the folder starts with the name of the proof. The function never touches
 * the checkout of the user.
 */
export async function makeAgyFixture(): Promise<AgyFixture> {
	const root = mkdtempSync(join(tmpdir(), "proof-agy-"));
	fixtureRoots.push(root);
	const work = join(root, "work");
	const custom = join(root, "custom");
	const scripts = join(root, "scripts");
	mkdirSync(work, { recursive: true });
	mkdirSync(join(custom, ".agents"), { recursive: true });
	mkdirSync(scripts, { recursive: true });

	const eventLog = join(root, "events.jsonl");
	const mcpLog = join(root, "mcp.jsonl");

	writeFileSync(join(work, "baseline.txt"), "BASELINE\n", "utf8");
	for (const event of ["SessionStart", "PreInvocation", "PostToolUse", "PreToolUse", "Stop"]) {
		writeFileSync(join(scripts, `${event}.cjs`), hookScript(event, eventLog), "utf8");
	}
	writeFileSync(join(scripts, "mcp.cjs"), mcpScript(mcpLog), "utf8");

	const git = async (args: string[]) => {
		const result = await runProgram("git", args, work);
		if (result.code !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
	};
	await git(["init", "-b", "main"]);
	await git(["config", "user.email", "proof@example.invalid"]);
	await git(["config", "user.name", "Proof"]);
	await git(["add", "-A"]);
	await git(["commit", "-m", "baseline"]);

	return { root, work, custom, scripts, eventLog, mcpLog };
}

/**
 * Write the hooks of the customization folder.
 *
 * The file holds a `SessionStart` hook, a `PreInvocation` hook, a
 * `PostToolUse` hook and a `Stop` hook.
 */
export function writeHooks(custom: string, scripts: string): void {
	const hook = (event: string) => ({
		type: "command",
		command: `node "${join(scripts, `${event}.cjs`)}"`,
	});
	writeFileSync(
		join(custom, ".agents", "hooks.json"),
		`${JSON.stringify(
			{
				"proof-scope": {
					enabled: true,
					SessionStart: [hook("SessionStart")],
					PreInvocation: [hook("PreInvocation")],
					PostToolUse: [{ matcher: "*", hooks: [hook("PostToolUse")] }],
					Stop: [hook("Stop")],
				},
			},
			null,
			2,
		)}\n`,
		"utf8",
	);
}

/**
 * Write the hook that asks the person for the permission of a tool call.
 *
 * The `PreToolUse` hook returns the decision `ask`. The decision raises a
 * prompt in the pane of the session. The proof never answers the prompt.
 */
export function writeAskHook(custom: string, scripts: string): void {
	const script = join(scripts, "ask.cjs");
	writeFileSync(
		script,
		[
			"const fs = require('node:fs');",
			"const input = fs.readFileSync(0, 'utf8');",
			`fs.appendFileSync(${JSON.stringify(join(scripts, "ask.log"))}, input + String.fromCharCode(10));`,
			'process.stdout.write(JSON.stringify({ decision: "ask", reason: "The proof asks the person for the permission." }));',
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(custom, ".agents", "hooks.json"),
		`${JSON.stringify(
			{
				"proof-ask": {
					enabled: true,
					PreToolUse: [{ matcher: "*", hooks: [{ type: "command", command: `node "${script}"` }] }],
				},
			},
			null,
			2,
		)}\n`,
		"utf8",
	);
}

/** Write the MCP server of the customization folder. */
export function writeMcpConfig(custom: string, scripts: string): void {
	writeFileSync(
		join(custom, ".agents", "mcp_config.json"),
		`${JSON.stringify(
			{
				mcpServers: {
					proof: { command: "node", args: [join(scripts, "mcp.cjs")] },
				},
			},
			null,
			2,
		)}\n`,
		"utf8",
	);
}

/**
 * Write a hook that injects a contract into the session.
 *
 * The `SessionStart` hook returns the JSON that holds the `systemMessage`.
 */
export function writeContractHook(custom: string, scripts: string, contract: string): void {
	const script = join(scripts, "contract.cjs");
	writeFileSync(
		script,
		[
			"const fs = require('node:fs');",
			"const input = fs.readFileSync(0, 'utf8');",
			`fs.appendFileSync(${JSON.stringify(join(scripts, "contract.log"))}, input + String.fromCharCode(10));`,
			`process.stdout.write(JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: ${JSON.stringify(contract)} } }] }));`,
		].join("\n"),
		"utf8",
	);
	writeFileSync(
		join(custom, ".agents", "hooks.json"),
		`${JSON.stringify(
			{
				"proof-contract": {
					enabled: true,
					SessionStart: [{ type: "command", command: `node "${script}"` }],
				},
			},
			null,
			2,
		)}\n`,
		"utf8",
	);
}

/**
 * The fake of the Antigravity CLI for the tests.
 *
 * The extension starts the program of the backend in a pane. A test cannot
 * start a real Antigravity CLI, so the fake stands for the program.
 *
 * The fake runs the real hook script of the session. The hook posts its
 * payload to the loopback bridge of the extension, so the proof of the
 * delivery of a task goes through the real code path.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The script of the fake program. */
const AGY_SCRIPT = "agy-fake.cjs";

/**
 * The source of the fake program.
 *
 * The program reads the flag `--add-dir` to find the session directory. It
 * runs the hook of the start of the session with the text of the task in the
 * field `lastUserInput`. The text comes from the flag `--prompt-interactive`
 * or from the standard input of the process.
 */
const AGY_SOURCE = `
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const args = process.argv.slice(2);

/** The value of a flag of the argv. */
function flagOf(name) {
	const at = args.indexOf(name);
	if (at < 0) return null;
	return args[at + 1] ?? null;
}

const addDir = flagOf("--add-dir");
const inline = flagOf("--prompt-interactive");

/** The command of the hook of the start of a session. */
function sessionStartCommand() {
	if (!addDir) return null;
	const file = path.join(addDir, ".agents", "hooks.json");
	let parsed;
	try {
		parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
	for (const group of Object.values(parsed)) {
		const list = group && group.SessionStart;
		if (!Array.isArray(list) || list.length === 0) continue;
		const first = list[0];
		if (first && typeof first.command === "string") return first.command;
	}
	return null;
}

/** Run the hook of the start of the session with the text of the task. */
function runHook(text) {
	const command = sessionStartCommand();
	if (!command) return;
	const payload = {
		hookEventName: "SessionStart",
		conversationId: "fake-conversation",
		cwd: process.cwd(),
		modelName: "fake-model",
		workspacePaths: addDir ? [addDir] : [],
		transcriptPath: "",
		artifactDirectoryPath: "",
		lastUserInput: text,
	};
	/* The command of the hook names the program and the path of the
	   script. The fake runs the program with the script as its argument, so
	   the quoting of the command processor of Windows changes nothing. */
	const parts = command.split(" ").filter(Boolean);
	const args = parts.map((part) => (part.startsWith('"') ? part.slice(1, -1) : part));
	const bin = args[0] ?? "node";
	const script = args[1] ?? "";
	const child = spawnSync(bin, [script], { input: JSON.stringify(payload), encoding: "utf8" });
	if (child.status !== 0) {
		process.stderr.write("the hook of the fake agy failed: " + String(child.stderr || "") + "\\n");
		process.exit(1);
	}
}

/* A prompt in the argv starts the turn at once. A prompt on the standard
   input arrives after the start, the way the agent prompt of Herdr sends
   it. */
if (inline !== null) {
	runHook(inline);
	process.exit(0);
}

let buffer = "";
process.stdin.on("data", (chunk) => {
	buffer += chunk;
	const at = buffer.indexOf("\\n");
	if (at < 0) return;
	const text = buffer.slice(0, at).trim();
	runHook(text);
	process.exit(0);
});
`;

/** The options of the fake. */
export interface AgyFakeOptions {
	/** The folder that holds the script of the fake. */
	dir: string;
}

/** The fake of the Antigravity CLI program. */
export interface AgyFake {
	/** The path of the script of the fake. */
	script: string;
	/** The command that runs the fake, with its arguments. */
	command: (args: string[]) => { bin: string; args: string[] };
}

/**
 * Build the fake of the Antigravity CLI program.
 *
 * The function writes the script of the fake into the folder that the
 * caller names. The fake never writes outside that folder.
 */
export function agyFake(options: AgyFakeOptions): AgyFake {
	mkdirSync(options.dir, { recursive: true });
	const script = join(options.dir, AGY_SCRIPT);
	writeFileSync(script, AGY_SOURCE, "utf8");
	return {
		script,
		command: (args: string[]) => ({ bin: process.execPath, args: [script, ...args] }),
	};
}

/** A running fake of the Antigravity CLI program. */
export interface AgyFakeProcess {
	/** The process of the fake. */
	child: ChildProcess;
	/** The promise of the exit of the fake. */
	done: Promise<number>;
	/** Send the text of the task to the fake. */
	send: (text: string) => void;
}

/**
 * Start the fake of the program.
 *
 * The function starts the fake with the argv that the pane runtime passed.
 * The fake waits for the text of the task on its standard input.
 */
export function startAgyFake(fake: AgyFake, args: string[], env: NodeJS.ProcessEnv): AgyFakeProcess {
	const { bin, args: programArgs } = fake.command(args);
	const child = spawn(bin, programArgs, {
		env: { ...process.env, ...env },
		windowsHide: true,
		stdio: ["pipe", "pipe", "pipe"],
	});
	const { promise, resolve } = Promise.withResolvers<number>();
	child.on("close", (code) => resolve(code ?? -1));
	return {
		child,
		done: promise,
		send: (text: string) => {
			child.stdin.write(`${text}\n`);
		},
	};
}

/**
 * The environment that a fake of a pane runtime passes to the program.
 *
 * The function reads the flags `--env` of Herdr. The real Herdr sets the
 * variables of a pane with the same flags.
 */
export function envOfHerdrArgs(args: readonly string[]): Record<string, string> {
	const env: Record<string, string> = {};
	for (let index = 0; index < args.length; index += 1) {
		if (args[index] !== "--env") continue;
		const entry = args[index + 1] ?? "";
		const at = entry.indexOf("=");
		if (at < 0) continue;
		env[entry.slice(0, at)] = entry.slice(at + 1);
	}
	return env;
}

/**
 * The argv that a fake of a pane runtime starts.
 *
 * The function returns the elements after the `--` of the call.
 */
export function programArgvOf(args: readonly string[]): string[] {
	const dash = args.indexOf("--");
	return dash < 0 ? [] : args.slice(dash + 1);
}

/**
 * The file that holds the hooks of the session of the fake.
 */
export function fakeHooksFile(sessionDir: string): string {
	return join(sessionDir, ".agents", "hooks.json");
}

/**
 * The file that holds the MCP servers of the session of the fake.
 */
export function fakeMcpFile(sessionDir: string): string {
	return join(sessionDir, ".agents", "mcp_config.json");
}

/**
 * Read the file of the session of the fake, or null when it is absent.
 */
export function readSessionFile(file: string): string | null {
	try {
		return readFileSync(file, "utf8");
	} catch {
		return null;
	}
}

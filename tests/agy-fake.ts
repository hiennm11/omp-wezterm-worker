/**
 * The fake of the Antigravity CLI for the tests.
 *
 * The extension starts the program of the backend in a pane. A test cannot
 * start a real Antigravity CLI, so the fake stands for the program.
 *
 * The fake runs the real hook script of the session and it starts the real
 * MCP server of the session. The hook posts its payload to the loopback
 * bridge of the extension, so the proof of the delivery of a task goes
 * through the real code path. The MCP server writes the report of the worker
 * into the report file of the run, so the report goes through the real code
 * path too.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { AGY_MCP_SOURCE, AGY_PROGRAM_SOURCE } from "./agy-fake-source.ts";

/** The script of the fake program. */
const AGY_SCRIPT = "agy-fake.cjs";

/** The script of the MCP client of the fake program. */
const AGY_MCP_SCRIPT = "agy-mcp.cjs";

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
	writeFileSync(script, AGY_PROGRAM_SOURCE, "utf8");
	writeFileSync(join(options.dir, AGY_MCP_SCRIPT), AGY_MCP_SOURCE, "utf8");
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
	/** Send the text of an accepted input to the fake. */
	send: (text: string) => void;
	/** Run a hook of the session with a payload. */
	hook: (event: string, payload: Record<string, unknown>) => Promise<unknown>;
	/** Call a tool of the MCP server of the session. */
	tool: (name: string, args: Record<string, unknown>) => Promise<unknown>;
	/** Stop the fake. The test calls it before it removes the folder. */
	stop: () => void;
}

/**
 * The fakes that a test run started.
 *
 * A fake of the program stays alive until the test stops it. The list holds
 * every fake, so a test can stop them all in its cleanup.
 */
const running = new Set<AgyFakeProcess>();

/** Stop every fake of the program that a test run started. */
export function stopAgyFakes(): void {
	for (const fake of running) fake.stop();
	running.clear();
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
	const replies = new Map<number, (value: unknown) => void>();
	let buffer = "";
	let nextId = 1;
	child.stdout.on("data", (chunk) => {
		buffer += chunk.toString("utf8");
		let at = buffer.indexOf("\n");
		while (at >= 0) {
			const line = buffer.slice(0, at);
			buffer = buffer.slice(at + 1);
			handleReply(line);
			at = buffer.indexOf("\n");
		}
	});
	/** Give the reply of the fake to the caller that waits for it. */
	function handleReply(line: string): void {
		if (!line.trim()) return;
		let message: { id?: number; ok?: boolean; answer?: unknown };
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (message.id === undefined) return;
		const waiter = replies.get(message.id);
		if (!waiter) return;
		replies.delete(message.id);
		waiter(message);
	}
	/** Send one control command to the fake and wait for its reply. */
	function control(command: Record<string, unknown>): Promise<unknown> {
		const id = nextId;
		nextId += 1;
		const waiter = Promise.withResolvers<unknown>();
		replies.set(id, waiter.resolve);
		child.stdin.write(`!${JSON.stringify({ ...command, id })}\n`);
		return waiter.promise;
	}
	const process_: AgyFakeProcess = {
		child,
		done: promise,
		send: (text: string) => {
			child.stdin.write(`${text}\n`);
		},
		hook: (event: string, payload: Record<string, unknown>) => control({ command: "hook", event, payload }),
		tool: (name: string, args: Record<string, unknown>) => control({ command: "tool", tool: name, args }),
		stop: () => {
			child.kill();
		},
	};
	running.add(process_);
	child.on("close", () => running.delete(process_));
	return process_;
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

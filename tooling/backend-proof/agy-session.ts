/**
 * The panes and the programs of the Antigravity CLI proof.
 *
 * The helper opens a pane of Herdr, starts the TUI of Antigravity CLI in it
 * and reads the text of the pane. The helper closes only a pane that a
 * command of the proof returned.
 */

import { spawn } from "node:child_process";

import { runProgram } from "./shared.ts";

/** The directory of the binary of Antigravity CLI. */
export const AGY_BIN_DIR = "C:\\Users\\Admin\\AppData\\Local\\agy\\bin";

/** The directory of the binary of Herdr. */
export const HERDR_BIN_DIR =
	"C:\\Users\\Admin\\.herdr\\packages\\standalone\\releases\\0.9.5-x86_64-pc-windows-msvc";

/** The directory of the binary of Node. */
export const NODE_BIN_DIR = "C:\\Program Files\\nodejs";

/** The directory of the command processor of Windows. */
export const SYSTEM32_DIR = "C:\\Windows\\System32";

/**
 * The PATH of a pane that can run Antigravity CLI, Herdr and Node.
 *
 * The PATH of the process holds the path of the pane of the worker. The
 * function puts the directory of the binary of Antigravity CLI first, so the
 * program of the proof finds it. The directory of the command processor must
 * stay in the PATH, because Antigravity CLI runs the hooks of a session
 * through the command processor.
 */
export function panePath(): string {
	const current = process.env.PATH ?? "";
	const parts = current.split(";").filter(Boolean);
	const wanted = [AGY_BIN_DIR, HERDR_BIN_DIR, NODE_BIN_DIR, SYSTEM32_DIR];
	const kept = parts.filter((part) => !wanted.some((dir) => part.toLowerCase() === dir.toLowerCase()));
	return [...wanted, ...kept].join(";");
}

/** The result of one call of Herdr. */
export interface HerdrResult {
	/** The exit code of the command. */
	code: number;
	/** The text of the answer of Herdr. */
	output: string;
	/** The parsed answer of Herdr, or null when the answer holds no JSON. */
	json: Record<string, unknown> | null;
}

/** Run a command of Herdr and parse its answer. */
export async function herdr(args: string[]): Promise<HerdrResult> {
	const result = await runProgram("herdr", args);
	const output = `${result.stdout}\n${result.stderr}`.trim();
	let json: Record<string, unknown> | null = null;
	try {
		json = JSON.parse(result.stdout.trim()) as Record<string, unknown>;
	} catch {
		json = null;
	}
	return { code: result.code, output, json };
}

/** The id of the pane that a command of Herdr returned. */
export function paneIdOf(result: HerdrResult): string | null {
	const result2 = result.json?.result as { pane?: { pane_id?: string } } | undefined;
	return result2?.pane?.pane_id ?? null;
}

/**
 * Open a pane of Herdr for the proof.
 *
 * The pane holds the PATH that finds the binary of Antigravity CLI. The
 * function returns the id of the pane, and the caller closes only this pane.
 */
export async function openPane(cwd: string, extraEnv: Record<string, string> = {}): Promise<string | null> {
	const env = [`PATH=${panePath()}`];
	for (const [key, value] of Object.entries(extraEnv)) {
		env.push(`${key}=${value}`);
	}
	const result = await herdr([
		"pane",
		"split",
		"--direction",
		"down",
		"--cwd",
		cwd,
		"--env",
		env[0],
		...env.slice(1).flatMap((entry) => ["--env", entry]),
	]);
	return paneIdOf(result);
}

/** Close a pane of the proof. */
export async function closePane(paneId: string): Promise<void> {
	await herdr(["pane", "close", paneId]);
}

/** The visible text of a pane. */
export async function paneText(paneId: string, lines = 60): Promise<string> {
	const result = await runProgram("herdr", ["pane", "read", paneId, "--lines", String(lines)]);
	return result.stdout;
}

/**
 * The whole text of the scrollback of a pane.
 *
 * The function reads many lines, so a panel that scrolled out of the visible
 * window stays in the text.
 */
export async function paneScrollback(paneId: string, lines = 400): Promise<string> {
	const result = await runProgram("herdr", ["pane", "read", paneId, "--lines", String(lines)]);
	return result.stdout;
}

/** Start a program in a pane and wait for it to end. */
export async function runInPane(paneId: string, command: string): Promise<number> {
	const result = await runProgram("herdr", ["pane", "run", paneId, command]);
	return result.code;
}

/** The state of the agent of a pane. */
export interface AgentState {
	/** The state of the agent, for example `idle` or `blocked`. */
	status: string;
	/** The text of the answer, when the command failed. */
	error: string;
}

/** Read the state of the agent of a name. */
export async function agentState(name: string): Promise<AgentState> {
	const result = await herdr(["agent", "get", name]);
	const body = result.json?.result as { agent?: { agent_status?: string } } | undefined;
	const error = result.json?.error as { message?: string } | undefined;
	return { status: body?.agent?.agent_status ?? "unknown", error: error?.message ?? "" };
}

/**
 * Run a program and collect its output.
 *
 * The function runs the program with the PATH that finds Antigravity CLI.
 */
export function runAgy(
	args: string[],
	cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
	return new Promise((resolvePromise) => {
		const child = spawn("agy", args, {
			cwd,
			env: { ...process.env, PATH: panePath() },
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		child.stdout.setEncoding("utf8");
		child.stderr.setEncoding("utf8");
		child.stdout.on("data", (data: string) => (stdout += data));
		child.stderr.on("data", (data: string) => (stderr += data));
		child.on("error", (error: Error) => resolvePromise({ code: -1, stdout, stderr: stderr + String(error) }));
		child.on("close", (code: number | null) => resolvePromise({ code: code ?? -1, stdout, stderr }));
	});
}

/** Wait for a number of milliseconds. */
export function wait(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

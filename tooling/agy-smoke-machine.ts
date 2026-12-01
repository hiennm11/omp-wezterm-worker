/**
 * The machine helpers of the smoke test of the Antigravity CLI backend.
 *
 * The helpers read the machine. They close only what the smoke test
 * created. They never change a setting of the user, and they never touch a
 * pane or a process that the smoke test did not create.
 *
 * Every call of a program has a timeout, because a call of the CLI of a pane
 * can hang on this machine.
 */

import { execFile } from "node:child_process";
import { existsSync } from "node:fs";

/** The timeout of one call of a program, in milliseconds. */
export const PROGRAM_TIMEOUT_MS = 30_000;

/** The result of one program run. */
export interface ProgramResult {
	/** The exit code of the program. */
	code: number;
	/** The text that the program wrote to the standard output. */
	stdout: string;
	/** The text that the program wrote to the standard error. */
	stderr: string;
}

/**
 * Run one program and collect its output.
 *
 * The run ends after the timeout. A program that hangs must not hold the
 * smoke test for ever.
 */
export function runProgram(
	bin: string,
	args: string[],
	timeoutMs = PROGRAM_TIMEOUT_MS,
): Promise<ProgramResult> {
	const { promise, resolve } = Promise.withResolvers<ProgramResult>();
	execFile(
		bin,
		args,
		{ encoding: "utf8", windowsHide: true, timeout: timeoutMs },
		(error, stdout, stderr) => {
			resolve({
				code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
				stdout: stdout ?? "",
				stderr: stderr ?? "",
			});
		},
	);
	return promise;
}

/** One row of the process table. */
export interface ProcessRow {
	/** The id of the process. */
	processId: number;
	/** The name of the program of the process. */
	name: string;
	/** The command line of the process. */
	commandLine: string;
	/** The id of the process that started it. */
	parentProcessId: number | null;
}

/**
 * The rows of the process table that carry the name of a program.
 *
 * The command gives one object for one process and an array for many. A
 * command that fails gives an empty list.
 */
export async function processRowsOf(name: string): Promise<ProcessRow[]> {
	const result = await runProgram("powershell", [
		"-NoProfile",
		"-Command",
		`Get-CimInstance Win32_Process -Filter "Name = '${name}'" | ` +
			"Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress",
	]);
	if (result.code !== 0) return [];
	let parsed: unknown;
	try {
		parsed = JSON.parse(result.stdout);
	} catch {
		return [];
	}
	const rows = Array.isArray(parsed) ? parsed : [parsed];
	const found: ProcessRow[] = [];
	for (const row of rows) {
		if (!row || typeof row !== "object") continue;
		const value = row as {
			ProcessId?: unknown;
			ParentProcessId?: unknown;
			Name?: unknown;
			CommandLine?: unknown;
		};
		if (typeof value.ProcessId !== "number") continue;
		if (typeof value.Name !== "string") continue;
		if (typeof value.CommandLine !== "string") continue;
		found.push({
			processId: value.ProcessId,
			name: value.Name,
			commandLine: value.CommandLine,
			parentProcessId: typeof value.ParentProcessId === "number" ? value.ParentProcessId : null,
		});
	}
	return found;
}

/** The rows of the process table of the Antigravity CLI program. */
export function agyProcessRows(): Promise<ProcessRow[]> {
	return processRowsOf("agy.exe");
}

/**
 * The pane ids of a Herdr session now.
 *
 * The function gives null when the list cannot be read. An unreadable list
 * means unknown, and unknown is never a closed pane.
 */
export async function herdrPaneIds(): Promise<string[] | null> {
	const result = await runProgram("herdr", ["pane", "list"]);
	if (result.code !== 0) return null;
	try {
		const reply = JSON.parse(result.stdout) as {
			result?: { panes?: Array<{ pane_id?: unknown }> };
		};
		const panes = reply.result?.panes ?? [];
		return panes.map((pane) => pane.pane_id).filter((id): id is string => typeof id === "string");
	} catch {
		return null;
	}
}

/**
 * The state of a pane of a Herdr session.
 *
 * A pane that the list names is present. A pane that the list does not
 * name is gone. A list that cannot be read gives unknown.
 */
export async function herdrPaneState(paneId: string): Promise<"present" | "gone" | "unknown"> {
	const panes = await herdrPaneIds();
	if (panes === null) return "unknown";
	return panes.includes(paneId) ? "present" : "gone";
}

/** The visible text of a pane of a Herdr session. */
export async function herdrPaneText(paneId: string): Promise<string> {
	const result = await runProgram("herdr", ["pane", "read", paneId, "--lines", "60"]);
	return result.code === 0 ? result.stdout : "";
}

/**
 * Send text into a pane of a Herdr session and submit it.
 *
 * The function sends the text with the command `herdr agent prompt`, so the
 * text arrives as one instruction of the program.
 */
export async function herdrSendText(paneId: string, text: string): Promise<boolean> {
	const result = await runProgram("herdr", ["agent", "prompt", paneId, text]);
	return result.code === 0;
}

/** Close one pane of a Herdr session. A pane that is already gone is not an error. */
export async function herdrClosePane(paneId: string): Promise<boolean> {
	const result = await runProgram("herdr", ["pane", "close", paneId]);
	return result.code === 0;
}

/**
 * The pane ids of a WezTerm session now.
 *
 * The function gives null when the list cannot be read.
 */
export async function weztermPaneIds(): Promise<string[] | null> {
	const result = await runProgram("wezterm", ["cli", "list", "--format", "json"]);
	if (result.code !== 0) return null;
	try {
		const panes = JSON.parse(result.stdout) as Array<{ pane_id?: unknown }>;
		return panes
			.map((pane) => pane.pane_id)
			.filter((id): id is string => typeof id === "number")
			.map((id) => String(id));
	} catch {
		return null;
	}
}

/**
 * The state of a pane of a WezTerm session.
 *
 * A pane that the list names is present. A pane that the list does not
 * name is gone. A list that cannot be read gives unknown.
 */
export async function weztermPaneState(paneId: string): Promise<"present" | "gone" | "unknown"> {
	const panes = await weztermPaneIds();
	if (panes === null) return "unknown";
	return panes.includes(paneId) ? "present" : "gone";
}

/** The visible text of a pane of a WezTerm session. */
export async function weztermPaneText(paneId: string): Promise<string> {
	const result = await runProgram("wezterm", ["cli", "get-text", "--pane-id", paneId]);
	return result.code === 0 ? result.stdout : "";
}

/**
 * Send text into a pane of a WezTerm session and submit it.
 *
 * The flag `--no-paste` sends the bytes as key events. A pasted block never
 * submits in the interface of the Antigravity CLI.
 */
export async function weztermSendText(paneId: string, text: string): Promise<boolean> {
	const result = await runProgram("wezterm", [
		"cli",
		"send-text",
		"--no-paste",
		"--pane-id",
		paneId,
		`${text}\r`,
	]);
	return result.code === 0;
}

/** Close one pane of a WezTerm session. A pane that is already gone is not an error. */
export async function weztermClosePane(paneId: string): Promise<boolean> {
	const result = await runProgram("wezterm", ["cli", "kill-pane", "--pane-id", paneId]);
	return result.code === 0;
}

/**
 * True when the program of WezTerm exists on this machine.
 *
 * The function reads the disk and never starts the program.
 */
export function weztermExists(path: string): boolean {
	return existsSync(path);
}

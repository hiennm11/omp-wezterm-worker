/**
 * The Antigravity CLI session of a worker.
 *
 * A worker of this backend runs a real interactive Antigravity CLI session
 * in a pane. The session loads the hooks and the MCP server of the session
 * directory of the worker. The program runs the hooks of the session through
 * the command processor of Windows, so the pane must find `cmd`.
 *
 * The launch never writes under `~/.gemini/`. It never answers the trust
 * dialog of the program. The scope of the session comes from the flag
 * `--add-dir`, and the settings of the session come from the flag
 * `--settings`.
 *
 * The evidence of the rules of this module sits in ADR 0038 and in the
 * amendment of ADR 0038.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { WorkerRuntime } from "./runtime.ts";

/** The name of the folder that holds the customization of a session. */
export const AGY_CUSTOM_DIR = ".agents";

/** The name of the file that holds the hooks of a session. */
export const AGY_HOOKS_FILE = "hooks.json";

/** The name of the file that holds the MCP servers of a session. */
export const AGY_MCP_FILE = "mcp_config.json";

/** The name of the file that holds the settings of a session. */
export const AGY_SETTINGS_FILE = "settings.json";

/** The name of the MCP server of a worker. */
export const AGY_MCP_SERVER = "weztermworker";

/** The directory of the command processor of Windows. */
export const SYSTEM32_DIR = "C:\\Windows\\System32";

/** The values that the flag `--effort` of the program accepts. */
export const AGY_EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;

/** One effort that the program accepts. */
export type AgyEffort = (typeof AGY_EFFORTS)[number];

/** The result of the read of a thinking parameter of this backend. */
export type AgyEffortRead =
	| { effort: AgyEffort; refusal: null }
	| { effort: null; refusal: null }
	| { effort: null; refusal: string };

/**
 * The effort of a spawn parameter, or the reason that the value is refused.
 *
 * The flag `--effort` of the program takes only the five values of
 * `AGY_EFFORTS`. The values `off`, `minimal` and `auto` of the parameter
 * `thinking` name no effort of the program.
 */
export function readAgyEffort(value: unknown): AgyEffortRead {
	if (value === null || value === undefined) return { effort: null, refusal: null };
	if (typeof value !== "string") {
		return { effort: null, refusal: "The thinking parameter must be a string." };
	}
	if ((AGY_EFFORTS as readonly string[]).includes(value)) {
		return { effort: value as AgyEffort, refusal: null };
	}
	return {
		effort: null,
		refusal:
			`The thinking parameter '${value}' names no effort of the Antigravity CLI. ` +
			`Use one of: ${AGY_EFFORTS.join(", ")}.`,
	};
}

/**
 * The reason that a spawn of this backend must not start, or null when it
 * may start.
 *
 * The flags `--model` and `--effort` of the program conflict. The name of a
 * model holds its effort, so a spawn that gives both must fail before the
 * launch. The refusal names both parameters.
 */
export function agyParameterRefusal(model: string | null, effort: string | null): string | null {
	if (model && effort) {
		return (
			"The model parameter and the thinking parameter apply to an Antigravity CLI worker as the flags " +
			"--model and --effort. The program refuses the two flags together, so the extension refuses the spawn."
		);
	}
	return null;
}

/**
 * The directory that holds the customization of a session.
 *
 * The folder holds the file `hooks.json` and the file `mcp_config.json`.
 * The flag `--add-dir` of the program loads both files.
 */
export function agyCustomDir(sessionDir: string): string {
	return join(sessionDir, AGY_CUSTOM_DIR);
}

/**
 * The folder of the customization of a session, with its two files.
 *
 * The function creates the folder. It writes no file outside the session
 * directory of the worker, so the home folder of the user stays unchanged.
 */
export function prepareAgySession(sessionDir: string): {
	customDir: string;
	hooksFile: string;
	mcpFile: string;
} {
	const customDir = agyCustomDir(sessionDir);
	mkdirSync(customDir, { recursive: true });
	return {
		customDir,
		hooksFile: join(customDir, AGY_HOOKS_FILE),
		mcpFile: join(customDir, AGY_MCP_FILE),
	};
}

/**
 * The file of the settings of a session.
 *
 * The file holds the key `permissions` with the rule that lets the report
 * tools of the session run without a prompt of the person. The flag
 * `--settings` of the program reads the file for the session only.
 */
export function agySettingsFile(sessionDir: string): string {
	return join(sessionDir, AGY_SETTINGS_FILE);
}

/**
 * The settings of a session.
 *
 * The rule of the key `permissions` covers the report tools of the session
 * only. It names no other tool, so the permission of the person stays for
 * every other call.
 */
export function agySettings(): { permissions: { allow: string[] } } {
	return { permissions: { allow: [`mcp(${AGY_MCP_SERVER}/*)`] } };
}

/**
 * Write the settings of a session into the session directory.
 *
 * The function writes one file. It never writes under the home folder of
 * the user.
 */
export function writeAgySettings(sessionDir: string): string {
	const file = agySettingsFile(sessionDir);
	writeFileSync(file, `${JSON.stringify(agySettings(), null, 2)}\n`, "utf8");
	return file;
}

/**
 * The path of a file of the session, with the slashes of the program.
 *
 * The program parses the paths of its files as JSON, and a Windows path
 * with backslashes holds an escape sequence that the parser refuses.
 */
export function agyPath(file: string): string {
	return file.replace(/\\/g, "/");
}

/**
 * The argv of one session. Every value is its own argv element.
 *
 * The flag `--add-dir` loads the hooks and the MCP server of the session.
 * The flag `--settings` holds the rules of the session.
 *
 * The argv holds the prompt only when the caller gives one. The prompt
 * travels in the flag `--prompt-interactive`, and the program starts the
 * TUI with that text in the composer. The flag carries one line, so the
 * text must have no line break.
 */
export function agyArgv(options: {
	sessionDir: string;
	settingsFile: string | null;
	model: string | null;
	effort: AgyEffort | null;
	prompt?: string | null;
}): string[] {
	const args = ["--add-dir", options.sessionDir];
	if (options.settingsFile) args.push("--settings", options.settingsFile);
	if (options.model) args.push("--model", options.model);
	if (options.effort) args.push("--effort", options.effort);
	if (options.prompt) args.push("--prompt-interactive", options.prompt);
	return args;
}

/** The one-line prompt that tells a worker to read its task file. */
export function agyTaskPrompt(taskFile: string): string {
	return `Read the file ${taskFile} and carry out the task in it.`;
}

/**
 * The reason that the Antigravity CLI binary cannot run, or null when it can.
 */
export async function checkAgy(rt: WorkerRuntime, bin: string): Promise<string | null> {
	const check = await rt.exec(bin, ["--version"]);
	if (check.code !== 0) {
		return `Cannot run the Antigravity CLI binary '${bin}': ${check.stderr.trim() || `exit code ${check.code}`}`;
	}
	return null;
}

/**
 * The reason that the pane cannot find the command processor, or null when
 * it can.
 *
 * The program runs the hooks of a session through the command processor of
 * Windows. A pane whose path holds no directory of the command processor
 * fails every hook of the session. The extension never replaces the path of
 * a pane of the user, so the launch adds the directory to the path of the
 * pane that it opens.
 */
export function commandProcessorRefusal(path: string | undefined): string | null {
	if (!path) return "The pane holds no PATH, so it cannot find the command processor of Windows.";
	const parts = path.split(";").filter(Boolean);
	const found = parts.some((part) => part.replace(/\\+$/, "").toLowerCase() === SYSTEM32_DIR.toLowerCase());
	if (found) return null;
	return (
		"The pane cannot find the command processor of Windows. " +
		`The Antigravity CLI runs the hooks of a session through '${SYSTEM32_DIR}', ` +
		"so every hook of the session fails without that directory in the path of the pane."
	);
}

/**
 * The path of a pane that finds the command processor and the binary.
 *
 * The function adds the directory of the command processor and the directory
 * of the binary of the program. The directory of the binary comes first, so
 * the program of the pane finds it.
 */
export function panePathWith(path: string | undefined, binary: string): string {
	const parts = (path ?? "").split(";").filter(Boolean);
	const binDir = join(binary, "..");
	const wanted = [SYSTEM32_DIR, binDir];
	const kept = parts.filter(
		(part) =>
			!wanted.some((dir) => part.replace(/\\+$/, "").toLowerCase() === dir.replace(/\\+$/, "").toLowerCase()),
	);
	return [...wanted, ...kept].join(";");
}

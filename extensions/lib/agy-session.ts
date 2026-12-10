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

import { writeFileSync } from "node:fs";
import { join } from "node:path";

import type { WorkerRuntime } from "./runtime.ts";

/** The name of the folder that holds the customization of a session. */
export const AGY_CUSTOM_DIR = ".agents";

/** The name of the file that holds the settings of a session. */
export const AGY_SETTINGS_FILE = "settings.json";

/** The name of the MCP server of a worker. */
export const AGY_MCP_SERVER = "weztermworker";

/** The flag that approves every tool call of the program. */
export const AGY_BYPASS_FLAG = "--dangerously-skip-permissions";

/** The rule that makes the program show a box for every shell command. */
export const AGY_ASK_COMMANDS_RULE = "command(*)";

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
 *
 * The key `trustedWorkspaces` holds the working folder of the worker, when
 * the extension created that folder. The key holds one entry and no glob.
 * A session without a trusted folder holds no key.
 *
 * The key `permissions.ask` holds the rule for every shell command when the
 * caller sets `askBeforeCommands`. The program shows a box for such a
 * command. The rule `ask` beats the rule `allow`, and the kind `command`
 * does not match the report tools of the kind `mcp`.
 */
export function agySettings(
	trusted: string | null,
	askBeforeCommands = false,
): {
	permissions: { allow: string[]; ask?: string[] };
	trustedWorkspaces?: string[];
} {
	const settings: {
		permissions: { allow: string[]; ask?: string[] };
		trustedWorkspaces?: string[];
	} = {
		permissions: { allow: [`mcp(${AGY_MCP_SERVER}/*)`] },
	};
	if (askBeforeCommands) settings.permissions.ask = [AGY_ASK_COMMANDS_RULE];
	if (trusted) settings.trustedWorkspaces = [trusted];
	return settings;
}

/**
 * Write the settings of a session into the session directory.
 *
 * The function writes one file. It never writes under the home folder of
 * the user.
 */
export function writeAgySettings(
	sessionDir: string,
	trusted: string | null,
	askBeforeCommands = false,
): string {
	const file = agySettingsFile(sessionDir);
	writeFileSync(file, `${JSON.stringify(agySettings(trusted, askBeforeCommands), null, 2)}\n`, "utf8");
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
 *
 * The argv holds the flag `--dangerously-skip-permissions` when the caller
 * asks for the bypass. That flag approves every tool call of the program.
 */
export function agyArgv(options: {
	sessionDir: string;
	settingsFile: string | null;
	model: string | null;
	effort: AgyEffort | null;
	prompt?: string | null;
	bypassPermissions?: boolean;
}): string[] {
	const args = ["--add-dir", options.sessionDir];
	if (options.settingsFile) args.push("--settings", options.settingsFile);
	if (options.model) args.push("--model", options.model);
	if (options.effort) args.push("--effort", options.effort);
	if (options.bypassPermissions) args.push(AGY_BYPASS_FLAG);
	if (options.prompt) args.push("--prompt-interactive", options.prompt);
	return args;
}

/** The one-line prompt that tells a worker to read its task file. */
export function agyTaskPrompt(taskFile: string): string {
	return `Read the file ${taskFile} and carry out the task in it.`;
}

/**
 * The text of the task file of a worker of this backend.
 *
 * The text names the report tool under the full name that the client of the
 * program gives it. The client prefixes the tools of the MCP server with the
 * name of the server, so the name of the report tool starts with
 * `mcp_weztermworker_`. When the worker runs in a worktree, the text also
 * names that worktree and says that every shell command must run in that
 * path.
 */
export function agyTaskText(task: string, worktreePath: string | null): string {
	const sections = [
		task.replace(/\s+$/, ""),
		[
			"# The report tool",
			"",
			"Report your task state with the tool `mcp_weztermworker_wezterm_worker_report`.",
			"Call that tool when you finish, when you wait, or when you need input.",
			"Do not answer in text alone.",
		].join("\n"),
	];
	if (worktreePath !== null) {
		sections.push(
			[
				"# The folder of the work",
				"",
				`The worker runs in the worktree ${worktreePath}.`,
				"Every shell command of the worker must run in that path.",
				"The default directory of the shell is the session directory, so a command without that path runs in the wrong folder.",
			].join("\n"),
		);
	}
	return `${sections.join("\n\n")}\n`;
}

/**
 * The argv of a resumed session.
 *
 * The flag `--conversation` names the conversation that the session restores.
 * The session uses the same session directory, so it loads the same hooks and
 * the same MCP server.
 *
 * The argv holds no prompt when the caller gives none, because a resume
 * without a follow-up message sends no task.
 *
 * The argv holds the follow-up message when the caller gives one. The program
 * takes that text as its first instruction, and the hook of the invocation
 * names it in the field `lastUserInput`. WezTerm has no agent prompt, so the
 * message must travel in the argv, the way the task of a spawn travels.
 *
 * The argv holds the flag `--dangerously-skip-permissions` when the source
 * run had the bypass. A resume keeps the choice of its source run.
 */
export function agyResumeArgv(options: {
	sessionDir: string;
	settingsFile: string | null;
	conversationId: string;
	model: string | null;
	prompt?: string | null;
	bypassPermissions?: boolean;
}): string[] {
	const args = agyArgv({
		sessionDir: options.sessionDir,
		settingsFile: options.settingsFile,
		model: options.model,
		effort: null,
		prompt: options.prompt ?? null,
		bypassPermissions: options.bypassPermissions ?? false,
	});
	args.push("--conversation", options.conversationId);
	return args;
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

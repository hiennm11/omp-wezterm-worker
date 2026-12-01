/**
 * The rules of the smoke test of the Antigravity CLI backend.
 *
 * Every rule here is a pure function of its arguments. A test checks the
 * rules without a pane, without a program and without a session.
 *
 * The rules protect the machine of the user:
 *
 * - the smoke closes only the panes that a tool of the smoke returned;
 * - the cleanup removes the fixture only when its name matches;
 * - a change of the home folder of the Antigravity CLI is a failure;
 * - the smoke never answers the trust dialog of the program.
 */

import { basename, resolve, sep } from "node:path";

/** The result of one step of the smoke test. */
export type StepOutcome = "pass" | "fail" | "not-run" | "stopped";

/** One line of the report of the smoke test. */
export interface StepLine {
	/** The verdict of the step. */
	outcome: StepOutcome;
	/** The name of the check of the step. */
	what: string;
	/** The evidence of the step, or the reason that it could not run. */
	evidence: string;
}

/** The name of the tool of the report of the worker. */
export const REPORT_TOOL = "wezterm_worker_report";

/**
 * The name of the built-in tool of the client of the Antigravity CLI.
 *
 * The client calls a tool of the MCP server through this built-in tool. The
 * hook of the session names this tool, so the hook names no tool of the
 * server. The files that the server wrote hold the proof of the call.
 */
export const MCP_BUILTIN = "call_mcp_tool";

/** The names of the channel tools of the worker. */
export const CHANNEL_TOOLS = [
	"wezterm_worker_note_to_main",
	"wezterm_worker_notes_from_main",
	"wezterm_worker_notes_from_worker",
	"wezterm_worker_note_to_worker",
] as const;

/** The name of the tool of the facts of the worker. */
export const FACT_TOOL = "wezterm_worker_propose_fact";

/** The path of the program of WezTerm on this machine. */
export const WEZTERM_PATH = "C:\\Program Files\\WezTerm\\wezterm.exe";

/**
 * The folder that the program of the Antigravity CLI must trust.
 *
 * The trust store of the user holds this folder. A worker in another folder
 * waits at the trust dialog of the program, and the smoke test never
 * answers that dialog.
 */
export const TRUSTED_CWD = "C:\\Users\\Admin";

/**
 * The panes that the smoke test may close.
 *
 * The function returns only the panes that a tool of the smoke test
 * returned. The two pane lists never name a pane to close, because the
 * difference of two lists holds a pane of the user.
 */
export function panesToClose(
	recorded: readonly string[],
	_before: readonly string[],
	_after: readonly string[],
): string[] {
	return [...recorded];
}

/**
 * True when the cleanup may remove a folder.
 *
 * The folder must sit under the temporary folder of the machine, and its
 * own name must start with the name that every folder of the smoke test
 * holds. The function resolves the path, so a name with `..` cannot escape
 * the temporary folder.
 */
export function fixtureMayBeRemoved(folder: string, tempRoot: string, namePrefix: string): boolean {
	const target = resolve(folder).toLowerCase();
	const root = resolve(tempRoot).toLowerCase();
	if (target === root) return false;
	if (!target.startsWith(`${root}${sep}`)) return false;
	return basename(target).startsWith(namePrefix);
}

/** The two hashes of the home folder of the Antigravity CLI. */
export interface GeminiHomeHashes {
	/** The hash of the folder `~/.gemini/config`. */
	configHash: string;
	/** The hash of the file `~/.gemini/antigravity-cli/settings.json`. */
	settingsHash: string;
}

/** The difference between the home folder before a run and after it. */
export interface GeminiHomeDifference {
	/** The folder `~/.gemini/config` changed. */
	configChanged: boolean;
	/** The file `~/.gemini/antigravity-cli/settings.json` changed. */
	settingsChanged: boolean;
}

/**
 * Compare the home folder of the Antigravity CLI before and after a run.
 *
 * A change of either hash is a failure, because the extension never writes
 * under that folder.
 */
export function geminiHomeDifference(
	before: GeminiHomeHashes,
	after: GeminiHomeHashes,
): GeminiHomeDifference {
	return {
		configChanged: before.configHash !== after.configHash,
		settingsChanged: before.settingsHash !== after.settingsHash,
	};
}

/** The text of the trust dialog of the Antigravity CLI. */
export const TRUST_DIALOG_TEXT = "Do you trust the contents of this project?";

/**
 * True when the text of a pane holds the trust dialog of the program.
 *
 * The function reads a text only. It never sends a key.
 */
export function trustDialogIn(text: string): boolean {
	return text.includes(TRUST_DIALOG_TEXT);
}

/**
 * True when the smoke test may send a key into a pane.
 *
 * A pane that waits at the trust dialog gets no key. The person answers
 * that dialog, and the smoke test never answers it.
 */
export function sendAllowed(text: string): boolean {
	return !trustDialogIn(text);
}

/**
 * The trusted workspaces of the user.
 *
 * The function reads the text of the settings file of the user. A file that
 * is not JSON gives an empty list.
 */
export function trustedWorkspacesOf(text: string): string[] {
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return [];
	}
	const value = member(parsed, "trustedWorkspaces");
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === "string");
}

/**
 * The path of the program of WezTerm, or null when the program is absent.
 *
 * The WezTerm steps run only when the program exists. A missing program
 * means that the steps of WezTerm are not run.
 */
export function weztermProgramPath(exists: () => boolean): string | null {
	return exists() ? WEZTERM_PATH : null;
}

/** The report of one run, read from the text of the report file. */
export interface ReportLine {
	/** The id of the run that sent the report. */
	runId: string | null;
	/** The id of the cycle that the report binds to. */
	cycleId: string | null;
	/** The state that the report declares. */
	state: string | null;
	/** The result that the report carries. */
	result: string | null;
}

/**
 * The report of one run, read from the text of the report file.
 *
 * The function reads the lines of the file and skips a line that is not
 * valid JSON. It gives null when the file holds no report of the run.
 */
export function reportOf(text: string, runId: string): ReportLine | null {
	for (const raw of text.split("\n")) {
		if (!raw.trim()) continue;
		let parsed: Record<string, unknown>;
		try {
			parsed = JSON.parse(raw) as Record<string, unknown>;
		} catch {
			continue;
		}
		if (parsed.runId !== runId) continue;
		return {
			runId: typeof parsed.runId === "string" ? parsed.runId : null,
			cycleId: typeof parsed.cycleId === "string" ? parsed.cycleId : null,
			state: typeof parsed.state === "string" ? parsed.state : null,
			result: typeof parsed.result === "string" ? parsed.result : null,
		};
	}
	return null;
}

/**
 * True when the name of a call of a tool ends with the name of a tool.
 *
 * The client of the Antigravity CLI calls a tool of the MCP server under a
 * name that carries the name of the server. The name of the tool is the
 * end of that name.
 */
export function toolNameEndsWith(callName: string, toolName: string): boolean {
	return callName.endsWith(toolName);
}

/** One observation of a run of the Antigravity CLI. */
export interface AgyObservation {
	/** The source of the observation, such as `agy.pretooluse`. */
	source: string;
	/** The payload of the observation. */
	payload: unknown;
}

/**
 * A member of a parsed payload, or null when the payload holds no member.
 *
 * The payload comes from a program, so the function narrows the value
 * instead of trusting it.
 */
function member(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null) return null;
	if (!(key in value)) return null;
	return (value as Record<string, unknown>)[key];
}

/**
 * The id of a call of a tool and the name of the tool.
 *
 * The function gives null when the payload holds no call.
 */
function callOf(payload: unknown): { id: string; name: string } | null {
	const call = member(payload, "toolCall");
	if (typeof call !== "object" || call === null) return null;
	const id = member(call, "id");
	const name = member(call, "name");
	return {
		id: typeof id === "string" ? id : "",
		name: typeof name === "string" ? name : "",
	};
}

/**
 * The ids of the calls that the client of the program made for one tool.
 *
 * The function reads the `PreToolUse` observations of the run. A call of a
 * tool that the client never made names no id.
 */
export function toolCallsOf(observations: readonly AgyObservation[], toolName: string): string[] {
	const ids: string[] = [];
	for (const observation of observations) {
		if (observation.source !== "agy.pretooluse") continue;
		const call = callOf(observation.payload);
		if (call === null) continue;
		if (!toolNameEndsWith(call.name, toolName)) continue;
		if (call.id) ids.push(call.id);
	}
	return ids;
}

/**
 * The names of the channel tools and of the fact tool that the client called.
 *
 * The list holds only the tools that a call names. A tool that the client
 * never called stays out of the list, so the smoke test can report it.
 */
export function channelToolCalls(observations: readonly AgyObservation[]): string[] {
	const wanted = [...CHANNEL_TOOLS, FACT_TOOL];
	const called: string[] = [];
	for (const name of wanted) {
		if (toolCallsOf(observations, name).length > 0) called.push(name);
	}
	return called;
}

/**
 * The id of the conversation of a run, or null when no hook named one.
 *
 * Every hook of the program of this backend names the conversation. The
 * hook of the start of the session names it too.
 */
export function conversationIdOf(observations: readonly AgyObservation[]): string | null {
	for (const observation of observations) {
		if (!observation.source.startsWith("agy.")) continue;
		const id = member(observation.payload, "conversationId");
		if (typeof id === "string" && id.length > 0) return id;
	}
	return null;
}

/**
 * True when a hook of the session named the conversation.
 *
 * The program of the Antigravity CLI fires no `SessionStart` hook when it
 * resumes a conversation with the flag `--conversation`. The `PreInvocation`
 * hook of that session names the conversation. The hook of the start of the
 * source run names it too, so the hook of the start alone proves nothing.
 */
export function conversationRestored(
	observations: readonly AgyObservation[],
	conversationId: string,
): boolean {
	return observations.some(
		(observation) =>
			observation.source === "agy.preinvocation" &&
			member(observation.payload, "conversationId") === conversationId,
	);
}

/**
 * The verdict of the run of the smoke test.
 *
 * The script gives 0 only when every line is a pass. A line that could not
 * run gives 1, because the script did not observe the behavior. A line that
 * stopped gives 1, because the run did not finish.
 */
export function runVerdict(lines: StepLine[]): { code: number; reason: string | null } {
	const failed = lines.filter((line) => line.outcome === "fail");
	if (failed.length > 0) {
		return {
			code: 1,
			reason: `${failed.length} step(s) failed: ${failed.map((line) => line.what).join(", ")}`,
		};
	}
	const stopped = lines.filter((line) => line.outcome === "stopped");
	if (stopped.length > 0) {
		return {
			code: 1,
			reason: `${stopped.length} step(s) stopped: ${stopped.map((line) => line.what).join(", ")}`,
		};
	}
	const notRun = lines.filter((line) => line.outcome === "not-run");
	if (notRun.length > 0) {
		return {
			code: 1,
			reason: `${notRun.length} step(s) could not run: ${notRun.map((line) => line.what).join(", ")}`,
		};
	}
	return { code: 0, reason: null };
}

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

/**
 * A member of a parsed payload, or null when the payload holds no member.
 *
 * The payload comes from a program, so the function narrows the value
 * instead of trusting it.
 */
export function member(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null) return null;
	if (!(key in value)) return null;
	return (value as Record<string, unknown>)[key];
}

/**
 * Startup folder-trust and dialog-answering rules for native workers.
 *
 * The extension trusts a worker's working directory unless it resolves to the
 * home folder, a parent of the home folder, or a drive root. On file system
 * errors, trust is refused.
 *
 * For interactive startup dialogs, the extension answers only recognized
 * folder-trust and add-directory dialogs. It never selects a row that names
 * the home folder, and never answers MCP enable dialogs, permission boxes,
 * or unknown dialogs.
 */

import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { posix, win32 } from "node:path";

import type { Job } from "./job.ts";
import type { ReadyProof } from "./launch-delivery.ts";
import { paneTail, sendKey } from "./pane.ts";
import { delay } from "./process.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** Maximum number of key presses the extension sends during one startup. */
export const DEFAULT_STARTUP_ANSWER_ATTEMPTS = 12;

/** Number of pane lines read when checking startup dialogs or readiness. */
const STARTUP_PANE_LINES = 200;

/** Key sent to navigate or confirm a startup dialog. */
export type StartupDialogKey = "up" | "down" | "enter";

/** Kind of recognized startup dialog. */
export type StartupDialogKind = "trust_dialog" | "add_directory_dialog";

/** Result of inspecting a pane for an answerable startup dialog. */
export interface StartupDialogChoice {
	kind: StartupDialogKind;
	key: StartupDialogKey;
}

/** Which startup dialogs the caller permits answering. */
export interface StartupDialogAllowance {
	trust?: boolean;
	addDirectory?: boolean;
}

/** Injectable dependencies for testing `isTrustableFolder`. */
export interface FolderTrustDeps {
	home?: string;
	realpath?: (path: string) => string;
	platform?: NodeJS.Platform;
}

const FORBIDDEN_DIALOG_CUES = [
	"requesting permission for:",
	"run this command?",
	"allow creation of this file?",
	"allow calling this tool?",
	"do you want to proceed?",
	"new mcp server",
	"enable mcp",
	"use this and all future mcp servers",
	"holds your home folder",
];

const TRUST_CONTEXT_CUES = [
	"trust this folder",
	"trust this repository",
	"do you trust the contents of this project",
	"is this a project you created",
	"is this a directory you created",
	"quick safety check",
	"accessing workspace",
];

function stripExtendedPrefix(path: string): string {
	if (path.startsWith("\\\\?\\UNC\\")) return `\\\\${path.slice(8)}`;
	if (path.startsWith("\\\\?\\")) return path.slice(4);
	return path;
}

function normalizeRealPath(path: string, platform: NodeJS.Platform): string {
	const pathMod = platform === "win32" ? win32 : posix;
	const resolved = pathMod.resolve(stripExtendedPrefix(path));
	return platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isRootPath(normalized: string, platform: NodeJS.Platform): boolean {
	const pathMod = platform === "win32" ? win32 : posix;
	return pathMod.dirname(normalized) === normalized;
}

function homeAndAncestors(normalizedHome: string, platform: NodeJS.Platform): Set<string> {
	const pathMod = platform === "win32" ? win32 : posix;
	const refused = new Set<string>();
	let current = normalizedHome;
	for (;;) {
		refused.add(current);
		const parent = pathMod.dirname(current);
		if (parent === current) break;
		current = parent;
	}
	return refused;
}

/**
 * True when the extension may trust `folder` for a worker session.
 *
 * Refuses the home folder, every ancestor of the home folder, every drive or
 * filesystem root, any symlink or junction resolving to one of those paths,
 * and any path that fails realpath resolution.
 */
export function isTrustableFolder(folder: string, deps: FolderTrustDeps = {}): boolean {
	if (!folder || folder.trim().length === 0) return false;
	const platform = deps.platform ?? process.platform;
	const resolveReal = deps.realpath ?? ((p: string) => realpathSync(p));
	const homePath = deps.home ?? homedir();
	let realFolder: string;
	let realHome: string;
	try {
		realFolder = resolveReal(folder);
		realHome = resolveReal(homePath);
	} catch {
		return false;
	}
	const normFolder = normalizeRealPath(realFolder, platform);
	const normHome = normalizeRealPath(realHome, platform);
	if (isRootPath(normFolder, platform)) return false;
	if (homeAndAncestors(normHome, platform).has(normFolder)) return false;
	return true;
}

function isMarkedRow(line: string): boolean {
	const trimmed = line.trimStart();
	return trimmed.startsWith("❯") || trimmed.startsWith(">");
}

function isRuleLine(line: string): boolean {
	return /^[\s─━═-]{10,}$/.test(line);
}

function isFooterLine(line: string): boolean {
	const lower = line.trim().toLowerCase();
	return lower.startsWith("enter to ") || lower.startsWith("↑/↓") || lower.startsWith("? for shortcuts");
}

function isReadyComposerLine(line: string): boolean {
	const lower = line.toLowerCase();
	return (
		lower.includes("bypass permissions on") ||
		lower.includes("shift+tab to") ||
		lower.includes("? for shortcuts")
	);
}

/** True when an option row asks to trust the user's home folder. */
export function isHomeTrustRow(row: string): boolean {
	return /\bhome\s+(folder|directory)\b/i.test(row);
}

function keyToward(markedIdx: number, acceptIdx: number): StartupDialogKey {
	if (markedIdx === acceptIdx) return "enter";
	return markedIdx < acceptIdx ? "down" : "up";
}

/**
 * Inspect pane text and return the kind and next key for a recognized startup
 * dialog, or null when no allowed dialog is active.
 */
export function detectStartupDialogChoice(paneText: string): StartupDialogChoice | null {
	const lines = paneText.split(/\r?\n/);
	let markedIdx = -1;
	for (let i = lines.length - 1; i >= 0; i -= 1) {
		if (isMarkedRow(lines[i])) {
			markedIdx = i;
			break;
		}
	}
	if (markedIdx < 0) return null;
	for (let i = markedIdx + 1; i < lines.length; i += 1) {
		if (isReadyComposerLine(lines[i])) return null;
	}

	let menuStart = markedIdx;
	while (
		menuStart > 0 &&
		lines[menuStart - 1].trim().length > 0 &&
		!isRuleLine(lines[menuStart - 1]) &&
		!isFooterLine(lines[menuStart - 1])
	) {
		menuStart -= 1;
	}
	let menuEnd = markedIdx;
	while (
		menuEnd + 1 < lines.length &&
		lines[menuEnd + 1].trim().length > 0 &&
		!isRuleLine(lines[menuEnd + 1]) &&
		!isFooterLine(lines[menuEnd + 1])
	) {
		menuEnd += 1;
	}

	let dialogStart = menuStart;
	const minStart = Math.max(0, markedIdx - 25);
	while (dialogStart > minStart) {
		const prev = lines[dialogStart - 1];
		if (isRuleLine(prev) || isMarkedRow(prev)) break;
		dialogStart -= 1;
	}

	const dialogText = lines
		.slice(dialogStart, menuEnd + 1)
		.join("\n")
		.toLowerCase();
	if (FORBIDDEN_DIALOG_CUES.some((cue) => dialogText.includes(cue))) return null;

	if (dialogText.includes("adding a new directory")) {
		for (let i = menuStart; i <= menuEnd; i += 1) {
			if (lines[i].toLowerCase().includes("yes, add it") && !isHomeTrustRow(lines[i])) {
				return { kind: "add_directory_dialog", key: keyToward(markedIdx, i) };
			}
		}
		return null;
	}

	if (TRUST_CONTEXT_CUES.some((cue) => dialogText.includes(cue))) {
		for (let i = menuStart; i <= menuEnd; i += 1) {
			const lower = lines[i].toLowerCase();
			const isAccept =
				lower.includes("yes, i trust this folder") || lower.includes("yes, i trust this repository");
			if (isAccept && !isHomeTrustRow(lines[i])) {
				return { kind: "trust_dialog", key: keyToward(markedIdx, i) };
			}
		}
	}

	return null;
}

/**
 * Choose the next key to answer an allowed startup dialog, or null when the
 * extension must not press a key.
 */
export function chooseStartupDialogKey(
	paneText: string,
	allowed: StartupDialogAllowance = {},
): StartupDialogKey | null {
	const choice = detectStartupDialogChoice(paneText);
	if (choice === null) return null;
	if (choice.kind === "trust_dialog" && allowed.trust === false) return null;
	if (choice.kind === "add_directory_dialog" && allowed.addDirectory === false) return null;
	return choice.key;
}

/** True when the Antigravity CLI composer is ready for prompts in the pane. */
export function agyComposerReady(paneText: string): boolean {
	if (detectStartupDialogChoice(paneText) !== null) return false;
	const lower = paneText.toLowerCase();
	return lower.includes("? for shortcuts") || lower.includes("shift+tab to cycle");
}

/**
 * Build a readiness check that answers allowed startup dialogs up to a bounded
 * number of key presses while waiting for the program's composer.
 */
export function startupReadyProof(
	rt: WorkerRuntime,
	job: Job,
	isComposerReady: (text: string) => boolean,
	allowed: StartupDialogAllowance,
	maxAttempts = DEFAULT_STARTUP_ANSWER_ATTEMPTS,
): ReadyProof {
	let keysSent = 0;
	return async () => {
		if (job.paneId === null) return false;
		const text = await paneTail(rt, job, STARTUP_PANE_LINES);
		if (isComposerReady(text)) return true;
		const key = chooseStartupDialogKey(text, allowed);
		if (key !== null && keysSent < maxAttempts) {
			keysSent += 1;
			await sendKey(rt, job, key);
		}
		return false;
	};
}

/**
 * Answer allowed startup dialogs after `herdr agent start` reported
 * `agent_not_ready`, and wait until the composer is ready.
 *
 * Returns false immediately when the pane already shows an unanswerable screen
 * so refused folders and unknown dialogs do not stall for the full wait bound.
 */
export async function unblockStartupDialogs(
	rt: WorkerRuntime,
	job: Job,
	isComposerReady: (text: string) => boolean,
	allowed: StartupDialogAllowance,
	maxAttempts = DEFAULT_STARTUP_ANSWER_ATTEMPTS,
): Promise<boolean> {
	if (job.paneId === null) return false;
	let keysSent = 0;
	let answered = false;
	for (let poll = 0; poll <= rt.deliveryBound.attempts; poll += 1) {
		const text = await paneTail(rt, job, STARTUP_PANE_LINES);
		if (isComposerReady(text)) return true;
		const key = chooseStartupDialogKey(text, allowed);
		if (key !== null) {
			if (keysSent >= maxAttempts) return false;
			keysSent += 1;
			answered = true;
			await sendKey(rt, job, key);
			await delay(rt.deliveryBound.intervalMs);
			continue;
		}
		if (!answered && (text.trim().length > 0 || poll >= 2)) return false;
		await delay(rt.deliveryBound.intervalMs);
	}
	return false;
}

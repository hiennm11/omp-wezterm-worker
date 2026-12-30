/**
 * Pure parser and key selection for a Claude Code Bash permission box.
 *
 * Reads only the last open Bash permission box at the bottom of a pane.
 * Refuses closed boxes, boxes quoted in output, other tool boxes,
 * AskUserQuestion dialogs, and any box with a cut or hidden command mark.
 */

import { type PermissionDecision, type PermissionKeyResult, stripWhitespace } from "./permission-answer.ts";

/** Parsed Claude Code Bash permission box. */
export interface ClaudeBashPermissionBox {
	command: string;
	yesKey: string | null;
	noKey: string | null;
}

const SOLID_RULE = /^\s{0,2}─{6,}\s*$/;
const DASHED_RULE = /^\s{0,2}╌{6,}\s*$/;
const BASH_HEADER = /^\s{0,2}(?:Bash command|Run shell command)\s*$/;
const QUESTION_LINE = /^\s{0,2}Do you want to proceed\?\s*$/;
const OPTION_LINE = /^\s{0,4}(?:❯\s*)?(\d+)\.\s+(.+?)\s*$/;
const QUOTE_OR_OUTPUT_MARK = /[│⎿●]/;

const HIDDEN_COMMAND_PATTERNS = [
	/\u2026/,
	/^\s*(?:│\s*)?\.{3}/,
	/\.{3}\s*$/,
	/\(\s*\+\d+\s+lines?\s*\)/i,
	/\+\d+\s+lines?\b/i,
	/\b\d+\s+more\s+lines?\b/i,
	/\b(?:lines?\s+hidden|hidden\s+lines?|truncated|omitted)\b/i,
	/ctrl\+[a-z]\s+to\s+(?:expand|show|view)/i,
];

const HIDDEN_CONTEXT_PATTERNS = [
	/\(\s*\+\d+\s+lines?\s*\)/i,
	/\b\d+\s+more\s+lines?\b/i,
	/\b(?:lines?\s+hidden|hidden\s+lines?|truncated|omitted)\b/i,
	/ctrl\+[a-z]\s+to\s+(?:expand|show|view)/i,
];

function isOpenBashFooter(line: string): boolean {
	if (!/^\s{0,2}\S/.test(line)) return false;
	if (QUOTE_OR_OUTPUT_MARK.test(line)) return false;
	if (/enter to select/i.test(line)) return false;
	return /\besc to cancel\b/i.test(line);
}

function hasHiddenCommandMark(line: string): boolean {
	return HIDDEN_COMMAND_PATTERNS.some((pattern) => pattern.test(line));
}

function hasHiddenContextMark(line: string): boolean {
	return HIDDEN_CONTEXT_PATTERNS.some((pattern) => pattern.test(line));
}

function parseOptions(
	lines: readonly string[],
	start: number,
	end: number,
): Array<{ key: string; label: string }> | null {
	const options: Array<{ key: string; label: string }> = [];
	for (let i = start; i < end; i += 1) {
		const line = lines[i];
		if (line.trim().length === 0) continue;
		if (SOLID_RULE.test(line) || DASHED_RULE.test(line) || QUOTE_OR_OUTPUT_MARK.test(line)) {
			return null;
		}
		const match = OPTION_LINE.exec(line);
		if (match) {
			options.push({ key: match[1], label: match[2].trim() });
			continue;
		}
		// Wrapped continuation of a long option label, such as a permanent-allow row.
		if (options.length === 0) return null;
		const previous = options[options.length - 1];
		previous.label = `${previous.label} ${line.trim()}`;
	}
	return options.length > 0 ? options : null;
}

function uniqueExactKey(
	options: ReadonlyArray<{ key: string; label: string }>,
	target: string,
): string | null {
	const matches = options.filter((opt) => opt.label === target);
	return matches.length === 1 ? matches[0].key : null;
}

function findDividers(
	lines: readonly string[],
	questionIndex: number,
): { start: number; end: number } | null {
	let end = -1;
	for (let i = questionIndex - 1; i >= 0; i -= 1) {
		const line = lines[i];
		if (DASHED_RULE.test(line)) {
			end = i;
			break;
		}
		if (SOLID_RULE.test(line) || QUESTION_LINE.test(line) || /[●⎿]/.test(line)) return null;
	}
	if (end < 1) return null;

	for (let i = end - 1; i >= 0; i -= 1) {
		if (DASHED_RULE.test(lines[i])) {
			return { start: i, end };
		}
		if (SOLID_RULE.test(lines[i]) || QUESTION_LINE.test(lines[i])) return null;
	}
	return null;
}

function hasBashHeaderAbove(lines: readonly string[], startDivider: number): boolean {
	let seen = 0;
	for (let i = startDivider - 1; i >= 0 && seen < 4; i -= 1) {
		const line = lines[i];
		if (line.trim().length === 0) continue;
		if (SOLID_RULE.test(line)) break;
		if (BASH_HEADER.test(line)) return true;
		if (QUOTE_OR_OUTPUT_MARK.test(line)) return false;
		seen += 1;
	}
	return false;
}

function extractCommand(lines: readonly string[], startDivider: number, endDivider: number): string | null {
	const parts: string[] = [];
	for (let i = startDivider + 1; i < endDivider; i += 1) {
		const raw = lines[i];
		if (hasHiddenCommandMark(raw)) return null;
		const stripped = /^\s*│ ?/.test(raw) ? raw.replace(/^\s*│ ?/, "").trimEnd() : raw.trim();
		if (stripped.length > 0) parts.push(stripped);
	}
	const command = parts.join("\n");
	return stripWhitespace(command).length > 0 ? command : null;
}

/**
 * Parse the last open Claude Code Bash permission box at the bottom of a pane.
 * Returns null when no open Bash box is present or when any guard rejects it.
 */
export function parseClaudeBashPermissionBox(paneText: string): ClaudeBashPermissionBox | null {
	const lines = paneText.replace(/\r\n/g, "\n").split("\n");
	while (lines.length > 0 && lines[lines.length - 1].trim().length === 0) {
		lines.pop();
	}
	if (lines.length === 0) return null;

	const footerIndex = lines.length - 1;
	if (!isOpenBashFooter(lines[footerIndex])) return null;
	if (hasHiddenContextMark(lines[footerIndex])) return null;

	let questionIndex = -1;
	for (let i = footerIndex - 1; i >= 0; i -= 1) {
		if (QUESTION_LINE.test(lines[i])) {
			questionIndex = i;
			break;
		}
	}
	if (questionIndex < 0) return null;

	const options = parseOptions(lines, questionIndex + 1, footerIndex);
	if (options === null) return null;

	const dividers = findDividers(lines, questionIndex);
	if (dividers === null) return null;

	for (let i = dividers.end + 1; i < questionIndex; i += 1) {
		if (hasHiddenContextMark(lines[i])) return null;
	}

	if (!hasBashHeaderAbove(lines, dividers.start)) return null;

	const command = extractCommand(lines, dividers.start, dividers.end);
	if (command === null) return null;

	return {
		command,
		yesKey: uniqueExactKey(options, "Yes"),
		noKey: uniqueExactKey(options, "No"),
	};
}

/**
 * Map a permission decision to the exact numbered key of a Claude Code box.
 * Never selects a permanent-allow row or any row other than exact "Yes" / "No".
 */
export function claudeKeyForDecision(
	box: ClaudeBashPermissionBox,
	decision: PermissionDecision,
): PermissionKeyResult {
	if (decision === "allow_once") {
		if (box.yesKey !== null) return { ok: true, key: box.yesKey };
		return {
			ok: false,
			refusal: 'The permission box has no exact "Yes" option. A person answers in the pane.',
		};
	}
	if (box.noKey !== null) return { ok: true, key: box.noKey };
	return {
		ok: false,
		refusal: 'The permission box has no exact "No" option. A person answers in the pane.',
	};
}

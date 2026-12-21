/**
 * Shared shell policy rules for workers.
 *
 * Each backend uses a thin adapter that invokes these rules for its shell tool.
 * Keep this module pure and free of backend or host imports so every adapter
 * can share the same matching rules and reasons.
 */

export interface PolicyRule {
	readonly id: string;
	readonly match: (command: string) => boolean;
	readonly reason: string;
}

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

/** Git global flags before the subcommand that consume the next argv token. */
const GIT_FLAGS_WITH_ARG = new Set([
	"-C",
	"-c",
	"--git-dir",
	"--work-tree",
	"--namespace",
	"--super-prefix",
	"--config-env",
]);

/** Split a shell command line into simple command token lists. */
export function splitShellCommands(command: string): string[][] {
	const segments: string[][] = [];
	let tokens: string[] = [];
	let current = "";
	let hasToken = false;
	let quote: "'" | '"' | null = null;

	const flushToken = (): void => {
		if (!hasToken) return;
		tokens.push(current);
		current = "";
		hasToken = false;
	};

	const flushSegment = (): void => {
		flushToken();
		if (tokens.length === 0) return;
		segments.push(tokens);
		tokens = [];
	};

	for (let i = 0; i < command.length; i += 1) {
		const ch = command[i];
		if (quote === "'") {
			if (ch === "'") quote = null;
			else current += ch;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\") {
				const next = command[i + 1];
				if (next === '"' || next === "\\" || next === "$" || next === "`") {
					current += next;
					i += 1;
				} else {
					current += ch;
				}
			} else if (ch === '"') {
				quote = null;
			} else {
				current += ch;
			}
			continue;
		}
		if (ch === "\\" && i + 1 < command.length) {
			current += command[i + 1];
			hasToken = true;
			i += 1;
			continue;
		}
		if (ch === "'" || ch === '"') {
			quote = ch;
			hasToken = true;
			continue;
		}
		if (ch === " " || ch === "\t" || ch === "\r") {
			flushToken();
			continue;
		}
		if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") {
			flushSegment();
			continue;
		}
		if (ch === "&" || ch === "|") {
			if (command[i + 1] === ch) i += 1;
			flushSegment();
			continue;
		}
		current += ch;
		hasToken = true;
	}
	flushSegment();
	return segments;
}

/** True when a single command token list invokes `git reset --hard`. */
function segmentIsGitResetHard(tokens: readonly string[]): boolean {
	let i = 0;
	while (i < tokens.length && ENV_ASSIGNMENT.test(tokens[i])) i += 1;
	if (i >= tokens.length) return false;
	const binary = tokens[i].replace(/\\/g, "/").split("/").pop()?.toLowerCase() ?? "";
	if (binary !== "git" && binary !== "git.exe") return false;
	i += 1;

	while (i < tokens.length) {
		const token = tokens[i];
		if (GIT_FLAGS_WITH_ARG.has(token)) {
			i += 2;
			continue;
		}
		if (token.startsWith("-")) {
			i += 1;
			continue;
		}
		break;
	}
	if (tokens[i] !== "reset") return false;
	i += 1;

	for (; i < tokens.length; i += 1) {
		const token = tokens[i];
		if (token === "--") return false;
		if (token === "--hard") return true;
	}
	return false;
}

/** True when any simple command in `command` runs `git reset --hard`. */
export function isGitResetHard(command: string): boolean {
	return splitShellCommands(command).some(segmentIsGitResetHard);
}

/** The active worker shell policy rules. */
export const WORKER_POLICY_RULES: readonly PolicyRule[] = [
	{
		id: "no-git-reset-hard",
		match: isGitResetHard,
		reason:
			"Blocked by worker policy (no-git-reset-hard): `git reset --hard` is not allowed in a worker. Stop and report to the owner.",
	},
];

/** Return the block reason for a shell command, or null when the command passes. */
export function matchShellPolicy(command: string): string | null {
	for (const rule of WORKER_POLICY_RULES) {
		if (rule.match(command)) return rule.reason;
	}
	return null;
}

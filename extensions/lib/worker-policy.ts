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

/** Caps recursive re-parsing of nested `-c` strings and command substitutions. */
const MAX_SHELL_DEPTH = 4;

const words = (list: string): ReadonlySet<string> => new Set(list ? list.split(" ") : []);

const SHELL_KEYWORDS = words("if then elif else while until do { !");
const SHELL_WRAPPERS = words("sh bash zsh dash");
const SHELL_FLAGS_WITH_ARG = words("-o +o --rcfile --init-file");

interface WrapperSpec {
	readonly flagsWithArg: ReadonlySet<string>;
	readonly positionalArgs?: number;
	readonly envAssignments?: boolean;
	readonly abortFlags?: ReadonlySet<string>;
}

const WRAPPERS = new Map<string, WrapperSpec>([
	[
		"env",
		{ flagsWithArg: words("-u --unset -C --chdir -S --split-string -P -a --argv0"), envAssignments: true },
	],
	["timeout", { flagsWithArg: words("-k --kill-after -s --signal"), positionalArgs: 1 }],
	[
		"xargs",
		{
			flagsWithArg: words(
				"-a --arg-file -d --delimiter -E -e --eof -I --replace -L --max-lines -n --max-args -P --max-procs -s --max-chars --process-slot-var",
			),
		},
	],
	// `command -v` and `-V` only inspect a command name without running it.
	["command", { flagsWithArg: words(""), abortFlags: words("-v -V") }],
	[
		"sudo",
		{
			flagsWithArg: words(
				"-u --user -g --group -h --host -p --prompt -C --close-from -r --role -t --type -T --command-timeout -U --other-user -D --chdir -R --chroot",
			),
			envAssignments: true,
		},
	],
	["nohup", { flagsWithArg: words("") }],
	["time", { flagsWithArg: words("-f --format -o --output") }],
	["nice", { flagsWithArg: words("-n --adjustment") }],
]);

/** Git global flags before the subcommand that consume the next argv token. */
const GIT_FLAGS_WITH_ARG = words("-C -c --git-dir --work-tree --namespace --super-prefix --config-env");

interface ParsedShell {
	readonly segments: string[][];
	readonly substitutions: string[];
}

function scanBacktick(
	command: string,
	start: number,
	inDoubleQuote: boolean,
): { content: string; end: number } | null {
	let content = "";
	for (let i = start + 1; i < command.length; i += 1) {
		const ch = command[i];
		if (ch === "\\" && i + 1 < command.length) {
			const next = command[i + 1];
			if (next === "\\" || next === "`" || next === "$" || (inDoubleQuote && next === '"')) {
				content += next;
				i += 1;
				continue;
			}
		}
		if (ch === "`") return { content, end: i };
		content += ch;
	}
	return null;
}

function readSubstitution(
	command: string,
	start: number,
	inDoubleQuote: boolean,
): { content: string; end: number } | null {
	if (command[start] === "`") return scanBacktick(command, start, inDoubleQuote);
	if (command[start] === "$" && command[start + 1] === "(") {
		const end = scanDollarParen(command, start);
		return end === -1 ? null : { content: command.slice(start + 2, end), end };
	}
	return null;
}

function scanDollarParen(command: string, dollarIndex: number): number {
	let depth = 1;
	let quote: "'" | '"' | null = null;
	for (let i = dollarIndex + 2; i < command.length; i += 1) {
		const ch = command[i];
		if (quote === "'") {
			if (ch === "'") quote = null;
			continue;
		}
		if (quote === '"') {
			if (ch === "\\") i += 1;
			else if (ch === '"') quote = null;
			else if (ch === "`" || (ch === "$" && command[i + 1] === "(")) {
				const sub = readSubstitution(command, i, true);
				if (!sub) return -1;
				i = sub.end;
			}
			continue;
		}
		if (ch === "\\") i += 1;
		else if (ch === "'" || ch === '"') quote = ch;
		else if (ch === "`") {
			const bt = scanBacktick(command, i, false);
			if (!bt) return -1;
			i = bt.end;
		} else if (ch === "(") depth += 1;
		else if (ch === ")") {
			depth -= 1;
			if (depth === 0) return i;
		}
	}
	return -1;
}

function parseShellCommands(command: string): ParsedShell {
	const segments: string[][] = [];
	const substitutions: string[] = [];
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
				} else current += ch;
			} else if (ch === '"') quote = null;
			else {
				const sub = readSubstitution(command, i, true);
				if (sub) {
					substitutions.push(sub.content);
					current += command.slice(i, sub.end + 1);
					i = sub.end;
				} else current += ch;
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
		const sub = readSubstitution(command, i, false);
		if (sub) {
			substitutions.push(sub.content);
			current += command.slice(i, sub.end + 1);
			hasToken = true;
			i = sub.end;
			continue;
		}
		if (ch === " " || ch === "\t" || ch === "\r") flushToken();
		else if (ch === "\n" || ch === ";" || ch === "(" || ch === ")") flushSegment();
		else if (ch === "&" || ch === "|") {
			if (command[i + 1] === ch) i += 1;
			flushSegment();
		} else {
			current += ch;
			hasToken = true;
		}
	}
	flushSegment();
	return { segments, substitutions };
}

/** Split a shell command line into simple command token lists. */
export function splitShellCommands(command: string): string[][] {
	return parseShellCommands(command).segments;
}

function binaryName(token: string): string {
	const base = (token.replace(/\\/g, "/").split("/").pop() ?? "").toLowerCase();
	return base.endsWith(".exe") ? base.slice(0, -4) : base;
}

function skipLeadingKeywords(tokens: readonly string[]): number {
	let i = 0;
	while (i < tokens.length && SHELL_KEYWORDS.has(tokens[i])) i += 1;
	return i;
}

function skipWrappers(tokens: readonly string[], start: number): number {
	let i = start;
	while (i < tokens.length) {
		if (ENV_ASSIGNMENT.test(tokens[i])) {
			i += 1;
			continue;
		}
		const spec = WRAPPERS.get(binaryName(tokens[i]));
		if (!spec) break;
		i += 1;
		while (i < tokens.length) {
			const token = tokens[i];
			if (token === "--") {
				i += 1;
				break;
			}
			if (spec.abortFlags?.has(token)) return tokens.length;
			if (spec.flagsWithArg.has(token)) i += 2;
			else if (token.startsWith("-")) i += 1;
			else break;
		}
		if (spec.positionalArgs) i += spec.positionalArgs;
		if (spec.envAssignments) {
			while (i < tokens.length && ENV_ASSIGNMENT.test(tokens[i])) i += 1;
		}
	}
	return i;
}

function extractShellCommandArg(tokens: readonly string[], start: number): string | null {
	let hasC = false;
	let i = start;
	while (i < tokens.length) {
		const token = tokens[i];
		if (token === "--") {
			i += 1;
			break;
		}
		if (SHELL_FLAGS_WITH_ARG.has(token)) i += 2;
		else if (token.startsWith("--")) i += 1;
		else if (token.startsWith("-") && token.length > 1) {
			if (token.includes("c")) hasC = true;
			i += 1;
		} else if (token.startsWith("+") && token.length > 1) i += 1;
		else break;
	}
	return hasC && i < tokens.length ? tokens[i] : null;
}

/** True when a single command token list invokes `git reset --hard`. */
function segmentIsGitResetHard(tokens: readonly string[], depth: number): boolean {
	let i = skipWrappers(tokens, skipLeadingKeywords(tokens));
	if (i >= tokens.length) return false;
	const binary = binaryName(tokens[i]);
	if (SHELL_WRAPPERS.has(binary)) {
		if (depth >= MAX_SHELL_DEPTH) return false;
		const inner = extractShellCommandArg(tokens, i + 1);
		return inner !== null && commandIsGitResetHard(inner, depth + 1);
	}
	if (binary !== "git") return false;
	i += 1;
	while (i < tokens.length) {
		const token = tokens[i];
		if (GIT_FLAGS_WITH_ARG.has(token)) i += 2;
		else if (token.startsWith("-")) i += 1;
		else break;
	}
	if (tokens[i] !== "reset") return false;
	for (i += 1; i < tokens.length; i += 1) {
		if (tokens[i] === "--") return false;
		if (tokens[i] === "--hard") return true;
	}
	return false;
}

function commandIsGitResetHard(command: string, depth: number): boolean {
	const { segments, substitutions } = parseShellCommands(command);
	if (segments.some((tokens) => segmentIsGitResetHard(tokens, depth))) return true;
	if (depth >= MAX_SHELL_DEPTH) return false;
	return substitutions.some((sub) => commandIsGitResetHard(sub, depth + 1));
}

/** True when any simple command in `command` runs `git reset --hard`. */
export function isGitResetHard(command: string): boolean {
	return commandIsGitResetHard(command, 0);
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

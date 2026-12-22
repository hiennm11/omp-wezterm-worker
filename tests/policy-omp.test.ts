/**
 * Tests for the OMP worker policy hook adapter and argv wiring.
 *
 * The adapter writes a self-contained hook file into the session directory of
 * an OMP worker. These tests load the real generated file as a module and
 * feed it `tool_call` events.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import type { Job } from "../extensions/lib/job.ts";
import { ompArgv } from "../extensions/lib/omp-argv.ts";
import { ompPolicyHookFile, writeOmpPolicyHook } from "../extensions/lib/policy-omp.ts";
import { matchShellPolicy } from "../extensions/lib/worker-policy.ts";

interface ToolCallEvent {
	toolName: string;
	input: Record<string, unknown>;
}

type ToolCallHandler = (
	event: ToolCallEvent,
) => Promise<{ block: true; reason: string } | undefined> | { block: true; reason: string } | undefined;

/** Load a generated hook file and return its registered `tool_call` handler. */
async function loadToolCallHandler(hookPath: string): Promise<ToolCallHandler> {
	const url = `${pathToFileURL(hookPath).href}?t=${Date.now()}-${Math.random()}`;
	const mod = (await import(url)) as {
		default: (pi: { on: (event: string, handler: ToolCallHandler) => void }) => void;
	};
	assert.equal(typeof mod.default, "function", "hook must export a default function");
	let registered: ToolCallHandler | null = null;
	mod.default({
		on(event, handler) {
			if (event === "tool_call") registered = handler;
		},
	});
	assert.ok(registered !== null, "hook must register a tool_call handler");
	return registered;
}

/** A minimal OMP job pointing at a session directory. */
function jobIn(sessionDir: string): Job {
	return {
		id: "wz-policy-1",
		label: "worker",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		thinking: null,
		advisor: false,
		status: "queued",
		paneId: null,
		tabId: null,
		windowId: null,
		placement: "split",
		sessionDir,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: false,
		createdAt: 0,
		startedAt: null,
		finishedAt: null,
		result: null,
		error: null,
		worktreeDirty: null,
		pendingStop: null,
		lastActivityAt: 0,
		currentTool: null,
		turns: 0,
		baselineTurns: 0,
		usageBaseline: null,
		steers: 0,
		lastTranscriptSize: 0,
		paneClosed: false,
		nativeUsage: null,
		nativeCycles: 0,
	} as Job;
}

function nestShC(inner: string, levels: number): string {
	let command = inner;
	for (let i = 0; i < levels; i += 1) {
		const escaped = command.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
		command = `sh -c "${escaped}"`;
	}
	return command;
}

function nestDollarParen(inner: string, levels: number): string {
	let command = inner;
	for (let i = 0; i < levels; i += 1) {
		command = `echo "$(${command})"`;
	}
	return command;
}

function nestBackticks(inner: string, levels: number): string {
	let command = inner;
	for (let i = 0; i < levels; i += 1) {
		const escaped = command.replace(/\\/g, "\\\\").replace(/`/g, "\\`");
		command = `echo \`${escaped}\``;
	}
	return command;
}

const PARITY_COMMANDS = [
	"git reset --hard",
	"git reset --hard origin/master",
	"git -C some/dir reset --hard",
	"git reset --mixed HEAD~1 && git reset --hard",
	"cd x && git reset --hard HEAD",
	"git reset -q --hard",
	"git reset --soft HEAD~1",
	"git reset --mixed",
	"git reset HEAD file.txt",
	"git status",
	'echo "git reset --hard"',
	'git log --grep="reset --hard"',
	"git reset -- --hard",
	"sh -c 'git reset --hard'",
	'bash -c "git reset --hard HEAD"',
	"bash -lc 'cd x && git reset --hard'",
	`sh -c "sh -c 'git reset --hard'"`,
	"zsh -c 'git reset --hard'",
	"dash -c 'git reset --hard'",
	"timeout 5 git reset --hard",
	"xargs git reset --hard",
	"env git reset --hard",
	"env -i FOO=1 git reset --hard",
	"command git reset --hard",
	"sudo git reset --hard",
	"nohup git reset --hard",
	"time git reset --hard",
	"sh -c 'git status'",
	'bash -c "echo git reset --hard"',
	"env FOO=1 git status",
	"timeout 5 git log",
	"xargs echo git reset --hard",
	"if true; then git reset --hard; fi",
	"for i in 1; do git reset --hard; done",
	"if false; then echo x; else git reset --hard; fi",
	"if false; then echo x; elif git reset --hard; then echo y; fi",
	"if git reset --hard; then echo x; fi",
	"while git reset --hard; do break; done",
	"until git reset --hard; do break; done",
	"{ git reset --hard; }",
	"! git reset --hard",
	"echo `git reset --hard`",
	'echo "`git reset --hard`"',
	'echo "$(git reset --hard)"',
	"nice git reset --hard",
	"nice -n 5 git reset --hard",
	"echo '`git reset --hard`'",
	"echo '$(git reset --hard)'",
	"echo then git reset --hard",
	'git commit -m "if x then git reset --hard"',
	"find . -name x {} git",
	nestShC("git reset --hard", 4),
	nestShC("git reset --hard", 5),
	nestDollarParen("git reset --hard", 4),
	nestDollarParen("git reset --hard", 5),
	nestBackticks("git reset --hard", 4),
	nestBackticks("git reset --hard", 5),
	'eval "git reset --hard"',
	'cmd /c "git reset --hard"',
	'powershell -Command "git reset --hard"',
];

test("writeOmpPolicyHook writes a self-contained file with no imports in the session directory", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-policy-omp-"));
	try {
		const file = writeOmpPolicyHook(dir);
		assert.equal(file, ompPolicyHookFile(dir));
		assert.ok(existsSync(file));
		const source = readFileSync(file, "utf8");
		assert.doesNotMatch(source, /\bimport\s+[\s\S]*?\bfrom\b/);
		assert.doesNotMatch(source, /\bimport\s*\(/);
		assert.doesNotMatch(source, /\brequire\s*\(/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loaded hook matches matchShellPolicy on every blocked and allowed bash command", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-policy-omp-"));
	try {
		const file = writeOmpPolicyHook(dir);
		const handler = await loadToolCallHandler(file);
		for (const command of PARITY_COMMANDS) {
			const expectedReason = matchShellPolicy(command);
			const result = await handler({ toolName: "bash", input: { command } });
			if (expectedReason === null) {
				assert.equal(result, undefined, `expected hook to allow: ${command}`);
			} else {
				assert.deepEqual(
					result,
					{ block: true, reason: expectedReason },
					`expected hook to block: ${command}`,
				);
			}
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loaded hook lets every non-bash tool call pass", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-policy-omp-"));
	try {
		const file = writeOmpPolicyHook(dir);
		const handler = await loadToolCallHandler(file);
		for (const toolName of ["read", "edit", "write", "grep", "wezterm_worker_report"]) {
			const result = await handler({
				toolName,
				input: { command: "git reset --hard" },
			});
			assert.equal(result, undefined, `expected ${toolName} to pass`);
		}
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("loaded hook fails open when an event is malformed or throws internally", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-policy-omp-"));
	try {
		const file = writeOmpPolicyHook(dir);
		const handler = await loadToolCallHandler(file);
		assert.equal(await handler(null as unknown as ToolCallEvent), undefined);
		assert.equal(await handler({ toolName: "bash", input: {} }), undefined);
		assert.equal(await handler({ toolName: "bash", input: { command: 42 } }), undefined);
		const explodingEvent = {
			toolName: "bash",
			get input(): Record<string, unknown> {
				throw new Error("boom");
			},
		};
		assert.equal(await handler(explodingEvent), undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ompArgv passes --hook when the policy hook file exists and omits it when absent", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-policy-omp-"));
	try {
		const job = jobIn(dir);
		assert.equal(ompArgv(job, null).includes("--hook"), false);

		const hookPath = writeOmpPolicyHook(dir);
		const spawnArgs = ompArgv(job, null);
		const at = spawnArgs.indexOf("--hook");
		assert.ok(at !== -1, `expected --hook in argv: ${spawnArgs.join(" ")}`);
		assert.equal(spawnArgs[at + 1], hookPath);

		const resumeArgs = ompArgv(job, join(dir, "session.jsonl"));
		const resumeAt = resumeArgs.indexOf("--hook");
		assert.ok(resumeAt !== -1, `expected --hook in resume argv: ${resumeArgs.join(" ")}`);
		assert.equal(resumeArgs[resumeAt + 1], hookPath);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

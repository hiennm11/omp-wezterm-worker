/**
 * Unit tests for the shared worker shell policy matcher.
 *
 * The matcher is a pure function of a shell command string. It returns a
 * block reason when a policy rule matches, and null otherwise.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { matchShellPolicy, WORKER_POLICY_RULES } from "../extensions/lib/worker-policy.ts";

const BLOCKED_COMMANDS = [
	"git reset --hard",
	"git reset --hard origin/master",
	"git -C some/dir reset --hard",
	"git reset --mixed HEAD~1 && git reset --hard",
	"cd x && git reset --hard HEAD",
	"git reset -q --hard",
	"git --git-dir=.git reset --hard",
	"git -c core.autocrlf=false reset --hard",
	"FOO=bar git reset --hard",
	"git status || git reset --hard",
	"git reset --hard; echo done",
	"sh -c 'git reset --hard'",
	'bash -c "git reset --hard HEAD"',
	"bash -lc 'cd x && git reset --hard'",
	`sh -c "sh -c 'git reset --hard'"`,
	"zsh -c 'git reset --hard'",
	"dash -c 'git reset --hard'",
	"timeout 5 git reset --hard",
	"timeout -s KILL 5 git reset --hard",
	"xargs git reset --hard",
	"xargs -0 -n 1 git reset --hard",
	"env git reset --hard",
	"env -i FOO=1 git reset --hard",
	"command git reset --hard",
	"sudo git reset --hard",
	"nohup git reset --hard",
	"time git reset --hard",
	"sudo -u root env -u HOME FOO=1 bash -lc 'git reset --hard'",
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
];

const ALLOWED_COMMANDS = [
	"git reset --soft HEAD~1",
	"git reset --mixed",
	"git reset HEAD file.txt",
	"git status",
	'echo "git reset --hard"',
	'git log --grep="reset --hard"',
	"git reset -- --hard",
	"sh -c 'git status'",
	'bash -c "echo git reset --hard"',
	"env FOO=1 git status",
	"timeout 5 git log",
	"xargs echo git reset --hard",
	"echo '`git reset --hard`'",
	"echo '$(git reset --hard)'",
	"echo then git reset --hard",
	'git commit -m "if x then git reset --hard"',
	"find . -name x {} git",
];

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

test("rule list starts with only the git reset --hard rule", () => {
	assert.equal(WORKER_POLICY_RULES.length, 1);
	assert.equal(WORKER_POLICY_RULES[0].id, "no-git-reset-hard");
});

for (const command of BLOCKED_COMMANDS) {
	test(`blocks: ${command}`, () => {
		const reason = matchShellPolicy(command);
		assert.ok(reason !== null, `expected block for: ${command}`);
		assert.match(reason, /stop/i);
		assert.match(reason, /report/i);
		assert.match(reason, /owner/i);
	});
}

for (const command of ALLOWED_COMMANDS) {
	test(`allows: ${command}`, () => {
		assert.equal(matchShellPolicy(command), null, `expected allow for: ${command}`);
	});
}

test("blocks nested sh -c at the depth limit of 4", () => {
	assert.notEqual(matchShellPolicy(nestShC("git reset --hard", 4)), null);
});

test("does not block nested sh -c above the depth limit of 4", () => {
	assert.equal(matchShellPolicy(nestShC("git reset --hard", 5)), null);
});

test("blocks nested double-quoted $() at the depth limit of 4", () => {
	assert.notEqual(matchShellPolicy(nestDollarParen("git reset --hard", 4)), null);
});

test("does not block nested double-quoted $() above the depth limit of 4", () => {
	assert.equal(matchShellPolicy(nestDollarParen("git reset --hard", 5)), null);
});

test("blocks nested backticks at the depth limit of 4", () => {
	assert.notEqual(matchShellPolicy(nestBackticks("git reset --hard", 4)), null);
});

test("does not block nested backticks above the depth limit of 4", () => {
	assert.equal(matchShellPolicy(nestBackticks("git reset --hard", 5)), null);
});

test("does not block git reset with --hard in a shell variable (known miss)", () => {
	assert.equal(matchShellPolicy("FLAG=--hard && git reset $FLAG"), null);
});

test("does not block git reset --hard inside eval (known miss)", () => {
	assert.equal(matchShellPolicy('eval "git reset --hard"'), null);
});

test("does not block git reset --hard inside cmd /c (known miss)", () => {
	assert.equal(matchShellPolicy('cmd /c "git reset --hard"'), null);
});

test("does not block git reset --hard inside powershell -Command (known miss)", () => {
	assert.equal(matchShellPolicy('powershell -Command "git reset --hard"'), null);
});

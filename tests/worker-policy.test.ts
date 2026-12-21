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
];

const ALLOWED_COMMANDS = [
	"git reset --soft HEAD~1",
	"git reset --mixed",
	"git reset HEAD file.txt",
	"git status",
	'echo "git reset --hard"',
	'git log --grep="reset --hard"',
	"git reset -- --hard",
];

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

test("does not block git reset --hard wrapped inside sh -c (known miss)", () => {
	assert.equal(matchShellPolicy('sh -c "git reset --hard"'), null);
});

test("does not block git reset with --hard in a shell variable (known miss)", () => {
	assert.equal(matchShellPolicy("FLAG=--hard && git reset $FLAG"), null);
});

/**
 * The evidence of the four points of ADR 0038.
 *
 * The payload files under `tests/fixtures/agy/` come from real runs of the
 * Antigravity CLI 1.5.20 in a Herdr 0.9.5 pane. The amendment of ADR 0038
 * names the file of every point.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/** The folder that holds the payload files of the evidence. */
const FIXTURES = join(import.meta.dirname, "fixtures", "agy");

/** One row of a payload file of the evidence. */
interface HookRow {
	event: string;
	payload: {
		hookEventName?: string;
		lastUserInput?: string;
		stepIdx?: number;
		error?: string;
		toolCall?: { id?: string; name?: string; args?: Record<string, unknown> };
	};
}

/** The rows of one payload file of the evidence. */
function rowsOf(name: string): HookRow[] {
	const text = readFileSync(join(FIXTURES, name), "utf8");
	return text
		.trim()
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as HookRow);
}

test("the payload of the PreToolUse hook names the call and its id", () => {
	const rows = rowsOf("events-tool-call.jsonl");
	const pre = rows.find((row) => row.event === "PreToolUse");
	assert.ok(pre, "the payload holds no PreToolUse hook");
	assert.equal(pre.payload.hookEventName, "PreToolUse");
	assert.equal(pre.payload.toolCall?.name, "mcp_weztermworker_wezterm_worker_report");
	assert.ok(pre.payload.toolCall?.id, "the payload holds no id of the call");
	assert.equal(typeof pre.payload.stepIdx, "number");
});

test("the payload of the PostToolUse hook names the same call", () => {
	const rows = rowsOf("events-tool-call.jsonl");
	const pre = rows.find((row) => row.event === "PreToolUse");
	const post = rows.find((row) => row.event === "PostToolUse");
	assert.ok(pre, "the payload holds no PreToolUse hook");
	assert.ok(post, "the payload holds no PostToolUse hook");
	assert.equal(post.payload.hookEventName, "PostToolUse");
	/* The field that links a row of the ledger to its settlement is the id
	   of the call. The id of the PreToolUse hook and the id of the
	   PostToolUse hook are the same. */
	assert.equal(post.payload.toolCall?.id, pre.payload.toolCall?.id);
	assert.equal(post.payload.stepIdx, pre.payload.stepIdx);
	assert.equal(post.payload.error, "");
});

test("the hook of the start of the session holds the text of the task", () => {
	const rows = rowsOf("events-tool-call.jsonl");
	const start = rows.find((row) => row.event === "SessionStart");
	assert.ok(start, "the payload holds no SessionStart hook");
	/* The hook of the start of the session holds the text of the first
	   turn. The text of the task arrived in the second turn, and the hook
	   of that turn holds it too. */
	assert.equal(start.payload.lastUserInput, "Say READY.");
	const invocation = rows.find(
		(row) => row.event === "PreInvocation" && /wezterm_worker_report/.test(row.payload.lastUserInput ?? ""),
	);
	assert.ok(invocation, "the payload holds no hook with the text of the task");
	assert.match(invocation.payload.lastUserInput ?? "", /wezterm_worker_report/);
});

test("the value allow of the PreToolUse hook leaves the prompt of the person", () => {
	const rows = rowsOf("events-permission-prompt.jsonl");
	const pre = rows.find((row) => row.event === "PreToolUse");
	assert.ok(pre, "the payload holds no PreToolUse hook");
	/* The hook answered the value allow and the program still asked the
	   person for the permission of the call. */
	assert.equal(pre.payload.toolCall?.name, "run_command");
});

test("the rule of the permissions of the session lets the call of the report tool run", () => {
	const rows = rowsOf("events-with-permissions.jsonl");
	const call = rows.find((row) => row.event === "PostToolUse");
	assert.ok(call, "the call of the report tool never settled");
	assert.equal(call.payload.toolCall?.name, "mcp_weztermworker_wezterm_worker_report");
});

test("the rule of the permissions of the session removes the prompt of the report tool", () => {
	const without = rowsOf("events-without-permissions.jsonl");
	const withRule = rowsOf("events-with-permissions.jsonl");
	const withoutCall = without.find((row) => row.event === "PreToolUse");
	const withCall = withRule.find((row) => row.event === "PostToolUse");
	assert.ok(withoutCall, "the payload without the rule holds no PreToolUse hook");
	assert.ok(withCall, "the payload with the rule holds no PostToolUse hook");
	assert.equal(withoutCall.payload.toolCall?.name, "mcp_weztermworker_wezterm_worker_report");
});

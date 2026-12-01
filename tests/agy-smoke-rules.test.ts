/**
 * The rules of the smoke test of the Antigravity CLI backend.
 *
 * Every rule here is a pure function of its arguments. The test checks the
 * rules without a pane, without a program and without a session.
 *
 * The rules protect the machine of the user:
 *
 * - the smoke closes only the panes that a tool of the smoke returned;
 * - the cleanup removes the fixture only when its name matches;
 * - a change of the home folder of the Antigravity CLI is a failure;
 * - the smoke never answers the trust dialog of the program.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hashOfDirectory, hashOfFile } from "../tooling/agy-smoke-home.ts";
import {
	fixtureMayBeRemoved,
	geminiHomeDifference,
	panesToClose,
	sendAllowed,
	trustDialogIn,
	trustedWorkspacesOf,
	weztermProgramPath,
} from "../tooling/agy-smoke-rules.ts";
import {
	channelToolCalls,
	conversationIdOf,
	conversationRestored,
	reportOf,
	runVerdict,
	toolCallsOf,
	toolNameEndsWith,
} from "../tooling/agy-smoke-rules-run.ts";

test("the smoke closes only the panes that a tool of the smoke returned", () => {
	const recorded = ["w2:p2", "w2:p3"];
	const before = ["w1:p1", "w2:p2"];
	const after = ["w1:p1"];
	const closed = panesToClose(recorded, before, after);
	assert.deepEqual(closed, ["w2:p2", "w2:p3"]);
	assert.equal(closed.includes("w1:p1"), false, "the smoke closed a pane that it never opened");
});

test("the difference of two pane lists never names a pane to close", () => {
	const before = ["w1:p1", "w1:p2"];
	const after = ["w1:p1"];
	const closed = panesToClose([], before, after);
	assert.deepEqual(closed, [], "the smoke closed a pane through the difference of two lists");
});

test("the cleanup removes the fixture only when its name matches", () => {
	const root = tmpdir();
	const matching = join(root, "agy-smoke-fixture-abc");
	const other = join(root, "some-other-folder");
	const sibling = join(root, "agy-smoke-fixture-abc-other");
	assert.equal(fixtureMayBeRemoved(matching, root, "agy-smoke-fixture-"), true);
	assert.equal(fixtureMayBeRemoved(other, root, "agy-smoke-fixture-"), false);
	assert.equal(fixtureMayBeRemoved(sibling, root, "agy-smoke-fixture-"), true);
	assert.equal(fixtureMayBeRemoved(root, root, "agy-smoke-fixture-"), false);
});

test("the cleanup never removes a folder outside the temporary folder", () => {
	const root = tmpdir();
	const outside = join(root, "agy-smoke-fixture-abc", "..", "..", "elsewhere");
	const wrongRoot = join(root, "agy-smoke-fixture-abc", "..", "..");
	assert.equal(fixtureMayBeRemoved(outside, root, "agy-smoke-fixture-"), false);
	assert.equal(fixtureMayBeRemoved(wrongRoot, root, "agy-smoke-fixture-"), false);
});

test("the cleanup never removes a folder whose name starts like the name of the smoke test", () => {
	const root = tmpdir();
	/* The prefix must match the whole first segment of the name. A folder
	   whose name starts with the prefix but holds more text is a different
	   folder, so the rule refuses it. */
	const other = join(root, "agy-smoke-fixture-abc", "run");
	assert.equal(fixtureMayBeRemoved(other, root, "agy-smoke-fixture-"), false);
});

test("a change of the home folder of the Antigravity CLI is a failure", () => {
	const same = geminiHomeDifference(
		{ configHash: "a", settingsHash: "b" },
		{ configHash: "a", settingsHash: "b" },
	);
	assert.equal(same.configChanged, false);
	assert.equal(same.settingsChanged, false);
	const changed = geminiHomeDifference(
		{ configHash: "a", settingsHash: "b" },
		{ configHash: "z", settingsHash: "b" },
	);
	assert.equal(changed.configChanged, true);
	assert.equal(changed.settingsChanged, false);
	const settingsChanged = geminiHomeDifference(
		{ configHash: "a", settingsHash: "b" },
		{ configHash: "a", settingsHash: "y" },
	);
	assert.equal(settingsChanged.settingsChanged, true);
});

test("the hash of a folder names a change of a file of that folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "agy-smoke-hash-"));
	try {
		writeFileSync(join(dir, "one.txt"), "one", "utf8");
		const before = hashOfDirectory(dir);
		writeFileSync(join(dir, "one.txt"), "two", "utf8");
		assert.notEqual(hashOfDirectory(dir), before, "the hash of the folder did not change");
		writeFileSync(join(dir, "one.txt"), "one", "utf8");
		assert.equal(hashOfDirectory(dir), before, "the hash of the folder changed for the same content");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the hash of a folder names a new file of that folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "agy-smoke-hash-"));
	try {
		writeFileSync(join(dir, "one.txt"), "one", "utf8");
		const before = hashOfDirectory(dir);
		writeFileSync(join(dir, "two.txt"), "two", "utf8");
		assert.notEqual(hashOfDirectory(dir), before, "the hash of the folder ignored the new file");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the hash of a folder names the name of a file of that folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "agy-smoke-hash-"));
	try {
		writeFileSync(join(dir, "one.txt"), "same", "utf8");
		const before = hashOfDirectory(dir);
		renameSync(join(dir, "one.txt"), join(dir, "two.txt"));
		assert.notEqual(hashOfDirectory(dir), before, "the hash of the folder ignored the name of the file");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the hash of a missing file names the absence of the file", () => {
	assert.equal(hashOfFile(join(tmpdir(), "agy-smoke-missing-file")), "missing");
});

test("the smoke detects the trust dialog of the program", () => {
	const text = [
		"Do you trust the contents of this project?",
		"",
		"> Yes, I trust this folder",
		"  No, exit",
	].join("\n");
	assert.equal(trustDialogIn(text), true);
	assert.equal(trustDialogIn("Generating..."), false);
});

test("the smoke never sends a key into a pane that waits at the trust dialog", () => {
	const dialog = "Do you trust the contents of this project?\n> Yes, I trust this folder";
	assert.equal(sendAllowed(dialog), false);
	assert.equal(sendAllowed("Generating..."), true);
});

test("the smoke reads the trusted workspaces of the user", () => {
	const text = JSON.stringify({ trustedWorkspaces: ["C:\\Users\\Admin"] });
	assert.deepEqual(trustedWorkspacesOf(text), ["C:\\Users\\Admin"]);
	assert.deepEqual(trustedWorkspacesOf("not json"), []);
	assert.deepEqual(trustedWorkspacesOf(JSON.stringify({ trustedWorkspaces: "one" })), []);
});

test("the WezTerm steps run only when the program of WezTerm exists", () => {
	const path = "C:\\Program Files\\WezTerm\\wezterm.exe";
	assert.equal(
		weztermProgramPath(() => true),
		path,
	);
	assert.equal(
		weztermProgramPath(() => false),
		null,
	);
});

test("the report of a run is read from the lines of its report file", () => {
	const text = [
		JSON.stringify({ runId: "wz-a-1", cycleId: "cycle-1", state: "completed", result: "SMOKE-OK" }),
		JSON.stringify({ runId: "wz-b-2", cycleId: "cycle-2", state: "completed", result: "OTHER" }),
	].join("\n");
	const report = reportOf(text, "wz-a-1");
	assert.equal(report?.cycleId, "cycle-1");
	assert.equal(report?.result, "SMOKE-OK");
	assert.equal(reportOf(text, "wz-c-3"), null);
});

test("the name of a tool of the MCP server ends with the name of the tool", () => {
	assert.equal(toolNameEndsWith("mcp_weztermworker_wezterm_worker_report", "wezterm_worker_report"), true);
	assert.equal(
		toolNameEndsWith("mcp_weztermworker_wezterm_worker_report", "wezterm_worker_note_to_main"),
		false,
	);
	assert.equal(toolNameEndsWith("run_command", "wezterm_worker_report"), false);
});

test("the observations name the tools that the client of the program called", () => {
	const observations = [
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c1", name: "mcp_weztermworker_wezterm_worker_report" } },
		},
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c2", name: "mcp_weztermworker_wezterm_worker_note_to_main" } },
		},
		{
			source: "agy.posttooluse",
			payload: { toolCall: { id: "c1", name: "mcp_weztermworker_wezterm_worker_report" } },
		},
	];
	assert.deepEqual(toolCallsOf(observations, "wezterm_worker_report"), ["c1"]);
	assert.deepEqual(toolCallsOf(observations, "wezterm_worker_note_to_main"), ["c2"]);
	assert.deepEqual(toolCallsOf(observations, "wezterm_worker_propose_fact"), []);
});

test("the channel tools and the fact tool appear in the calls of the client", () => {
	const observations = [
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c1", name: "mcp_weztermworker_wezterm_worker_note_to_main" } },
		},
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c2", name: "mcp_weztermworker_wezterm_worker_notes_from_main" } },
		},
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c3", name: "mcp_weztermworker_wezterm_worker_propose_fact" } },
		},
	];
	const called = channelToolCalls(observations);
	assert.equal(called.includes("wezterm_worker_note_to_main"), true);
	assert.equal(called.includes("wezterm_worker_notes_from_main"), true);
	assert.equal(called.includes("wezterm_worker_propose_fact"), true);
});

test("a tool that the client never called stays out of the list", () => {
	const observations = [
		{
			source: "agy.pretooluse",
			payload: { toolCall: { id: "c1", name: "mcp_weztermworker_wezterm_worker_note_to_main" } },
		},
	];
	const called = channelToolCalls(observations);
	assert.deepEqual(called, ["wezterm_worker_note_to_main"]);
	assert.equal(called.includes("wezterm_worker_propose_fact"), false);
	assert.equal(called.includes("wezterm_worker_notes_from_main"), false);
});

test("the id of the conversation comes from a hook of the session", () => {
	const observations = [
		{ source: "agy.sessionstart", payload: { conversationId: "conv-1" } },
		{ source: "agy.stop", payload: { conversationId: "conv-1" } },
	];
	assert.equal(conversationIdOf(observations), "conv-1");
	assert.equal(conversationRestored(observations, "conv-1"), false);
});

test("the program fires no hook of the start when it resumes a conversation", () => {
	const observations = [{ source: "agy.preinvocation", payload: { conversationId: "conv-1" } }];
	assert.equal(conversationIdOf(observations), "conv-1");
	assert.equal(conversationRestored(observations, "conv-1"), true);
	assert.equal(conversationRestored(observations, "conv-2"), false);
});

test("an observation of another backend names no conversation", () => {
	const observations = [{ source: "claude.prompt.submit", payload: { conversationId: "conv-1" } }];
	assert.equal(conversationIdOf(observations), null);
	assert.equal(conversationRestored(observations, "conv-1"), false);
});

test("the verdict of the run fails when a step failed", () => {
	const verdict = runVerdict([
		{ outcome: "pass", what: "one", evidence: "ok" },
		{ outcome: "fail", what: "two", evidence: "no" },
	]);
	assert.equal(verdict.code, 1);
	assert.match(verdict.reason ?? "", /two/);
});

test("the verdict of the run fails when a step could not run", () => {
	const verdict = runVerdict([
		{ outcome: "pass", what: "one", evidence: "ok" },
		{ outcome: "not-run", what: "two", evidence: "no pane" },
	]);
	assert.equal(verdict.code, 1);
	assert.match(verdict.reason ?? "", /two/);
});

test("the verdict of the run fails when a step stopped", () => {
	const verdict = runVerdict([
		{ outcome: "pass", what: "one", evidence: "ok" },
		{ outcome: "stopped", what: "three", evidence: "the trust dialog waits" },
	]);
	assert.equal(verdict.code, 1);
	assert.match(verdict.reason ?? "", /three/);
});

test("the verdict of the run gives zero when every step passed", () => {
	const verdict = runVerdict([{ outcome: "pass", what: "one", evidence: "ok" }]);
	assert.equal(verdict.code, 0);
	assert.equal(verdict.reason, null);
});

test("the fixture of the smoke sits under the temporary folder", () => {
	const dir = mkdtempSync(join(tmpdir(), "agy-smoke-fixture-"));
	try {
		assert.equal(fixtureMayBeRemoved(dir, tmpdir(), "agy-smoke-fixture-"), true);
		mkdirSync(join(dir, "run"), { recursive: true });
		assert.equal(fixtureMayBeRemoved(join(dir, "run"), tmpdir(), "agy-smoke-fixture-"), false);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

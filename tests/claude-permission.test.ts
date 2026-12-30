/**
 * Pure parser and key mapping tests for Claude Code Bash permission boxes.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { claudeKeyForDecision, parseClaudeBashPermissionBox } from "../extensions/lib/claude-permission.ts";
import { permissionCommandsMatch } from "../extensions/lib/permission-answer.ts";

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/claude/${name}`, import.meta.url), "utf8");
}

const THREE_ROW_BOX = [
	"────────────────────────────────────────────────────────────",
	" Bash command",
	" Run echo probe",
	"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
	" echo probe",
	"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and don't ask again for echo commands in this repo",
	"   3. No",
	" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
].join("\n");

const RUN_SHELL_WRAPPED = [
	" Run shell command",
	"╌╌╌╌╌╌╌╌╌╌╌╌",
	" │ cd /d/work; node",
	" │  --flag C:/Use",
	" │ rs/Admin/a.mjs",
	"╌╌╌╌╌╌╌╌╌╌╌╌",
	" │ Hook PreToolUse:Bash requires confirmation for this command:",
	" │ <reason> [settings]",
	" settings.json to update hooks",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. No",
	" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
].join("\n");

test("parses real captured Claude Code Bash boxes: short, long wrapped and multiline", () => {
	const shortBox = parseClaudeBashPermissionBox(fixture("bash-permission-short.txt"));
	assert.ok(shortBox, "short box should parse");
	assert.equal(permissionCommandsMatch(shortBox.command, "echo probe"), true);
	assert.equal(shortBox.yesKey, "1");
	assert.equal(shortBox.noKey, "2");

	const longBox = parseClaudeBashPermissionBox(fixture("bash-permission-long-wrapped.txt"));
	assert.ok(longBox, "long wrapped box should parse");
	assert.equal(
		permissionCommandsMatch(
			longBox.command,
			"echo probe-alpha-beta-gamma-delta-epsilon-zeta-eta-theta-iota-kappa-lambda-mu-nu-xi-omicron-pi-rho-sigma-tau-upsilon-phi-chi-psi-omega",
		),
		true,
	);
	assert.equal(longBox.yesKey, "1");
	assert.equal(longBox.noKey, "2");

	const multiBox = parseClaudeBashPermissionBox(fixture("bash-permission-multiline.txt"));
	assert.ok(multiBox, "multiline box should parse");
	assert.equal(
		permissionCommandsMatch(
			multiBox.command,
			"echo probe-line-one\necho probe-line-two\necho probe-line-three",
		),
		true,
	);
	assert.equal(multiBox.yesKey, "1");
	assert.equal(multiBox.noKey, "2");
});

test("parses Run shell command variant wrapped inside a word", () => {
	const box = parseClaudeBashPermissionBox(RUN_SHELL_WRAPPED);
	assert.ok(box);
	assert.equal(permissionCommandsMatch(box.command, "cd /d/work; node --flag C:/Users/Admin/a.mjs"), true);
	assert.equal(box.yesKey, "1");
	assert.equal(box.noKey, "2");
});

test("three-row box maps allow_once to Yes and deny to No and never selects the permanent rule", () => {
	const box = parseClaudeBashPermissionBox(THREE_ROW_BOX);
	assert.ok(box);
	assert.equal(box.yesKey, "1");
	assert.equal(box.noKey, "3");
	assert.deepEqual(claudeKeyForDecision(box, "allow_once"), { ok: true, key: "1" });
	assert.deepEqual(claudeKeyForDecision(box, "deny"), { ok: true, key: "3" });
});

test("refuses when exact Yes or exact No row is absent", () => {
	const noExactYes = THREE_ROW_BOX.replace(" ❯ 1. Yes\n", "");
	const box = parseClaudeBashPermissionBox(noExactYes);
	assert.ok(box);
	assert.equal(box.yesKey, null);
	assert.equal(box.noKey, "3");
	assert.equal(claudeKeyForDecision(box, "allow_once").ok, false);
	assert.deepEqual(claudeKeyForDecision(box, "deny"), { ok: true, key: "3" });

	const noExactNo = THREE_ROW_BOX.replace("   3. No\n", "");
	const box2 = parseClaudeBashPermissionBox(noExactNo);
	assert.ok(box2);
	assert.equal(box2.noKey, null);
	assert.equal(claudeKeyForDecision(box2, "deny").ok, false);
});

test("reads only the last open box and ignores older boxes above it", () => {
	const twoBoxes = [
		THREE_ROW_BOX.replace("\n echo probe\n", "\n echo old-command\n"),
		"● Running 1 shell command…",
		THREE_ROW_BOX.replace("\n echo probe\n", "\n echo new-command\n"),
	].join("\n");
	const box = parseClaudeBashPermissionBox(twoBoxes);
	assert.ok(box);
	assert.equal(permissionCommandsMatch(box.command, "echo new-command"), true);
});

test("returns null for a closed box or a box quoted in output", () => {
	const closed = `${THREE_ROW_BOX}\n❯ \n  bypass permissions on`;
	assert.equal(parseClaudeBashPermissionBox(closed), null);

	const quoted = [
		"● Output from command:",
		"  ⎿  Bash command",
		"     ╌╌╌╌╌╌╌╌╌╌╌╌",
		"     echo quoted",
		"     ╌╌╌╌╌╌╌╌╌╌╌╌",
		"     Do you want to proceed?",
		"     ❯ 1. Yes",
		"       2. No",
		"     tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
	].join("\n");
	assert.equal(parseClaudeBashPermissionBox(quoted), null);
});

test("returns null when a mark shows that the pane cut or hid part of the command", () => {
	const ellipsis = THREE_ROW_BOX.replace("\n echo probe\n", "\n │ echo part-one\n │ … (+12 lines)\n");
	assert.equal(parseClaudeBashPermissionBox(ellipsis), null);

	const dots = THREE_ROW_BOX.replace("\n echo probe\n", "\n │ echo part-one...\n");
	assert.equal(parseClaudeBashPermissionBox(dots), null);

	const expandHint = THREE_ROW_BOX.replace(
		" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
		" ctrl+o to expand · esc to cancel",
	);
	assert.equal(parseClaudeBashPermissionBox(expandHint), null);
});

test("returns null for AskUserQuestion dialog and file edit boxes", () => {
	const questionDialog = [
		"────────────────────────────────────────────────────────────",
		" ☐ Privacy",
		"Do you approve the read of the file .env?",
		"❯ 1. Yes, approve once",
		"  2. No, deny",
		"Enter to select · ↑/↓ to navigate · Esc to cancel",
	].join("\n");
	assert.equal(parseClaudeBashPermissionBox(questionDialog), null);

	const fileEditBox = [
		"────────────────────────────────────────────────────────────",
		" Edit file",
		" src/app.ts",
		"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
		" +console.log('hi')",
		"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
		" Do you want to proceed?",
		" ❯ 1. Yes",
		"   2. No",
		" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
	].join("\n");
	assert.equal(parseClaudeBashPermissionBox(fileEditBox), null);
});

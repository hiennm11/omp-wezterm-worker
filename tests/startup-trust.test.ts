/**
 * Pure rules for trusting a worker folder and choosing keys for startup dialogs.
 *
 * The folder rule allows normal repositories and worktrees, and refuses the
 * home folder, every parent of the home folder, every drive root, junctions
 * or `..` paths that resolve there, and any file system error.
 *
 * The row choice answers only allowed folder-trust and add-directory dialogs.
 * It never selects a home-folder row and gives nothing for an unknown dialog,
 * a permission box or an MCP prompt.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { formatStartupBlock, startupBlockReason } from "../extensions/lib/startup-block.ts";
import { chooseStartupDialogKey, isTrustableFolder } from "../extensions/lib/startup-trust.ts";

const CLAUDE_TRUST_V21 = [
	"────────────────────────────────────────────────────────────",
	" Accessing workspace:",
	"",
	" D:\\repos\\my-project",
	"",
	" Quick safety check: Is this a project you created or one you trust?",
	" Trusting this folder loads .mcp.json here or above (MCP servers).",
	"",
	" ❯ No, exit",
	"   Yes, I trust this folder and its repository",
	"",
	" enter to confirm · esc to cancel",
].join("\n");

const CLAUDE_TRUST_HOME_ROW = [
	"────────────────────────────────────────────────────────────",
	" Accessing workspace:",
	"",
	" C:\\Users\\Admin\\some-folder",
	"",
	" Quick safety check: Is this a project you created or one you trust?",
	"",
	" ❯ No, exit",
	"   Yes, I trust this repository and my home folder",
	"",
	" enter to confirm · esc to cancel",
].join("\n");

const CLAUDE_TRUST_REPO_HOLDS_HOME = [
	"────────────────────────────────────────────────────────────",
	" Accessing workspace:",
	"",
	" C:\\Users\\Admin\\AppData\\Local\\Temp\\scratch",
	"",
	" This folder is part of the repository at:",
	" C:/",
	" This repository holds your home folder. Saying yes trusts every folder in it.",
	"",
	" ❯ No, exit",
	"   Yes, I trust this folder and its repository",
	"",
	" enter to confirm · esc to cancel",
].join("\n");

const CLAUDE_ADD_DIR = [
	"Adding a new directory:",
	"C:\\Users\\Admin\\.omp\\agent\\wezterm-workers\\sessions\\wz-1",
	"This session hasn't worked here before. Is this a directory you created or one you trust?",
	"❯ No, start without it",
	"  Yes, add it",
	"enter to confirm · esc to exit",
].join("\n");

const AGY_TRUST = [
	"Accessing workspace:",
	"",
	"C:\\Users\\Admin\\AppData\\Local\\Temp\\repo",
	"",
	"Do you trust the contents of this project?",
	"",
	"Antigravity CLI requires permission to read, edit, and execute files here.",
	"",
	"> Yes, I trust this folder",
	"  No, exit",
	"",
	"  ↑/↓ Navigate · enter Confirm",
].join("\n");

test("folder rule allows a normal repository and a worktree", () => {
	const root = mkdtempSync(join(tmpdir(), "wt-folder-rule-"));
	const fakeHome = join(root, "Users", "Alice");
	const repo = join(root, "repos", "demo");
	const worktree = join(fakeHome, ".omp", "agent", "worktrees", "wz-1");
	mkdirSync(fakeHome, { recursive: true });
	mkdirSync(repo, { recursive: true });
	mkdirSync(worktree, { recursive: true });
	try {
		assert.equal(isTrustableFolder(repo, { home: fakeHome }), true);
		assert.equal(isTrustableFolder(worktree, { home: fakeHome }), true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("folder rule refuses home folder, parents of home, and drive roots", () => {
	const realpath = (p: string) => p;
	const win = { home: "C:\\Users\\Admin", realpath, platform: "win32" as const };
	assert.equal(isTrustableFolder("C:\\Users\\Admin", win), false);
	assert.equal(isTrustableFolder("C:\\Users\\Admin\\", win), false);
	assert.equal(isTrustableFolder("C:\\Users", win), false);
	assert.equal(isTrustableFolder("C:\\", win), false);
	assert.equal(isTrustableFolder("D:\\", win), false);
	assert.equal(isTrustableFolder("D:\\repos\\project", win), true);
	assert.equal(isTrustableFolder("C:\\Users\\Admin2", win), true);

	const nix = { home: "/home/alice", realpath, platform: "linux" as const };
	assert.equal(isTrustableFolder("/home/alice", nix), false);
	assert.equal(isTrustableFolder("/home", nix), false);
	assert.equal(isTrustableFolder("/", nix), false);
	assert.equal(isTrustableFolder("/home/alice/repo", nix), true);
});

test("folder rule refuses a junction and a .. path leading to the home folder", () => {
	const root = mkdtempSync(join(tmpdir(), "wt-folder-link-"));
	const fakeHome = join(root, "Users", "Alice");
	const sub = join(fakeHome, "sub");
	const linkToHome = join(root, "link-to-home");
	const linkToParent = join(root, "link-to-users");
	const repo = join(root, "repo");
	const linkToRepo = join(root, "link-to-repo");
	mkdirSync(sub, { recursive: true });
	mkdirSync(repo, { recursive: true });
	const linkType = process.platform === "win32" ? "junction" : "dir";
	symlinkSync(fakeHome, linkToHome, linkType);
	symlinkSync(join(root, "Users"), linkToParent, linkType);
	symlinkSync(repo, linkToRepo, linkType);
	try {
		assert.equal(isTrustableFolder(linkToHome, { home: fakeHome }), false);
		assert.equal(isTrustableFolder(linkToParent, { home: fakeHome }), false);
		assert.equal(isTrustableFolder(join(sub, ".."), { home: fakeHome }), false);
		assert.equal(isTrustableFolder(join(fakeHome, ".."), { home: fakeHome }), false);
		assert.equal(isTrustableFolder(linkToRepo, { home: fakeHome }), true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("folder rule ignores letter case on Windows and refuses on fs errors", () => {
	const win = {
		home: "C:\\Users\\Admin",
		realpath: (p: string) => p,
		platform: "win32" as const,
	};
	assert.equal(isTrustableFolder("c:\\users\\admin", win), false);
	assert.equal(isTrustableFolder("C:\\USERS\\ADMIN", win), false);
	assert.equal(isTrustableFolder("c:\\USERS", win), false);
	assert.equal(isTrustableFolder("d:\\", win), false);

	const failing = {
		home: "C:\\Users\\Admin",
		realpath: () => {
			throw new Error("ENOENT");
		},
		platform: "win32" as const,
	};
	assert.equal(isTrustableFolder("D:\\repos\\missing", failing), false);
	assert.equal(isTrustableFolder("", win), false);
});

test("row choice moves to and confirms Claude trust and add-directory dialogs", () => {
	assert.equal(chooseStartupDialogKey(CLAUDE_TRUST_V21), "down");
	const markedTrust = CLAUDE_TRUST_V21.replace(
		" ❯ No, exit\n   Yes, I trust this folder and its repository",
		"   No, exit\n ❯ Yes, I trust this folder and its repository",
	);
	assert.equal(chooseStartupDialogKey(markedTrust), "enter");

	const repoOnly = CLAUDE_TRUST_V21.replace(
		"Yes, I trust this folder and its repository",
		"Yes, I trust this repository",
	);
	assert.equal(chooseStartupDialogKey(repoOnly), "down");

	assert.equal(chooseStartupDialogKey(CLAUDE_ADD_DIR), "down");
	const markedAdd = CLAUDE_ADD_DIR.replace(
		"❯ No, start without it\n  Yes, add it",
		"  No, start without it\n❯ Yes, add it",
	);
	assert.equal(chooseStartupDialogKey(markedAdd), "enter");

	assert.equal(chooseStartupDialogKey(AGY_TRUST), "enter");
	const agyCursorOnNo = AGY_TRUST.replace(
		"> Yes, I trust this folder\n  No, exit",
		"  Yes, I trust this folder\n> No, exit",
	);
	assert.equal(chooseStartupDialogKey(agyCursorOnNo), "up");
});

test("row choice never selects a home folder row or home-holding repository", () => {
	assert.equal(chooseStartupDialogKey(CLAUDE_TRUST_HOME_ROW), null);
	const markedHome = CLAUDE_TRUST_HOME_ROW.replace(
		" ❯ No, exit\n   Yes, I trust this repository and my home folder",
		"   No, exit\n ❯ Yes, I trust this repository and my home folder",
	);
	assert.equal(chooseStartupDialogKey(markedHome), null);
	assert.equal(chooseStartupDialogKey(CLAUDE_TRUST_REPO_HOLDS_HOME), null);
});

test("row choice gives nothing for unknown dialogs, permission boxes, MCP prompts, or old scrollback", () => {
	const mcpPrompt = [
		"New MCP servers found in .mcp.json:",
		"❯ 1. Use this and all future MCP servers",
		"  2. Use this MCP server",
		"  3. Continue without these MCP servers",
	].join("\n");
	assert.equal(chooseStartupDialogKey(mcpPrompt), null);

	const agyPermBox = [
		"Requesting permission for:",
		"   npm test",
		"Run this command?",
		"> 1. Allow once",
		"  4. Deny",
	].join("\n");
	assert.equal(chooseStartupDialogKey(agyPermBox), null);

	const agyFilePerm = ["Allow creation of this file?", "> 1. Allow once", "  2. Deny"].join("\n");
	assert.equal(chooseStartupDialogKey(agyFilePerm), null);

	const claudePermBox = [
		"Bash command",
		"  rm -rf build",
		"Do you want to proceed?",
		"❯ 1. Yes",
		"  2. No",
	].join("\n");
	assert.equal(chooseStartupDialogKey(claudePermBox), null);

	const askBox = ["Ask · Color", "❯ 1. Red", "  2. Blue", "enter to select · esc to cancel"].join("\n");
	assert.equal(chooseStartupDialogKey(askBox), null);

	assert.equal(chooseStartupDialogKey("❯ No, start without it\n  Yes, add it"), null);
	assert.equal(chooseStartupDialogKey("bypass permissions on\n❯ "), null);

	const oldTrustThenMcp = `${CLAUDE_TRUST_V21}\n${mcpPrompt}`;
	assert.equal(chooseStartupDialogKey(oldTrustThenMcp), null);

	assert.equal(chooseStartupDialogKey(CLAUDE_TRUST_V21, { trust: false }), null);
	assert.equal(chooseStartupDialogKey(CLAUDE_ADD_DIR, { addDirectory: false }), null);
});

test("startupBlockReason matches new trust dialog wording and formatStartupBlock names the backend", () => {
	assert.equal(startupBlockReason(null, 1000, 62_000, CLAUDE_TRUST_HOME_ROW), "trust_dialog");
	assert.equal(startupBlockReason(null, 1000, 62_000, AGY_TRUST), "trust_dialog");
	assert.match(
		formatStartupBlock(JSON.stringify({ reason: "trust_dialog", backend: "agy" })),
		/Antigravity CLI/,
	);
	assert.doesNotMatch(
		formatStartupBlock(JSON.stringify({ reason: "trust_dialog", backend: "agy" })),
		/Claude Code/,
	);
	assert.match(
		formatStartupBlock(JSON.stringify({ reason: "trust_dialog", backend: "claude" })),
		/Claude Code/,
	);
});

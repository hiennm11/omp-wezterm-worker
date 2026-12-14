/**
 * Dialog stall detection using Herdr `blocked` state, legacy footer fallback,
 * dialog payload classification, OMP backend support, and activity resolution.
 *
 * Every pane fixture is copied verbatim from `docs/evidence/dialog-capture.md`.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import {
	checkDialogStall,
	checkOmpDialogStall,
	DIALOG_STALL_MS,
	type DialogWatchState,
	dialogKind,
	dialogStallTail,
} from "../extensions/lib/dialog-stall.ts";
import { formatWake } from "../extensions/lib/event-wake.ts";
import { eventsOfRun, pendingEvents, readHandling } from "../extensions/lib/events.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";

/** Case 0, baseline (OMP) from docs/evidence/dialog-capture.md. */
const CASE_0_OMP_BASELINE = [
	" Reply with the word OK.",
	"",
	"",
	" OK",
	"",
	" 10.0s · 18K tok · <$0.01 this turn",
	"",
	" 2026-12-14 14:37:39  Δ 10.0s  ⤵ 18K  ⤴ 3  💾 640  ⏱ 8.5s  ⚡ 0.4/s",
	"",
	" π > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────────┃────────────────1M─",
	"╰─",
].join("\n");

/** Case A, question box of OMP from docs/evidence/dialog-capture.md. */
const CASE_A_OMP_QUESTION = [
	"╭─ Ask ───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
	"│ Color                                                                                                               │",
	"│ ❯ ◉ Red                                                                                                             │",
	"│   ○ Blue                                                                                                            │",
	"│   ○ Other: type your own                                                                                            │",
	"│                                                                                                                     │",
	"│   Submit                                                                                                            │",
	"╰─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯",
	"",
	"  ⎋ Asking color choice",
	" ❓ 15s > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────┃───────────────1M─",
	"╰─",
].join("\n");

/** Case D, free text of OMP from docs/evidence/dialog-capture.md. */
const CASE_D_OMP_FREE_TEXT = [
	"╭─ Ask ───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮",
	"│ What is your first name?                                                                                            │",
	"│ ❯ First name *                                                                                                      │",
	"│   │                                                                                                                 │",
	"│                                                                                                                     │",
	"│   Submit                                                                                                            │",
	"╰─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯",
	"",
	"  ⎋ Asking for first name",
	" ❓ 14s > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────┃───────────────1M─",
	"╰─",
].join("\n");

/** Case B, trust dialog of Claude Code from docs/evidence/dialog-capture.md. */
const CASE_B_CLAUDE_TRUST = [
	"───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
	" Accessing workspace:",
	"",
	" C:\\Users\\Admin\\AppData\\Local\\Temp\\dialog-cap-scratch\\trustdir6",
	"",
	" Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source",
	" project, or work from your team). If not, take a moment to review what's in this folder first.",
	"",
	" Claude Code'll be able to read, edit, and execute files here.",
	"",
	" Trusting this folder loads .mcp.json here or above (MCP servers).",
	" Security guide",
	"",
	" This folder is part of the repository at:",
	" C:/",
	" This repository holds your home folder. Saying yes trusts every folder in it, including anything added later, but not",
	" other repositories. This repository's settings can run commands.",
	"",
	" ❯ No, exit",
	"   Yes, I trust this folder and its repository",
	"",
	" enter to confirm · esc to cancel",
].join("\n");

/** Case C, question box of Claude Code from docs/evidence/dialog-capture.md. */
const CASE_C_CLAUDE_QUESTION = [
	"───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────",
	"  Ask · Color",
	"",
	"  Which do you choose: red or blue?",
	"  ❯ 1. Red",
	"       Choose red",
	"    2. Blue",
	"       Choose blue",
	"    3. Type something else",
	"",
	"  ↑/↓ to navigate · enter to select · esc to cancel",
].join("\n");

function makeJob(
	stateDir: string,
	backend: "omp" | "claude" | "agy",
	runtime: "herdr" | "wezterm" = "herdr",
): Job {
	return {
		id: "wz-dlg2",
		label: `${backend}-dialog`,
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		placement: "split",
		backend,
		sessionDir: join(stateDir, "wz-dlg2"),
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(1_000_000),
		status: "running",
		paneId: "w1:p5",
		runtime,
	};
}

function agentReply(agent: string, status: string): string {
	return JSON.stringify({
		id: "cli:agent:get",
		result: { agent: { agent, agent_status: status, pane_id: "w1:p5" } },
		type: "agent_info",
	});
}

test("dialogStallTail decides from blocked state after 60s, keeps idle+footer fallback, and blocks working", () => {
	assert.equal(DIALOG_STALL_MS, 60_000);

	// Early read (< 60s) never triggers even when blocked.
	assert.equal(dialogStallTail(100_000, 159_999, "blocked", CASE_A_OMP_QUESTION), null);
	// Working never triggers even with question box text.
	assert.equal(dialogStallTail(100_000, 160_000, "working", CASE_C_CLAUDE_QUESTION), null);
	assert.equal(dialogStallTail(100_000, 160_000, "working", CASE_A_OMP_QUESTION), null);

	// Blocked triggers for every measured dialog and even with empty pane text.
	assert.notEqual(dialogStallTail(100_000, 160_000, "blocked", CASE_A_OMP_QUESTION), null);
	assert.notEqual(dialogStallTail(100_000, 160_000, "blocked", CASE_D_OMP_FREE_TEXT), null);
	assert.notEqual(dialogStallTail(100_000, 160_000, "blocked", CASE_B_CLAUDE_TRUST), null);
	assert.notEqual(dialogStallTail(100_000, 160_000, "blocked", CASE_C_CLAUDE_QUESTION), null);
	assert.equal(dialogStallTail(100_000, 160_000, "blocked", ""), "");

	// Idle triggers only with Claude question-box footer, never on baseline or trust dialog.
	assert.notEqual(dialogStallTail(100_000, 160_000, "idle", CASE_C_CLAUDE_QUESTION), null);
	assert.equal(dialogStallTail(100_000, 160_000, "idle", CASE_0_OMP_BASELINE), null);
	assert.equal(dialogStallTail(100_000, 160_000, "idle", CASE_B_CLAUDE_TRUST), null);
});

test("dialogKind classifies claude_question, omp_ask, and blocked without changing the decision", () => {
	assert.equal(dialogKind(CASE_C_CLAUDE_QUESTION), "claude_question");
	assert.equal(dialogKind(CASE_A_OMP_QUESTION), "omp_ask");
	assert.equal(dialogKind(CASE_D_OMP_FREE_TEXT), "omp_ask");
	assert.equal(dialogKind(CASE_B_CLAUDE_TRUST), "blocked");
	assert.equal(dialogKind(""), "blocked");
});

test("checkDialogStall raises dialog_stall with empty tail when pane read fails and blocked is reported", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-dlg-fail-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-owner";
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	rt.herdr = async (args: string[]) => {
		if (args[0] === "agent" && args[1] === "get") {
			return { code: 0, stdout: agentReply("claude", "blocked"), stderr: "" };
		}
		if (args[0] === "pane" && args[1] === "read") {
			return { code: 1, stdout: "", stderr: "pane read failed" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	try {
		const state = createClaudeRunState("wz-dlg2");
		state.sessionId = "claude-sess-2";
		state.lastActivityAt = 1_000_000;
		const watch: DialogWatchState = { lastReadAt: null };
		const db = rt.openDb();
		acquireOwnership(db, taskKey("wz-dlg2"), "session-owner", 500, "2026-12-14T00:00:00.000Z", 1_000);

		await checkDialogStall(rt, makeJob(stateDir, "claude"), state, watch, 1_060_000);
		assert.equal(pendingEvents(db).length, 1);
		const payload = JSON.parse(pendingEvents(db)[0]?.payload ?? "{}") as { dialog?: string; tail?: string };
		assert.equal(payload.dialog, "blocked");
		assert.equal(payload.tail, "");
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /blocked/);

		const first = pendingEvents(db)[0];
		assert.ok(first);
		const wake = formatWake(
			first,
			{ id: "wz-dlg2", label: "claude-dialog", startedAt: 1_000_000 },
			1_060_000,
		);
		assert.match(wake, /blocked/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("checkOmpDialogStall detects OMP dialogs on Herdr, skips agy and WezTerm, and enforces limits", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-dlg-omp-"));
	const herdrCalls: string[][] = [];
	let agentStatus = "idle";
	let paneText = CASE_0_OMP_BASELINE;

	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-owner";
	rt.sendToMainSession = () => "sendUserMessage";
	rt.herdr = async (args: string[]) => {
		herdrCalls.push(args);
		if (args[0] === "agent" && args[1] === "get") {
			return { code: 0, stdout: agentReply("omp", agentStatus), stderr: "" };
		}
		if (args[0] === "pane" && args[1] === "read") {
			return { code: 0, stdout: paneText, stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	try {
		const watch: DialogWatchState = { lastReadAt: null };
		const db = rt.openDb();
		acquireOwnership(db, taskKey("wz-dlg2"), "session-owner", 500, "2026-12-14T00:00:00.000Z", 1_000);

		// agy and WezTerm are never checked.
		await checkOmpDialogStall(rt, makeJob(stateDir, "agy", "herdr"), 1_000_000, watch, 1_070_000);
		await checkOmpDialogStall(rt, makeJob(stateDir, "omp", "wezterm"), 1_000_000, watch, 1_070_000);
		assert.equal(herdrCalls.length, 0, "agy and WezTerm trigger no Herdr calls");

		const job = makeJob(stateDir, "omp", "herdr");

		// Baseline (idle) raises no event and reads no pane for OMP.
		await checkOmpDialogStall(rt, job, 1_000_000, watch, 1_070_000);
		assert.equal(pendingEvents(db).length, 0);

		// Early check (< 60s) raises no event even when blocked.
		agentStatus = "blocked";
		paneText = CASE_A_OMP_QUESTION;
		await checkOmpDialogStall(rt, job, 1_020_000, watch, 1_079_999);
		assert.equal(pendingEvents(db).length, 0);

		// OMP question box after 60s silence raises dialog_stall with dialog: omp_ask.
		await checkOmpDialogStall(rt, job, 1_000_000, watch, 1_070_000);
		assert.equal(pendingEvents(db).length, 1);
		const payload = JSON.parse(pendingEvents(db)[0]?.payload ?? "{}") as { dialog?: string; tail?: string };
		assert.equal(payload.dialog, "omp_ask");
		assert.match(payload.tail ?? "", /╭─ Ask/);

		// Throttled within 30 seconds; still one event per silent period after 30s.
		const readsAfterFirst = herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length;
		await checkOmpDialogStall(rt, job, 1_000_000, watch, 1_099_999);
		assert.equal(herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length, readsAfterFirst);
		await checkOmpDialogStall(rt, job, 1_000_000, watch, 1_100_000);
		assert.equal(pendingEvents(db).length, 1);

		// No keys sent to the pane.
		assert.equal(herdrCalls.filter((c) => c[1] === "send-keys" || c[1] === "prompt").length, 0);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("dialog_stall resolves when the worker shows new activity and working status after the dialog", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-dlg-res-"));
	let agentStatus = "blocked";
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-owner";
	rt.sendToMainSession = () => "sendUserMessage";
	rt.herdr = async (args: string[]) => {
		if (args[0] === "agent" && args[1] === "get") {
			return { code: 0, stdout: agentReply("omp", agentStatus), stderr: "" };
		}
		if (args[0] === "pane" && args[1] === "read") {
			return { code: 0, stdout: CASE_D_OMP_FREE_TEXT, stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	try {
		const job = makeJob(stateDir, "omp", "herdr");
		const watch: DialogWatchState = { lastReadAt: null };
		const db = rt.openDb();
		acquireOwnership(db, taskKey("wz-dlg2"), "session-owner", 500, "2026-12-14T00:00:00.000Z", 1_000);

		// First call: blocked and silent worker raises dialog_stall.
		await checkOmpDialogStall(rt, job, 1_000_000, watch, 1_070_000);
		assert.equal(pendingEvents(db).length, 1);
		const first = pendingEvents(db)[0];
		assert.ok(first);

		// Second call: newer lastEntryAt and working status resolves the first event as accepted.
		agentStatus = "working";
		await checkOmpDialogStall(rt, job, 1_075_000, watch, 1_140_000);
		assert.equal(pendingEvents(db).length, 0, "new activity resolves prior dialog_stall");
		assert.equal(readHandling(db, first.id)?.disposition, "accepted");
		assert.equal(eventsOfRun(db, job.id).length, 1);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

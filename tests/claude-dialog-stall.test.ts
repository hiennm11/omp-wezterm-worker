/**
 * The question box of Claude Code raises a `dialog_stall` event.
 *
 * A Claude worker on Herdr with no new observation for 60 seconds and a pane
 * state other than `working` has its pane read at most once every 30 seconds.
 * When the pane shows the Claude Code question box, the monitor lifts one
 * `dialog_stall` event per silent period with the last lines of the pane, and
 * sends no key to the pane.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import {
	checkDialogStall,
	DIALOG_READ_INTERVAL_MS,
	DIALOG_STALL_MS,
	type DialogWatchState,
	dialogStallTail,
} from "../extensions/lib/dialog-stall.ts";
import { eventsOfRun, pendingEvents, readHandling } from "../extensions/lib/events.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";

/** Pane text from docs/evidence/claude-permission-box.md lines 104-118. */
const QUESTION_BOX_PANE = [
	"● The hook blocked the read and asks for user approval. I ask the user with the question tool.",
	"───────────────────────────────────────────────────────────────────────────────────────",
	" ☐ Privacy",
	"",
	"Do you approve the read of the file .env?",
	"",
	"❯ 1. Yes, approve once",
	"     Allow one read of .env",
	"  2. No, deny",
	"     Do not read .env",
	"  3. Type something.",
	"───────────────────────────────────────────────────────────────────────────────────────",
	"  4. Chat about this",
	"",
	"Enter to select · ↑/↓ to navigate · Esc to cancel",
].join("\n");

/** Normal idle composer text from docs/evidence/claude-permission-box.md lines 225-228. */
const COMPOSER_PANE = [
	"───────────────────────────────────────────────────────────────────────────────────────",
	"❯",
	"───────────────────────────────────────────────────────────────────────────────────────",
	"  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt",
].join("\n");

function claudeJob(stateDir: string, runtime: "herdr" | "wezterm" = "herdr"): Job {
	return {
		id: "wz-dlg1",
		label: "claude-dialog",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		placement: "split",
		backend: "claude",
		sessionDir: join(stateDir, "wz-dlg1"),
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

function agentReply(status: string): string {
	return JSON.stringify({
		id: "cli:agent:get",
		result: { agent: { agent: "claude", agent_status: status, pane_id: "w1:p5" } },
		type: "agent_info",
	});
}

test("dialogStallTail requires 60s silence, non-working state, and the question box footer", () => {
	assert.equal(DIALOG_STALL_MS, 60_000);
	assert.equal(DIALOG_READ_INTERVAL_MS, 30_000);

	assert.equal(dialogStallTail(100_000, 159_999, "idle", QUESTION_BOX_PANE), null, "too early");
	assert.equal(dialogStallTail(100_000, 160_000, "working", QUESTION_BOX_PANE), null, "still working");
	assert.equal(dialogStallTail(100_000, 160_000, "idle", COMPOSER_PANE), null, "normal composer");

	const tail = dialogStallTail(100_000, 160_000, "blocked", QUESTION_BOX_PANE);
	assert.ok(tail, "detects the question box");
	assert.match(tail, /Do you approve the read of the file \.env\?/);
	assert.match(tail, /Enter to select/);
});

test("checkDialogStall skips WezTerm and working panes, throttles reads to 30s, and raises once per silent period", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-dlg-"));
	const herdrCalls: string[][] = [];
	let agentStatus = "working";
	let paneText = QUESTION_BOX_PANE;

	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-owner";
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	rt.herdr = async (args: string[]) => {
		herdrCalls.push(args);
		if (args[0] === "agent" && args[1] === "get") {
			return { code: 0, stdout: agentReply(agentStatus), stderr: "" };
		}
		if (args[0] === "pane" && args[1] === "read") {
			return { code: 0, stdout: paneText, stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};

	try {
		const state = createClaudeRunState("wz-dlg1");
		state.sessionId = "claude-sess-1";
		state.lastActivityAt = 1_000_000;
		const watch: DialogWatchState = { lastReadAt: null };

		const db = rt.openDb();
		acquireOwnership(db, taskKey("wz-dlg1"), "session-owner", 500, "2026-12-14T00:00:00.000Z", 1_000);

		// WezTerm worker is never checked.
		await checkDialogStall(rt, claudeJob(stateDir, "wezterm"), state, watch, 1_070_000);
		assert.equal(herdrCalls.length, 0, "WezTerm worker triggers no Herdr calls");

		const job = claudeJob(stateDir, "herdr");

		// While agent_status is working, pane read is never called.
		await checkDialogStall(rt, job, state, watch, 1_070_000);
		assert.equal(
			herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length,
			0,
			"never reads pane while working",
		);
		assert.equal(pendingEvents(db).length, 0);

		// Once not working and 60s silent, reads the pane and raises dialog_stall once.
		agentStatus = "blocked";
		await checkDialogStall(rt, job, state, watch, 1_070_000);
		assert.equal(herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length, 1);
		assert.equal(pendingEvents(db).length, 1);
		const first = pendingEvents(db)[0];
		assert.equal(first?.condition, "dialog_stall");
		assert.match(first?.payload ?? "", /Do you approve the read of the file \.env\?/);
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /Do you approve the read of the file \.env\?/);

		// Within 30 seconds, pane is NOT read again.
		await checkDialogStall(rt, job, state, watch, 1_099_999);
		assert.equal(
			herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length,
			1,
			"pane read is throttled to at most once in 30 seconds",
		);

		// After 30 seconds in the same silent period, pane may be read again,
		// but no second event is raised for the same silent period.
		await checkDialogStall(rt, job, state, watch, 1_100_000);
		assert.equal(herdrCalls.filter((c) => c[0] === "pane" && c[1] === "read").length, 2);
		assert.equal(pendingEvents(db).length, 1, "at most one event per silent period");
		assert.equal(sent.length, 1);

		// New observation starts a new silent period; old dialog_stall resolves and a second dialog raises a new event.
		state.lastActivityAt = 1_200_000;
		paneText = QUESTION_BOX_PANE;
		await checkDialogStall(rt, job, state, watch, 1_260_000);
		assert.equal(readHandling(db, first?.id ?? "")?.disposition, "accepted", "prior dialog_stall resolves");
		assert.equal(pendingEvents(db).length, 1, "only the new silent period remains pending");
		assert.equal(eventsOfRun(db, job.id).length, 2, "a new silent period raises a new event");
		assert.equal(sent.length, 2);

		// No key or prompt was ever sent to the pane.
		assert.equal(
			herdrCalls.filter((c) => c[1] === "send-keys" || c[1] === "prompt").length,
			0,
			"never answers the dialog or sends keys",
		);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

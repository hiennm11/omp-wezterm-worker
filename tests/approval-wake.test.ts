/**
 * Delayed permission_request events, payload details, dialog_stall suppression
 * during open approvals, and AskUserQuestion extraction in the Claude mod.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	type ModDollar,
	type ModHandler,
	type ModOn,
	register,
} from "../extensions/claude-mod/hooks/register.js";
import {
	APPROVAL_WAKE_DELAY_MS,
	shouldRaiseApproval,
	truncateApprovalDetail,
} from "../extensions/lib/approval-wake.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { checkDialogStall, type DialogWatchState } from "../extensions/lib/dialog-stall.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { recordNativeEvents } from "../extensions/lib/native-events.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

function obs(source: string, payload: unknown) {
	return { backend: "claude", runId: "run-1", sessionId: "session-1", source, payload };
}

function fakeClock(start: number): { set: (ms: number) => void; restore: () => void } {
	const real = Date.now;
	let current = start;
	Date.now = () => current;
	return {
		set(ms: number) {
			current = ms;
		},
		restore() {
			Date.now = real;
		},
	};
}

function claudeJob(stateDir: string, id = "run-1"): Job {
	return {
		id,
		label: "claude-worker",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		placement: "split",
		backend: "claude",
		sessionDir: join(stateDir, id),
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
		runtime: "herdr",
	};
}

function makeRuntime(stateDir: string): { rt: WorkerRuntime; sent: string[] } {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-owner";
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	const job = claudeJob(stateDir);
	rt.jobs.set(job.id, job);
	acquireOwnership(rt.openDb(), taskKey(job.id), "session-owner", 500, "2026-12-30T00:00:00.000Z", 1_000);
	return { rt, sent };
}

test("a permission request that closes at 29 seconds makes no event and no wake", () => {
	const dir = mkdtempSync(join(tmpdir(), "wz-app-29-"));
	const clock = fakeClock(1_000_000);
	const { rt, sent } = makeRuntime(dir);
	try {
		const state = createClaudeRunState("run-1");
		applyObservation(state, obs("tool.call.opened", { callId: "c1", tool: "Bash", command: "echo hi" }));
		applyObservation(state, obs("tool.check", { callId: "c1", tool: "Bash", decision: "ask" }));

		clock.set(1_029_000);
		recordNativeEvents(rt, "run-1", state, 1_029_000);
		assert.equal(pendingEvents(rt.openDb()).length, 0, "no event at 29s");
		assert.equal(sent.length, 0, "no wake at 29s");

		applyObservation(state, obs("tool.call.settled", { callId: "c1", tool: "Bash" }));
		clock.set(1_040_000);
		recordNativeEvents(rt, "run-1", state, 1_040_000);
		assert.equal(pendingEvents(rt.openDb()).length, 0, "still no event after close");
		assert.equal(sent.length, 0, "still no wake after close");
	} finally {
		clock.restore();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a permission request at 30 seconds makes one event and one wake, and a later poll makes no second one", () => {
	const dir = mkdtempSync(join(tmpdir(), "wz-app-30-"));
	const clock = fakeClock(1_000_000);
	const { rt, sent } = makeRuntime(dir);
	try {
		const state = createClaudeRunState("run-1");
		applyObservation(
			state,
			obs("tool.call.opened", {
				callId: "c2",
				tool: "AskUserQuestion",
				question: "Proceed with migration?",
			}),
		);
		applyObservation(state, obs("tool.check", { callId: "c2", tool: "AskUserQuestion", decision: "ask" }));

		clock.set(1_029_999);
		recordNativeEvents(rt, "run-1", state, 1_029_999);
		assert.equal(pendingEvents(rt.openDb()).length, 0);
		assert.equal(sent.length, 0);

		clock.set(1_030_000);
		recordNativeEvents(rt, "run-1", state, 1_030_000);
		const pending = pendingEvents(rt.openDb());
		assert.equal(pending.length, 1, "one event at 30s");
		assert.equal(sent.length, 1, "one wake at 30s");
		const payload = JSON.parse(pending[0]?.payload ?? "{}") as {
			tool?: string;
			question?: string;
		};
		assert.equal(payload.tool, "AskUserQuestion");
		assert.equal(payload.question, "Proceed with migration?");
		assert.match(sent[0] ?? "", /Proceed with migration\?/);
		assert.match(sent[0] ?? "", /pane w1:p5/);
		assert.match(sent[0] ?? "", /wezterm_worker_ack records the handling and does not answer the box\./);

		clock.set(1_060_000);
		recordNativeEvents(rt, "run-1", state, 1_060_000);
		assert.equal(pendingEvents(rt.openDb()).length, 1, "no second event");
		assert.equal(sent.length, 1, "no second wake");
	} finally {
		clock.restore();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a snapshot keeps the known start time of an open approval", () => {
	const dir = mkdtempSync(join(tmpdir(), "wz-app-snap-"));
	const clock = fakeClock(1_000_000);
	const { rt, sent } = makeRuntime(dir);
	try {
		const state = createClaudeRunState("run-1");
		applyObservation(state, obs("tool.call.opened", { callId: "c3", tool: "Bash", command: "git diff" }));
		applyObservation(state, obs("tool.check", { callId: "c3", tool: "Bash", decision: "ask" }));

		// Snapshot arrives at 20s and must keep the 1_000_000 start time.
		clock.set(1_020_000);
		applyObservation(
			state,
			obs("state.snapshot", {
				takenAt: 1_020_000,
				deliveredCycleId: "turn-1",
				turnOpen: true,
				pendingInstructionId: null,
				openCalls: [["c3", "Bash"]],
				pendingApprovals: [["c3", "Bash"]],
			}),
		);

		clock.set(1_029_999);
		recordNativeEvents(rt, "run-1", state, 1_029_999);
		assert.equal(pendingEvents(rt.openDb()).length, 0, "still waits before 30s");

		clock.set(1_030_000);
		recordNativeEvents(rt, "run-1", state, 1_030_000);
		assert.equal(pendingEvents(rt.openDb()).length, 1, "raises at 30s from original start time");
		assert.equal(sent.length, 1);
	} finally {
		clock.restore();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("event payload limits command to 500 characters and marks cut text", () => {
	const dir = mkdtempSync(join(tmpdir(), "wz-app-cut-"));
	const clock = fakeClock(1_000_000);
	const { rt } = makeRuntime(dir);
	try {
		const state = createClaudeRunState("run-1");
		const longCommand = `echo ${"a".repeat(600)}`;
		applyObservation(state, obs("tool.call.opened", { callId: "c4", tool: "Bash", command: longCommand }));
		applyObservation(state, obs("tool.check", { callId: "c4", tool: "Bash", decision: "ask" }));

		clock.set(1_030_000);
		recordNativeEvents(rt, "run-1", state, 1_030_000);
		const payload = JSON.parse(pendingEvents(rt.openDb())[0]?.payload ?? "{}") as {
			tool?: string;
			command?: string;
		};
		assert.equal(payload.tool, "Bash");
		assert.ok(payload.command);
		assert.ok(payload.command.length <= 500, "command limited to 500 chars");
		assert.ok(payload.command.endsWith("..."), "cut command is marked");
	} finally {
		clock.restore();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an open permission request raises no dialog_stall, while a dialog without a request still raises it", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wz-app-dlg-"));
	const { rt } = makeRuntime(dir);
	rt.herdr = async (args: string[]) => {
		if (args[0] === "agent" && args[1] === "get") {
			return {
				code: 0,
				stdout: JSON.stringify({
					result: { agent: { agent: "claude", agent_status: "blocked", pane_id: "w1:p5" } },
				}),
				stderr: "",
			};
		}
		if (args[0] === "pane" && args[1] === "read") {
			return { code: 0, stdout: "Question?\nEnter to select · esc to cancel", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};
	try {
		const job = rt.jobs.get("run-1");
		assert.ok(job);
		const state = createClaudeRunState("run-1");
		state.sessionId = "session-1";
		applyObservation(state, obs("tool.check", { callId: "c5", tool: "Bash", decision: "ask" }));
		state.lastActivityAt = 1_000_000;
		const watch: DialogWatchState = { lastReadAt: null };

		await checkDialogStall(rt, job, state, watch, 1_070_000);
		assert.equal(pendingEvents(rt.openDb()).length, 0, "open request suppresses dialog_stall");

		// Once the request closes, a silent dialog raises dialog_stall.
		applyObservation(state, obs("tool.call.settled", { callId: "c5", tool: "Bash" }));
		state.lastActivityAt = 1_100_000;
		await checkDialogStall(rt, job, state, watch, 1_170_000);
		const pending = pendingEvents(rt.openDb());
		assert.equal(pending.length, 1, "dialog without an open request raises dialog_stall");
		assert.equal(pending[0]?.condition, "dialog_stall");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("claude mod sends the first question of AskUserQuestion limited to 500 characters", async () => {
	const handlers = new Map<string, ModHandler>();
	const bodies: Array<{ source: string; payload: Record<string, unknown> }> = [];
	const on: ModOn = (event, matcher, handler) => {
		handlers.set(
			typeof matcher === "function" ? event : `${event}:${matcher?.tool ?? ""}`,
			typeof matcher === "function" ? matcher : (handler as ModHandler),
		);
	};
	register(on);
	const env: Record<string, string> = {
		WEZTERM_WORKER_URL: "http://127.0.0.1:9999",
		WEZTERM_WORKER_TOKEN: "token-1",
		WEZTERM_WORKER_RUN_ID: "run-1",
	};
	const dollar: ModDollar = {
		http: {
			fetch: async (_url: string, options?: { body?: string }) => {
				const body = options?.body ? JSON.parse(options.body) : {};
				bodies.push({ source: body.source, payload: body.payload ?? {} });
				return { ok: true, status: 200, text: "{}" };
			},
		},
		env: { get: async (name: string) => env[name] ?? null },
		fs: { read: async () => null },
		session: { id: async () => "session-1" },
		tool: { register: async () => undefined },
		clock: { every: async () => undefined },
		prompt: { submit: async () => ({}) },
	};
	await handlers.get("session.start")?.(dollar, { cwd: "/repo", isInteractive: true }, () => undefined);
	const toolCall = handlers.get("tool.call");
	assert.ok(toolCall);

	const longQuestion = `Approve? ${"q".repeat(600)}`;
	await toolCall(
		dollar,
		{
			tool_use_id: "call-q1",
			tool: "AskUserQuestion",
			questions: [{ question: longQuestion }, { question: "Second question" }],
		},
		() => ({ isError: false }),
	);

	const opened = bodies.find((b) => b.source === "tool.call.opened")?.payload;
	assert.ok(opened);
	const q = opened.question as string;
	assert.equal(typeof q, "string");
	assert.ok(q.startsWith("Approve? ") && q.length <= 500 && q.endsWith("..."));
});

test("shouldRaiseApproval and truncateApprovalDetail enforce exact boundaries", () => {
	assert.equal(APPROVAL_WAKE_DELAY_MS, 30_000);
	assert.equal(shouldRaiseApproval(1_000, 30_999), false);
	assert.equal(shouldRaiseApproval(1_000, 31_000), true);
	assert.equal(truncateApprovalDetail("a".repeat(500)).length, 500);
	const cut = truncateApprovalDetail("a".repeat(501));
	assert.equal(cut.length, 500);
	assert.ok(cut.endsWith("..."));
});

test("start time and detail are removed when an approval leaves openApprovals", () => {
	const state = createClaudeRunState("run-1");
	applyObservation(state, obs("tool.call.opened", { callId: "a1", tool: "Bash", command: "ls" }), 1000);
	applyObservation(state, obs("tool.check", { callId: "a1", tool: "Bash", decision: "ask" }), 1000);
	assert.equal(state.approvalMeta.get("a1")?.openedAt, 1000);
	applyObservation(state, obs("tool.call.failed", { callId: "a1", tool: "Bash" }), 2000);
	assert.equal(state.approvalMeta.has("a1"), false);

	applyObservation(state, obs("tool.call.opened", { callId: "a2", tool: "Bash", command: "pwd" }), 3000);
	applyObservation(state, obs("tool.check", { callId: "a2", tool: "Bash", decision: "ask" }), 3000);
	applyObservation(state, obs("tool.check", { callId: "a2", tool: "Bash", decision: "allow" }), 4000);
	assert.equal(state.approvalMeta.has("a2"), false);
});

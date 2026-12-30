/**
 * Settling a declined tool call of a Claude Code worker.
 *
 * When a person declines a permission box in Claude Code, the host may skip
 * tool.call.settled and tool.call.failed. The owner must settle the call and
 * its approval so the next steer succeeds and completion is not blocked.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";

import { APPROVAL_WAKE_DELAY_MS } from "../extensions/lib/approval-wake.ts";
import type { BridgeState } from "../extensions/lib/claude-bridge.ts";
import {
	applyObservation,
	claudeCompletionBlocker,
	createClaudeRunState,
} from "../extensions/lib/claude-run-state.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { executionsOfRun } from "../extensions/lib/executions.ts";
import { recordNativeEvents } from "../extensions/lib/native-events.ts";
import { observeNative, recordNativeCall } from "../extensions/lib/native-ledger.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";
import { steerNative } from "../extensions/lib/steer-native.ts";
import { freshDb } from "./execution-helpers.ts";

/** One observation of a Claude Code worker. */
function observation(source: string, payload: unknown) {
	return {
		backend: "claude",
		runId: "run-1",
		sessionId: "session-1",
		source,
		payload,
	};
}

/** A fake bridge that immediately accepts every steering command. */
function acceptingBridge(): BridgeState {
	const commands: BridgeState["commands"] = [];
	const results: BridgeState["results"] = new Map();
	const originalPush = commands.push.bind(commands);
	commands.push = (...items) => {
		const count = originalPush(...items);
		for (const item of items) {
			results.set(item.id, {
				id: item.id,
				phase: "accepted",
				nativeId: `claude-instruction-${item.id}`,
				error: null,
			});
		}
		return count;
	};
	return {
		token: "token-1",
		baseUrl: "http://127.0.0.1:1",
		observations: [],
		commands,
		results,
		channel: {} as BridgeState["channel"],
		close: async () => undefined,
		port: 1,
	};
}

test("an ask check with no settlement clears when the turn ends and steer succeeds", async () => {
	const { db, dir } = freshDb();
	try {
		const state = createClaudeRunState("run-1");
		const bridge = acceptingBridge();
		const events = [
			observation("turn.start", { turnId: "turn-1", agentId: null }),
			observation("tool.call.opened", { callId: "call-1", tool: "Bash", agentId: null }),
			observation("tool.check", { callId: "call-1", tool: "Bash", decision: "ask", agentId: null }),
			observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }),
		];
		for (const event of events) {
			applyObservation(state, event);
			recordNativeCall(db, "run-1", event, 1000);
		}
		assert.equal(state.openApprovals.size, 0);
		assert.equal(state.openCalls.size, 0);
		assert.equal(state.resolvedApprovals.has("call-1"), true);
		assert.equal(claudeCompletionBlocker(state), null);
		const rows = executionsOfRun(db, "run-1");
		assert.equal(rows.length, 1);
		assert.equal(rows[0].state, "settled");
		const outcome = await steerNative(bridge, state, "continue without bash");
		assert.equal(outcome.ok, true);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a new turn of the same agent clears an unsettled ask check and resolves its event", () => {
	const { db, dir } = freshDb();
	const rt = createRuntime();
	rt.openDb = () => db;
	try {
		const state = createClaudeRunState("run-1");
		observeNative(rt, state, "run-1", observation("turn.start", { turnId: "turn-1", agentId: null }));
		observeNative(
			rt,
			state,
			"run-1",
			observation("tool.call.opened", { callId: "call-1", tool: "Bash", agentId: null }),
		);
		observeNative(
			rt,
			state,
			"run-1",
			observation("tool.check", { callId: "call-1", tool: "Bash", decision: "ask", agentId: null }),
		);
		const now = Date.now();
		recordNativeEvents(rt, "run-1", state, now + APPROVAL_WAKE_DELAY_MS);
		assert.equal(pendingEvents(db).length, 1);

		observeNative(rt, state, "run-1", observation("turn.start", { turnId: "turn-2", agentId: null }));
		recordNativeEvents(rt, "run-1", state, now + APPROVAL_WAKE_DELAY_MS + 1000);

		assert.equal(state.openApprovals.size, 0);
		assert.equal(state.openCalls.size, 0);
		assert.equal(pendingEvents(db).length, 0);
		const rows = executionsOfRun(db, "run-1");
		assert.equal(rows.length, 1);
		assert.equal(rows[0].state, "settled");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an open approval of a running subagent stays open when the main turn ends", async () => {
	const { db, dir } = freshDb();
	try {
		const state = createClaudeRunState("run-1");
		const bridge = acceptingBridge();
		const events = [
			observation("turn.start", { turnId: "turn-1", agentId: null }),
			observation("tool.call.opened", { callId: "call-sub", tool: "Bash", agentId: "sub-1" }),
			observation("tool.check", {
				callId: "call-sub",
				tool: "Bash",
				decision: "ask",
				agentId: "sub-1",
			}),
			observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }),
		];
		for (const event of events) {
			applyObservation(state, event);
			recordNativeCall(db, "run-1", event, 1000);
		}
		assert.equal(state.openApprovals.has("call-sub"), true);
		assert.equal(state.openCalls.has("call-sub"), true);
		const rows = executionsOfRun(db, "run-1");
		assert.equal(rows.length, 1);
		assert.equal(rows[0].state, "open");
		const outcome = await steerNative(bridge, state, "continue");
		assert.equal(outcome.ok, false);
		assert.match(outcome.error ?? "", /open permission request/);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an open approval of the current turn still refuses a steer", async () => {
	const state = createClaudeRunState("run-1");
	const bridge = acceptingBridge();
	applyObservation(state, observation("turn.start", { turnId: "turn-1", agentId: null }));
	applyObservation(state, observation("tool.call.opened", { callId: "call-1", tool: "Bash", agentId: null }));
	applyObservation(
		state,
		observation("tool.check", { callId: "call-1", tool: "Bash", decision: "ask", agentId: null }),
	);
	const outcome = await steerNative(bridge, state, "do not run while waiting");
	assert.equal(outcome.ok, false);
	assert.equal(outcome.phase, "refused");
	assert.match(outcome.error ?? "", /open permission request/);
});

test("the turn backstop never settles the ledger row of a background task", () => {
	const { db, dir } = freshDb();
	try {
		const events = [
			observation("turn.start", { turnId: "turn-1", agentId: null }),
			observation("tool.call.opened", {
				callId: "call-bg",
				tool: "Bash",
				agentId: null,
				background: true,
			}),
			observation("tool.call.settled", { callId: "call-bg", tool: "Bash", denied: false }),
			observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }),
		];
		for (const event of events) {
			recordNativeCall(db, "run-1", event, 1000);
		}
		const rows = executionsOfRun(db, "run-1");
		assert.equal(rows.length, 1);
		assert.equal(rows[0].kind, "background");
		assert.equal(rows[0].state, "open");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("after a snapshot restart, a subagent approval stays open when the main turn ends", () => {
	const state = createClaudeRunState("run-1");
	applyObservation(
		state,
		observation("state.snapshot", {
			takenAt: 1000,
			deliveredCycleId: "turn-1",
			turnOpen: true,
			openCalls: [["call-sub", "Bash"]],
			pendingApprovals: [["call-sub", "Bash"]],
			callAgents: [["call-sub", "sub-1"]],
		}),
	);
	applyObservation(state, observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }));
	assert.equal(state.openApprovals.has("call-sub"), true);
	assert.equal(state.openCalls.has("call-sub"), true);

	applyObservation(
		state,
		observation("turn.complete", { turnId: "sub-turn-1", agentId: "sub-1", usage: null }),
	);
	assert.equal(state.openApprovals.has("call-sub"), false);
	assert.equal(state.openCalls.has("call-sub"), false);
});

test("an older snapshot without callAgents leaves the call agent unknown so turn end does not settle it", () => {
	const state = createClaudeRunState("run-1");
	applyObservation(
		state,
		observation("state.snapshot", {
			takenAt: 1000,
			deliveredCycleId: "turn-1",
			turnOpen: true,
			openCalls: [["call-old", "Bash"]],
			pendingApprovals: [["call-old", "Bash"]],
		}),
	);
	applyObservation(state, observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }));
	assert.equal(state.openApprovals.has("call-old"), true);
	assert.equal(state.openCalls.has("call-old"), true);
});

test("settling or failing a call removes it from callAgents", () => {
	const state = createClaudeRunState("run-1");
	applyObservation(
		state,
		observation("tool.call.opened", { callId: "call-s", tool: "Bash", agentId: "sub-1" }),
	);
	applyObservation(
		state,
		observation("tool.call.opened", { callId: "call-f", tool: "Bash", agentId: "sub-2" }),
	);
	assert.equal(state.callAgents.get("call-s"), "sub-1");
	assert.equal(state.callAgents.get("call-f"), "sub-2");
	applyObservation(state, observation("tool.call.settled", { callId: "call-s", tool: "Bash" }));
	applyObservation(state, observation("tool.call.failed", { callId: "call-f", tool: "Bash" }));
	assert.equal(state.callAgents.has("call-s"), false);
	assert.equal(state.callAgents.has("call-f"), false);
});

test("turn.complete and turn.start remove approvalMeta for closed approvals while keeping subagent metadata", () => {
	const state = createClaudeRunState("run-1");
	applyObservation(
		state,
		observation("tool.call.opened", { callId: "call-m", tool: "Bash", command: "echo hi", agentId: null }),
		1000,
	);
	applyObservation(
		state,
		observation("tool.check", { callId: "call-m", tool: "Bash", decision: "ask", agentId: null }),
		1000,
	);
	applyObservation(
		state,
		observation("tool.call.opened", { callId: "call-s", tool: "Bash", command: "ls", agentId: "sub-1" }),
		1000,
	);
	applyObservation(
		state,
		observation("tool.check", { callId: "call-s", tool: "Bash", decision: "ask", agentId: "sub-1" }),
		1000,
	);
	assert.equal(state.approvalMeta.has("call-m"), true);
	assert.equal(state.approvalMeta.has("call-s"), true);

	applyObservation(
		state,
		observation("turn.complete", { turnId: "turn-1", agentId: null, usage: null }),
		2000,
	);
	assert.equal(state.approvalMeta.has("call-m"), false);
	assert.equal(state.approvalMeta.has("call-s"), true);

	applyObservation(state, observation("turn.start", { turnId: "sub-turn-2", agentId: "sub-1" }), 3000);
	assert.equal(state.approvalMeta.has("call-s"), false);
});

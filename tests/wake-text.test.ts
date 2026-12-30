/**
 * Condition-specific wake text for actionable events.
 *
 * Each condition tells the owner only the tools that can act on it. Open
 * permission requests and dialog stalls never tell the owner to steer.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { type EventWorker, formatWake } from "../extensions/lib/event-wake.ts";
import type { EventCondition, WorkerEvent } from "../extensions/lib/events.ts";

function makeEvent(condition: EventCondition, payload: unknown = null): WorkerEvent {
	return {
		id: `ev-wz-1-${condition}`,
		runId: "wz-1",
		kind: condition,
		condition,
		payload: payload === null ? null : JSON.stringify(payload),
		actionable: true,
		createdAt: 100_000,
	};
}

function makeWorker(overrides: Partial<EventWorker> = {}): EventWorker {
	return {
		id: "wz-1",
		label: "worker",
		startedAt: 10_000,
		paneId: "w1:p5",
		runtime: "herdr",
		backend: "claude",
		...overrides,
	};
}

test("permission_request wake text does not contain wezterm_worker_steer", () => {
	const event = makeEvent("permission_request", {
		callId: "call-1",
		tool: "Write",
	});
	const text = formatWake(event, makeWorker(), 70_000);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("AskUserQuestion wake names the question, pane id, person rule and ack note", () => {
	const event = makeEvent("permission_request", {
		callId: "call-q",
		tool: "AskUserQuestion",
		question: "Which branch should I target?",
	});
	const text = formatWake(event, makeWorker({ paneId: "w2:p9" }), 70_000);
	assert.match(text, /AskUserQuestion/);
	assert.match(text, /Which branch should I target\?/);
	assert.match(text, /A person must answer in pane w2:p9\. Do not steer\./);
	assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
	assert.doesNotMatch(text, /wezterm_worker_answer_permission/);
});

test("Bash permission_request on Herdr names answer_permission, peek first, pane id and ack note", () => {
	const event = makeEvent("permission_request", {
		callId: "call-b",
		tool: "Bash",
		command: "git status --short",
	});
	const text = formatWake(event, makeWorker({ paneId: "w1:p5", runtime: "herdr" }), 70_000);
	assert.match(text, /Bash/);
	assert.match(text, /git status --short/);
	assert.match(text, /wezterm_worker_peek/);
	assert.match(text, /hook can change the command/i);
	assert.match(text, /wezterm_worker_answer_permission/);
	assert.match(text, /pane w1:p5/);
	assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("Bash permission_request on WezTerm tells a person to answer and omits answer_permission", () => {
	const event = makeEvent("permission_request", {
		callId: "call-bw",
		tool: "Bash",
		command: "npm test",
	});
	const text = formatWake(event, makeWorker({ paneId: "42", runtime: "wezterm" }), 70_000);
	assert.match(text, /A person must answer in pane 42\. Do not steer\./);
	assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
	assert.doesNotMatch(text, /wezterm_worker_answer_permission/);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("non-Bash permission_request on Herdr tells a person to answer and omits answer_permission", () => {
	const event = makeEvent("permission_request", {
		callId: "call-w",
		tool: "Write",
	});
	const text = formatWake(event, makeWorker({ paneId: "w1:p5", runtime: "herdr" }), 70_000);
	assert.match(text, /Write/);
	assert.match(text, /A person must answer in pane w1:p5\. Do not steer\./);
	assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
	assert.doesNotMatch(text, /wezterm_worker_answer_permission/);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("permission_box of an Antigravity CLI worker names answer_permission and omits steer", () => {
	const event = makeEvent("permission_box", { command: "git log --oneline -1" });
	const text = formatWake(event, makeWorker({ backend: "agy", paneId: "w1:p8" }), 70_000);
	assert.match(text, /git log --oneline -1/);
	assert.match(text, /wezterm_worker_answer_permission/);
	assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("dialog_stall tells a person to answer in the pane and omits steer", () => {
	const event = makeEvent("dialog_stall", { dialog: "claude_question", tail: "Pick an option" });
	const text = formatWake(event, makeWorker({ paneId: "w1:p5" }), 70_000);
	assert.match(text, /Pick an option/);
	assert.match(text, /A person must answer in pane w1:p5\. Do not steer\./);
	assert.doesNotMatch(text, /wezterm_worker_steer/);
});

test("old permission_request event without new payload fields still gives a valid wake text", () => {
	const legacyJson = makeEvent("permission_request", { callId: "call-old" });
	const legacyNull = makeEvent("permission_request", null);
	const minimalWorker: EventWorker = { id: "wz-1", label: "worker", startedAt: 10_000 };

	for (const event of [legacyJson, legacyNull]) {
		const text = formatWake(event, minimalWorker, 70_000);
		assert.match(text, /Worker wz-1 \(worker\) needs your attention\./);
		assert.match(text, /A person must answer in the pane\. Do not steer\./);
		assert.match(text, /wezterm_worker_ack records the handling and does not answer the box\./);
		assert.doesNotMatch(text, /wezterm_worker_steer/);
	}
});

test("conditions with no special rule keep the default action lines", () => {
	const event = makeEvent("missing_report", null);
	const text = formatWake(event, makeWorker(), 70_000);
	assert.match(text, /Read the worker with wezterm_worker_peek\./);
	assert.match(text, /Steer the worker with wezterm_worker_steer\./);
	assert.match(text, /Record the handling with wezterm_worker_ack\./);
});

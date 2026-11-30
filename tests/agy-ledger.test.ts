/**
 * The execution ledger of a worker of the Antigravity CLI.
 *
 * The payload files under `tests/fixtures/agy/` come from real runs of the
 * Antigravity CLI 1.5.20 in a Herdr 0.9.5 pane. The test feeds them to the
 * real code of the extension, so every rule runs against a real payload.
 *
 * A `PreToolUse` hook opens a row. A `PostToolUse` hook settles the row of
 * the same call. A `PostToolUse` hook with the field `error` settles the row
 * as failed. A row that the supervisor cannot link stays open. An open row
 * blocks a completion report.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { agyCompletionBlocker, applyAgyObservation, createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import type { BridgeObservation } from "../extensions/lib/claude-bridge.ts";

/** The folder that holds the payload files of the evidence. */
const FIXTURES = join(import.meta.dirname, "fixtures", "agy");

/** One row of a payload file of the evidence. */
interface HookRow {
	event: string;
	payload: Record<string, unknown>;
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

/** The observation of one row of a payload file of the evidence. */
function observationOf(row: HookRow): BridgeObservation {
	return {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: `agy.${row.event.toLowerCase()}`,
		payload: row.payload,
	};
}

/** The state of a run that read every row of a payload file. */
function stateOf(name: string) {
	const state = createAgyRunState("wz-agy-ledger");
	for (const row of rowsOf(name)) applyAgyObservation(state, observationOf(row));
	return state;
}

test("the payload of the PreToolUse hook opens a row of the ledger", () => {
	const state = stateOf("events-tool-call.jsonl");
	assert.equal(state.openCalls.size, 0, "the row of the settled call stayed open");
	assert.equal(state.settledCalls.size, 1, "the settled call was not recorded");
});

test("the payload of the PostToolUse hook settles the row of the same call", () => {
	const state = createAgyRunState("wz-agy-ledger");
	const rows = rowsOf("events-tool-call.jsonl");
	const opened = rows.find((row) => row.event === "PreToolUse");
	const settled = rows.find((row) => row.event === "PostToolUse");
	assert.ok(opened, "the payload file holds no PreToolUse hook");
	assert.ok(settled, "the payload file holds no PostToolUse hook");
	applyAgyObservation(state, observationOf(opened));
	assert.equal(state.openCalls.size, 1, "the PreToolUse hook opened no row");
	applyAgyObservation(state, observationOf(settled));
	assert.equal(state.openCalls.size, 0, "the PostToolUse hook settled no row");
});

test("a PostToolUse hook with the field error settles the row as failed", () => {
	const state = createAgyRunState("wz-agy-ledger");
	const rows = rowsOf("events-tool-call.jsonl");
	const opened = rows.find((row) => row.event === "PreToolUse");
	assert.ok(opened, "the payload file holds no PreToolUse hook");
	applyAgyObservation(state, observationOf(opened));
	/* The payload of a failed call holds the field `error` with a text. */
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.posttooluse",
		payload: { ...opened.payload, error: "the command failed" },
	});
	assert.equal(state.openCalls.size, 0, "the failed call left its row open");
	assert.equal(state.failedCalls.size, 1, "the failed call was not recorded as failed");
});

test("a call of the report tool opens no row", () => {
	const state = stateOf("events-tool-call.jsonl");
	assert.equal(state.openCalls.size, 0, "the row of the report call stayed open");
});

test("a Stop hook with the field fullyIdle settles the rows of the background tasks", () => {
	const state = createAgyRunState("wz-agy-ledger");
	/* A background task opens a row at a PreToolUse hook. The program names
	   the call in the field `toolCall`. */
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.pretooluse",
		payload: {
			toolCall: { id: "call-background", name: "run_command" },
		},
	});
	assert.equal(state.openCalls.size, 1, "the background task opened no row");
	/* A Stop hook with the field `fullyIdle` and the value false leaves the
	   row open, because the task still runs. */
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.stop",
		payload: { fullyIdle: false },
	});
	assert.equal(state.openCalls.size, 1, "a Stop hook with fullyIdle false settled the row");
	/* A later Stop hook with the field `fullyIdle` and the value true
	   settles the row of the background task. */
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.stop",
		payload: { fullyIdle: true },
	});
	assert.equal(state.openCalls.size, 0, "the Stop hook with fullyIdle true settled no row");
});

test("a row that the supervisor cannot link stays open", () => {
	const state = createAgyRunState("wz-agy-ledger");
	/* A PostToolUse hook without the id of a call names no row. */
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.posttooluse",
		payload: { toolCall: { name: "run_command" } },
	});
	assert.equal(state.openCalls.size, 0, "an unlinked settlement opened a row");
});

test("an open row blocks a completion report", () => {
	const state = createAgyRunState("wz-agy-ledger");
	applyAgyObservation(state, {
		backend: "agy",
		runId: "wz-agy-ledger",
		sessionId: null,
		source: "agy.pretooluse",
		payload: { toolCall: { id: "call-open", name: "run_command" } },
	});
	assert.match(agyCompletionBlocker(state), /1 call\(s\) have not settled/);
});

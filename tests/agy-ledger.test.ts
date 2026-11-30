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
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { recordAgyCall } from "../extensions/lib/agy-ledger.ts";
import { applyAgyObservation, createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import type { BridgeObservation } from "../extensions/lib/claude-bridge.ts";
import { executionsOfRun } from "../extensions/lib/executions.ts";
import { completionBlockerOf } from "../extensions/lib/ledger-sync.ts";
import { freshDb } from "./execution-helpers.ts";

/** The folder that holds the payload files of the evidence. */
const FIXTURES = join(import.meta.dirname, "fixtures", "agy");

/** The id of the run of the tests. */
const RUN = "wz-agy-ledger";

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

/**
 * The observation of one row of a payload file of the evidence.
 *
 * The hook of the session puts the name of the event into the payload, so
 * the observation carries it there and in the source.
 */
function observationOf(row: HookRow): BridgeObservation {
	return {
		backend: "agy",
		runId: RUN,
		sessionId: null,
		source: `agy.${row.event.toLowerCase()}`,
		payload: { ...row.payload, event: row.event },
	};
}

/** The observation of one event with a payload. */
function observation(event: string, payload: Record<string, unknown>): BridgeObservation {
	return {
		backend: "agy",
		runId: RUN,
		sessionId: null,
		source: `agy.${event.toLowerCase()}`,
		payload: { ...payload, event },
	};
}

/**
 * The real payload of a `PreToolUse` hook of a call of the program.
 *
 * The file `events-permission-prompt.jsonl` holds a real call of the tool
 * `run_command` with its id.
 */
function realToolCall(): { id: string; name: string; payload: Record<string, unknown> } {
	const row = rowsOf("events-permission-prompt.jsonl").find((entry) => entry.event === "PreToolUse");
	assert.ok(row, "the payload file holds no PreToolUse hook");
	const call = row.payload.toolCall as { id: string; name: string };
	return { id: call.id, name: call.name, payload: row.payload };
}

/**
 * The real payload of a `PostToolUse` hook.
 *
 * The file `posttooluse.json` holds a real payload of that hook. The field
 * `error` holds an empty text for a call that returned.
 */
function realPostPayload(error: string): Record<string, unknown> {
	const payload = JSON.parse(readFileSync(join(FIXTURES, "posttooluse.json"), "utf8")) as Record<
		string,
		unknown
	>;
	return { ...payload, error };
}

test("the payload of the PreToolUse hook opens a row of the ledger", () => {
	const { db, dir } = freshDb();
	try {
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		const ledger = executionsOfRun(db, RUN);
		assert.equal(ledger.length, 1);
		assert.equal(ledger[0].callId, call.id);
		assert.equal(ledger[0].toolName, "run_command");
		assert.equal(ledger[0].state, "open");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the payload of the PostToolUse hook settles the row of the same call", () => {
	const { db, dir } = freshDb();
	try {
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		recordAgyCall(
			db,
			RUN,
			observation("PostToolUse", { ...realPostPayload(""), toolCall: call.payload.toolCall }),
			1100,
		);
		const ledger = executionsOfRun(db, RUN);
		assert.equal(ledger.length, 1);
		assert.equal(ledger[0].state, "settled");
		assert.equal(ledger[0].settlementEvidence, "tool result");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a PostToolUse hook with the field error settles the row as failed", () => {
	const { db, dir } = freshDb();
	try {
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		recordAgyCall(
			db,
			RUN,
			observation("PostToolUse", {
				...realPostPayload("the command failed"),
				toolCall: call.payload.toolCall,
			}),
			1100,
		);
		const ledger = executionsOfRun(db, RUN);
		assert.equal(ledger.length, 1);
		assert.equal(ledger[0].state, "settled");
		assert.match(ledger[0].settlementEvidence ?? "", /the command failed/);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a call of the report tool opens no row", () => {
	const { db, dir } = freshDb();
	try {
		const rows = rowsOf("events-tool-call.jsonl");
		const opened = rows.find((row) => row.event === "PreToolUse");
		assert.ok(opened, "the payload file holds no PreToolUse hook");
		recordAgyCall(db, RUN, observationOf(opened), 1000);
		assert.equal(executionsOfRun(db, RUN).length, 0);
		const state = createAgyRunState(RUN);
		applyAgyObservation(state, observationOf(opened));
		assert.equal(state.openCalls.size, 0);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a Stop hook with the field fullyIdle settles the row of the background task", () => {
	const { db, dir } = freshDb();
	try {
		/* A `Stop` hook with the field `fullyIdle` and the value false opens
		   a row of a background task, because the program still runs one. */
		recordAgyCall(db, RUN, observation("Stop", { fullyIdle: false }), 1000);
		const opened = executionsOfRun(db, RUN);
		assert.equal(opened.length, 1);
		assert.equal(opened[0].kind, "background");
		assert.equal(opened[0].state, "open");
		/* A later `Stop` hook with the field `fullyIdle` and the value true
		   settles the row of the background task. */
		recordAgyCall(db, RUN, observation("Stop", { fullyIdle: true }), 1200);
		assert.equal(executionsOfRun(db, RUN)[0]?.state, "settled");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a Stop hook with the field fullyIdle false leaves a foreground call open", () => {
	const { db, dir } = freshDb();
	try {
		/* A call of the program waits for the person. */
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		/* A `Stop` hook with the field `fullyIdle` and the value true says
		   that no background task runs. It settles no foreground call. */
		recordAgyCall(db, RUN, observation("Stop", { fullyIdle: true }), 1100);
		const rows = executionsOfRun(db, RUN);
		assert.equal(rows.length, 1);
		assert.equal(rows[0].state, "open", "the Stop hook settled a foreground call");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a row that the supervisor cannot link stays open", () => {
	const { db, dir } = freshDb();
	try {
		/* A PostToolUse hook without the id of a call names no row. */
		recordAgyCall(db, RUN, observation("PostToolUse", { toolCall: { name: "run_command" } }), 1000);
		assert.equal(executionsOfRun(db, RUN).length, 0);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a PreToolUse hook without the id of a call opens no row", () => {
	const { db, dir } = freshDb();
	try {
		/* A call without an id names no row. The supervisor cannot link
		   it, so no row opens for it. */
		recordAgyCall(db, RUN, observation("PreToolUse", { toolCall: { name: "run_command" } }), 1000);
		assert.equal(executionsOfRun(db, RUN).length, 0);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a settlement of a call without a row creates no row", () => {
	const { db, dir } = freshDb();
	try {
		/* A PostToolUse hook of a call that opened no row creates no row.
		   The supervisor cannot prove that the call ended. */
		recordAgyCall(
			db,
			RUN,
			observation("PostToolUse", { toolCall: { id: "call-unknown", name: "run_command" } }),
			1000,
		);
		assert.equal(executionsOfRun(db, RUN).length, 0);
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a settlement of an unknown call leaves the open row of the run open", () => {
	const { db, dir } = freshDb();
	try {
		/* A call of the program waits for the person. */
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		/* A settlement of another call settles no row of the run. The row
		   of the call that waits stays open, because the supervisor cannot
		   link the two calls. */
		recordAgyCall(
			db,
			RUN,
			observation("PostToolUse", { toolCall: { id: "call-other", name: "run_command" } }),
			1100,
		);
		const rows = executionsOfRun(db, RUN);
		assert.equal(rows.length, 1);
		assert.equal(rows[0].state, "open", "a settlement of another call settled the open row");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an open row blocks a completion report", () => {
	const { db, dir } = freshDb();
	try {
		/* A call of the program waits for the person. */
		const call = realToolCall();
		recordAgyCall(db, RUN, observation("PreToolUse", call.payload), 1000);
		/* The row of the ledger blocks the completion of the run. */
		assert.match(completionBlockerOf(db, RUN) ?? "", /1 execution\(s\) are still outstanding/);

		/* The settlement of the call removes the blocker. */
		recordAgyCall(
			db,
			RUN,
			observation("PostToolUse", { ...realPostPayload(""), toolCall: call.payload.toolCall }),
			1100,
		);
		assert.equal(completionBlockerOf(db, RUN), null, "the settled row still blocks the completion");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a background task blocks a completion report", () => {
	const { db, dir } = freshDb();
	try {
		/* A background task of the program still runs. */
		recordAgyCall(db, RUN, observation("Stop", { fullyIdle: false }), 1000);
		assert.match(completionBlockerOf(db, RUN) ?? "", /1 execution\(s\) are still outstanding/);

		/* The later `Stop` hook settles the row of the task. */
		recordAgyCall(db, RUN, observation("Stop", { fullyIdle: true }), 1100);
		assert.equal(completionBlockerOf(db, RUN), null, "the settled task still blocks the completion");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

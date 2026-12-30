/**
 * The event of a permission request of a native run.
 *
 * A native worker asks the person for the approval of a call. The request
 * raises an event for the owner. The event must leave the pending events when
 * the call settles, because the decision of the person arrives without the id
 * of the call.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { APPROVAL_WAKE_DELAY_MS } from "../extensions/lib/approval-wake.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { recordNativeEvents } from "../extensions/lib/native-events.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

/** One observation of a native program. */
function observation(source: string, payload: unknown) {
	return {
		backend: "claude",
		runId: "run-1",
		sessionId: "session-1",
		source,
		payload,
	};
}

/**
 * The runtime of a test, with its own database.
 *
 * The runtime holds no worker, so the events of the run are the only rows of
 * the database.
 */
function runtimeOf(): { rt: WorkerRuntime; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wz-permission-event-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	return { rt, dir };
}

test("the event of a permission request leaves the pending events when the call settles", () => {
	const { rt, dir } = runtimeOf();
	try {
		const state = createClaudeRunState("run-1");
		applyObservation(state, observation("tool.call.opened", { callId: "call-1", tool: "Write" }), 1000);
		applyObservation(
			state,
			observation("tool.check", { callId: "call-1", tool: "Write", decision: "ask" }),
			1000,
		);
		recordNativeEvents(rt, "run-1", state, 1000 + APPROVAL_WAKE_DELAY_MS);

		const pending = pendingEvents(rt.openDb());
		assert.equal(pending.length, 1, "the request raises one event");
		assert.equal(pending[0]?.condition, "permission_request");

		applyObservation(
			state,
			observation("tool.call.settled", { callId: "call-1", tool: "Write" }),
			2000 + APPROVAL_WAKE_DELAY_MS,
		);
		recordNativeEvents(rt, "run-1", state, 2000 + APPROVAL_WAKE_DELAY_MS);

		assert.deepEqual(
			pendingEvents(rt.openDb()).map((event) => event.id),
			[],
			"the settlement of the call resolves the event",
		);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the event of a permission request stays when another call settles", () => {
	const { rt, dir } = runtimeOf();
	try {
		const state = createClaudeRunState("run-1");
		applyObservation(
			state,
			observation("tool.check", { callId: "call-1", tool: "Write", decision: "ask" }),
			1000,
		);
		recordNativeEvents(rt, "run-1", state, 1000 + APPROVAL_WAKE_DELAY_MS);

		applyObservation(
			state,
			observation("tool.call.settled", { callId: "call-2", tool: "Read" }),
			2000 + APPROVAL_WAKE_DELAY_MS,
		);
		recordNativeEvents(rt, "run-1", state, 2000 + APPROVAL_WAKE_DELAY_MS);

		const pending = pendingEvents(rt.openDb());
		assert.equal(pending.length, 1, "the event of the other call stays");
		assert.equal(pending[0]?.id, "ev-run-1-approval-call-1-permission_request");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

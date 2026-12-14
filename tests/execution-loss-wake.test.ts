/**
 * The condition `execution_loss` wakes the main session.
 *
 * A worker that stops with unsettled calls leaves an `execution_loss` event.
 * The event must wake the main session and name the lost calls. Startup replay
 * must skip events that the owner already handled and events older than the
 * mark `delivery_replay_since`.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { formatWake, raiseEvent, replayEvents, wakesMainSession } from "../extensions/lib/event-wake.ts";
import { createEvent, recordHandling } from "../extensions/lib/events.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

const OWN = "session-owner";

function makeRuntime(stateDir: string): { rt: WorkerRuntime; sent: string[] } {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = stateDir;
	rt.sessionId = OWN;
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	return { rt, sent };
}

function seedOwner(rt: WorkerRuntime, runId: string): void {
	acquireOwnership(rt.openDb(), taskKey(runId), OWN, 500, "2026-12-14T00:00:00.000Z", 1_000);
}

test("execution_loss wakes the main session and names the lost calls", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-exec-loss-"));
	const { rt, sent } = makeRuntime(stateDir);
	try {
		seedOwner(rt, "wz-loss-1");
		const event = raiseEvent(
			rt,
			{
				id: "ev-wz-loss-1-ledger-execution_loss",
				key: "wz-loss-1|ledger|execution_loss",
				runId: "wz-loss-1",
				kind: "execution_loss",
				condition: "execution_loss",
				payload: JSON.stringify({ count: 3 }),
				actionable: true,
			},
			5_000,
		);
		assert.equal(wakesMainSession(event), true, "execution_loss must wake the main session");
		assert.equal(sent.length, 1, "raiseEvent must deliver one wake");
		assert.match(sent[0] ?? "", /3 lost call\(s\)/, "the wake text must name the lost calls");

		const formatted = formatWake(event, { id: "wz-loss-1", label: "worker", startedAt: 1_000 }, 5_000);
		assert.match(formatted, /3 lost call\(s\)/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("replayEvents does not wake for an event that the owner already handled", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-exec-loss-"));
	const { rt, sent } = makeRuntime(stateDir);
	try {
		const db = rt.openDb();
		db.setMeta("delivery_replay_since", "1000");
		seedOwner(rt, "wz-loss-handled");
		const { event } = createEvent(
			db,
			"ev-wz-loss-handled-ledger-execution_loss",
			"wz-loss-handled|ledger|execution_loss",
			"wz-loss-handled",
			"execution_loss",
			"execution_loss",
			JSON.stringify({ count: 2 }),
			true,
			2_000,
		);
		recordHandling(db, event.id, "accepted", "checked", OWN, 1, 2_500);

		const woken = replayEvents(rt, 3_000);
		assert.equal(woken.length, 0);
		assert.equal(sent.length, 0);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("replayEvents skips events older than delivery_replay_since and wakes newer ones", () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-exec-loss-"));
	const { rt, sent } = makeRuntime(stateDir);
	try {
		const db = rt.openDb();
		db.setMeta("delivery_replay_since", "5000");
		seedOwner(rt, "wz-loss-old");
		seedOwner(rt, "wz-loss-new");

		createEvent(
			db,
			"ev-wz-loss-old-ledger-execution_loss",
			"wz-loss-old|ledger|execution_loss",
			"wz-loss-old",
			"execution_loss",
			"execution_loss",
			JSON.stringify({ count: 1 }),
			true,
			4_999,
		);
		createEvent(
			db,
			"ev-wz-loss-new-ledger-execution_loss",
			"wz-loss-new|ledger|execution_loss",
			"wz-loss-new",
			"execution_loss",
			"execution_loss",
			JSON.stringify({ count: 4 }),
			true,
			5_000,
		);

		const woken = replayEvents(rt, 6_000);
		assert.deepEqual(
			woken.map((e) => e.id),
			["ev-wz-loss-new-ledger-execution_loss"],
		);
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /4 lost call\(s\)/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

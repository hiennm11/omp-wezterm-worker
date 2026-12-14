/**
 * A refused wake leaves a mark in the status output.
 *
 * When the wake of a pending event never reaches the main session, no delivery
 * row in the state `sent` exists for it. The status tool marks that event so
 * the owner sees the missed wake. Once a `sent` attempt exists, the mark goes
 * away.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { beginDelivery, markSent, markUncertain } from "../extensions/lib/delivery.ts";
import { raiseEvent } from "../extensions/lib/event-wake.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";
import { registerStatusTool } from "../extensions/worker-tools/status.ts";

interface FakeTool {
	execute: (
		id: string,
		params: Record<string, unknown>,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown> }>;
}

function fakeZod(): never {
	const chain = {
		optional: () => chain,
		describe: () => chain,
	};
	return { string: () => chain, number: () => chain, object: () => chain } as never;
}

function makeJob(stateDir: string, id: string): Job {
	return {
		id,
		label: "test",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		placement: "split",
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
		paneId: "w1:p3",
		runtime: "herdr",
	};
}

test("status marks a pending event whose wake was refused and clears the mark once sent", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-wake-mark-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-no-authority";
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	try {
		const job = makeJob(stateDir, "wz-mark1");
		rt.jobs.set(job.id, job);

		const db = rt.openDb();
		acquireOwnership(db, taskKey(job.id), "session-other-owner", 500, "2026-12-14T00:00:00.000Z", 1_000);

		const event = raiseEvent(
			rt,
			{
				id: "ev-wz-mark1-1-missing_report",
				key: "wz-mark1|e1|missing_report",
				runId: job.id,
				kind: "missing_report",
				condition: "missing_report",
				payload: null,
				actionable: true,
			},
			2_000,
		);
		assert.equal(sent.length, 0, "the refused wake sends no message");
		assert.ok(rt.errors.length > 0, "the refusal was recorded in rt.errors");

		let statusTool: FakeTool | undefined;
		registerStatusTool({
			pi: {
				zod: fakeZod(),
				registerTool: (tool: FakeTool) => {
					statusTool = tool;
				},
			} as never,
			rt,
			deliver: () => undefined,
		});
		assert.ok(statusTool, "the status tool was registered");

		const refused = await statusTool.execute("t1", {});
		const refusedText = refused.content[0]?.text ?? "";
		assert.match(refusedText, /ev-wz-mark1-1-missing_report/);
		assert.match(refusedText, /wake: not delivered/);

		// An uncertain delivery attempt is not sent, so the mark stays.
		beginDelivery(db, event.id, event.id, 1, 3_000);
		markUncertain(db, event.id, "host busy", 3_100);
		const uncertain = await statusTool.execute("t2", {});
		assert.match(uncertain.content[0]?.text ?? "", /wake: not delivered/);

		// Once a sent attempt exists, the mark goes away while the event stays pending.
		markSent(db, event.id, "sendUserMessage", 4_000);
		const delivered = await statusTool.execute("t3", {});
		const deliveredText = delivered.content[0]?.text ?? "";
		assert.match(deliveredText, /ev-wz-mark1-1-missing_report/);
		assert.doesNotMatch(deliveredText, /wake: not delivered/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

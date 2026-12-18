import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createDeliver } from "../extensions/lib/deliver.ts";
import { MAX_RESULT_CHARS } from "../extensions/lib/handoff-note.ts";
import type { Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { jobOf } from "./group-holder-helpers.ts";
import { START } from "./report-reminder-helpers.ts";

const SESSION = "session-deliver-cut";

function deliverResult(jobId: string, result: string): string {
	const dir = mkdtempSync(join(tmpdir(), "wt-deliver-cut-"));
	const rt: WorkerRuntime = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }) as never);
	rt.config.stateDir = dir;
	rt.sessionId = SESSION;
	try {
		const job: Job = jobOf(jobId, {
			status: "completed",
			finishedAt: START + 1_000,
			result,
		});
		rt.jobs.set(job.id, job);
		acquireOwnership(rt.openDb(), taskKey(job.id), SESSION, 500, "2026-12-18T00:00:00.000Z", START);
		const sent: string[] = [];
		rt.sendToMainSession = (text) => {
			sent.push(text);
			return "sendUserMessage";
		};
		createDeliver(rt)(job);
		assert.equal(sent.length, 1, "deliver sends one message");
		return sent[0];
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
}

test("cuts a 20000-character delivery result to first 5000, marker, and last 3000", () => {
	const head = "H".repeat(5000);
	const middle = "M".repeat(12000);
	const tail = "T".repeat(3000);
	const full = `${head}${middle}${tail}`;
	assert.equal(full.length, 20000);

	const delivered = deliverResult("wz-long", full);
	const headIndex = delivered.indexOf(head);
	const tailIndex = delivered.indexOf(tail);
	assert.notEqual(headIndex, -1, "delivery keeps the first 5000 characters");
	assert.notEqual(tailIndex, -1, "delivery keeps the last 3000 characters");
	assert.ok(headIndex + head.length < tailIndex, "marker sits between head and tail");

	const between = delivered.slice(headIndex + head.length, tailIndex);
	assert.match(between, /20000/, "marker names the original length");
	assert.match(between, /wezterm_worker_result wz-long/, "marker names the result tool and worker id");
	assert.ok(!delivered.includes("M".repeat(10)), "delivery omits the cut middle");
});

test("keeps a result of 8000 characters unchanged", () => {
	assert.equal(MAX_RESULT_CHARS, 8000);
	const exact = "X".repeat(MAX_RESULT_CHARS);
	const delivered = deliverResult("wz-exact", exact);
	assert.ok(delivered.includes(exact), "delivery keeps the full 8000-character result");
	assert.doesNotMatch(delivered, /wezterm_worker_result/, "delivery adds no cut marker");
});

test("keeps a short result unchanged", () => {
	const short = "short answer";
	const delivered = deliverResult("wz-short", short);
	assert.ok(delivered.includes(short), "delivery keeps the short result");
	assert.doesNotMatch(delivered, /wezterm_worker_result/, "delivery adds no cut marker");
});

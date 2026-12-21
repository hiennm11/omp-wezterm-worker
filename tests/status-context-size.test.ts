/**
 * Context size values in the status row of a worker.
 *
 * The status tool reports the delivered result length (with a cut marker and
 * original length when cut) and the count of facts in the worker's snapshot.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { createDeliver } from "../extensions/lib/deliver.ts";
import { writeFactsSnapshot } from "../extensions/lib/facts-snapshot.ts";
import { MAX_RESULT_CHARS } from "../extensions/lib/handoff-note.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import type { StatusRow } from "../extensions/lib/status-row.ts";
import { registerStatusTool } from "../extensions/worker-tools/status.ts";
import { cleanup, fakeRuntime, makeDirs, nativeJob } from "./reattach-native-helpers.ts";

interface FakeTool {
	execute: (
		id: string,
		params: Record<string, unknown>,
	) => Promise<{ content: { text: string }[]; details: { workers: StatusRow[] } }>;
}

function fakeZod(): never {
	const chain = { optional: () => chain, describe: () => chain };
	return { string: () => chain, number: () => chain, object: () => chain } as never;
}

async function readStatus(rt: WorkerRuntime): Promise<{ text: string; rows: StatusRow[] }> {
	const tools = new Map<string, FakeTool>();
	registerStatusTool({
		pi: { zod: fakeZod(), registerTool: (tool: FakeTool) => tools.set("status", tool) } as never,
		rt,
		deliver: () => undefined,
	});
	const tool = tools.get("status");
	assert.ok(tool, "status tool was registered");
	const reply = await tool.execute("t1", {});
	return { text: reply.content[0]?.text ?? "", rows: reply.details.workers };
}

test("finished worker with short result and no facts snapshot reports length and 0 facts", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "completed",
			finishedAt: 2_000,
			result: "short answer",
		});
		rt.jobs.set(job.id, job);

		const { text, rows } = await readStatus(rt);
		assert.equal(rows.length, 1);
		assert.deepEqual(rows[0].resultSize, {
			deliveredLength: 12,
			originalLength: 12,
			cut: false,
		});
		assert.equal(rows[0].factsCount, 0);
		assert.match(text, /resultSize: 12 characters\. Read it with wezterm_worker_result\./);
		assert.doesNotMatch(text, /cut from/);
		assert.match(text, /facts\s+: 0\b/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("finished worker with result at MAX_RESULT_CHARS is not marked cut", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "completed",
			finishedAt: 2_000,
			result: "X".repeat(MAX_RESULT_CHARS),
		});
		rt.jobs.set(job.id, job);

		const { text, rows } = await readStatus(rt);
		assert.deepEqual(rows[0].resultSize, {
			deliveredLength: MAX_RESULT_CHARS,
			originalLength: MAX_RESULT_CHARS,
			cut: false,
		});
		assert.match(
			text,
			new RegExp(`resultSize: ${MAX_RESULT_CHARS} characters\\. Read it with wezterm_worker_result\\.`),
		);
		assert.doesNotMatch(text, /cut from/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("finished worker with result above MAX_RESULT_CHARS reports real delivered length from createDeliver", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const head = "H".repeat(5000);
		const middle = "M".repeat(12_000);
		const tail = "T".repeat(3000);
		const full = `${head}${middle}${tail}`;
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "completed",
			finishedAt: 2_000,
			result: full,
		});
		rt.jobs.set(job.id, job);
		rt.sessionId = "session-status-deliver";
		acquireOwnership(rt.openDb(), taskKey(job.id), rt.sessionId, 500, "2026-12-18T00:00:00.000Z", 1_000);
		const sent: string[] = [];
		rt.sendToMainSession = (msg) => {
			sent.push(msg);
			return "sendUserMessage";
		};
		createDeliver(rt)(job);
		assert.equal(sent.length, 1, "createDeliver sent one message");

		const start = sent[0].indexOf(head);
		const end = sent[0].indexOf(tail) + tail.length;
		assert.ok(start !== -1 && end > start, "delivered message holds head and tail");
		const deliveredBody = sent[0].slice(start, end);
		assert.ok(deliveredBody.length > MAX_RESULT_CHARS, "delivered cut result includes the marker");

		const { text, rows } = await readStatus(rt);
		assert.deepEqual(rows[0].resultSize, {
			deliveredLength: deliveredBody.length,
			originalLength: 20_000,
			cut: true,
		});
		assert.match(text, /result {4}: 20000 characters\. Read it with wezterm_worker_result\./);
		assert.match(text, new RegExp(`resultSize: ${deliveredBody.length} characters delivered \\(cut\\)`));
	} finally {
		await cleanup(rt, dir);
	}
});

test("finished worker with facts snapshot reports the count of facts", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeFactsSnapshot(
			sessionDir,
			new Map([
				["db-schema", "The table runs holds one row per worker."],
				["branch-rule", "Never push to master."],
			]),
		);
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "completed",
			finishedAt: 2_000,
			result: "done",
		});
		rt.jobs.set(job.id, job);

		const { text, rows } = await readStatus(rt);
		assert.equal(rows[0].factsCount, 2);
		assert.match(text, /facts\s+: 2\b/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("fact text containing a ## heading line does not inflate factsCount", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeFactsSnapshot(
			sessionDir,
			new Map([
				["fact-one", "First line\n## fake heading\nSecond line"],
				["fact-two", "Plain fact text."],
			]),
		);
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "completed",
			finishedAt: 2_000,
			result: "done",
		});
		rt.jobs.set(job.id, job);

		const { text, rows } = await readStatus(rt);
		assert.equal(rows[0].factsCount, 2);
		assert.match(text, /facts\s+: 2\b/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("running worker has null resultSize and omits resultSize line", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			result: null,
		});
		rt.jobs.set(job.id, job);

		const { text, rows } = await readStatus(rt);
		assert.equal(rows[0].resultSize, null);
		assert.equal(rows[0].factsCount, 0);
		assert.doesNotMatch(text, /resultSize:/);
	} finally {
		await cleanup(rt, dir);
	}
});

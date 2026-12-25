/**
 * The lines of the status tool that report a worker.
 *
 * The line of the file changes counts the changes. Only an OMP worker shows
 * it. A Claude worker has no count, and a worker with no transcript that the
 * owner can read shows no line. The line of the result names the length of
 * the result and the tool that reads it. The text of the result stays out of
 * the status.
 */

import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { observeTranscript } from "../extensions/lib/monitor.ts";
import { turnsLabel } from "../extensions/lib/restored-run.ts";
import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import { editsText } from "../extensions/lib/status-edits.ts";
import { registerStatusTool } from "../extensions/worker-tools/status.ts";
import { cleanup, fakeRuntime, makeDirs, nativeJob } from "./reattach-native-helpers.ts";

interface FakeTool {
	execute: (
		id: string,
		params: Record<string, unknown>,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown> }>;
}

function fakeZod(): never {
	const chain = { optional: () => chain, describe: () => chain };
	return { string: () => chain, number: () => chain, object: () => chain } as never;
}

async function statusReply(rt: WorkerRuntime): Promise<{ text: string; details: Record<string, unknown> }> {
	const tools = new Map<string, FakeTool>();
	registerStatusTool({
		pi: { zod: fakeZod(), registerTool: (tool: FakeTool) => tools.set("status", tool) } as never,
		rt,
		deliver: () => undefined,
	});
	const result = await tools.get("status")?.execute("t1", {});
	return { text: result?.content[0]?.text ?? "", details: result?.details ?? {} };
}

async function statusText(rt: WorkerRuntime): Promise<string> {
	return (await statusReply(rt)).text;
}

test("an OMP worker shows the count of the file changes", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, { backend: "omp", editCalls: 3, turns: 47 });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.match(text, /changes\s+: 3 edit call\(s\) in 47 turns/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("an OMP worker without a change shows zero", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, { backend: "omp", editCalls: 0, turns: 47 });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.match(text, /changes\s+: 0 edit call\(s\) in 47 turns/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("a worker without a count shows no line", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, { backend: "omp", turns: 47 });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.doesNotMatch(text, /changes\s+:/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("a Claude worker shows no line", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, { backend: "claude", editCalls: 3, turns: 47 });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.doesNotMatch(text, /changes\s+:/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("a run of the removed backend shows no line", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, {
			backend: "codex" as never,
			status: "completed",
			editCalls: 3,
			turns: 47,
		});
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.doesNotMatch(text, /changes\s+:/);
	} finally {
		await cleanup(rt, dir);
	}
});

/** Write a transcript with the given tool calls into a session directory. */
function writeTranscript(sessionDir: string, tools: string[]): void {
	const content = tools.map((name) => ({ type: "toolCall", name, id: `call_${name}` }));
	const line = JSON.stringify({ type: "message", message: { role: "assistant", content } });
	writeFileSync(join(sessionDir, "a.jsonl"), `${line}\n`, "utf8");
}

test("the status tool reads the count from the transcript of a running worker", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeTranscript(sessionDir, ["edit", "write", "read"]);
		const job = nativeJob(sessionDir, { backend: "omp", turns: 0 });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.match(text, /changes\s+: 2 edit call\(s\) in 1 turns/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("the status shows a pointer to the result and keeps the text out of the status", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const result = "The answer of the worker. ".repeat(20);
		const job = nativeJob(sessionDir, { backend: "omp", status: "completed", result });
		rt.jobs.set(job.id, job);
		const reply = await statusReply(rt);
		assert.ok(!reply.text.includes(result), "the status shows the whole result of the worker");
		assert.match(
			reply.text,
			new RegExp(`resultSize: ${result.length} characters\\. Read it with wezterm_worker_result\\.`),
		);
		const workers = reply.details.workers as Array<{ result?: string | null }>;
		assert.equal(workers[0]?.result, result, "the details do not hold the whole result");
	} finally {
		await cleanup(rt, dir);
	}
});

test("the status names the length of the result once", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const result = "The answer of the worker. ".repeat(20);
		const job = nativeJob(sessionDir, { backend: "omp", status: "completed", result });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		const matches = text.match(new RegExp(`${result.length} characters`, "g")) ?? [];
		assert.equal(matches.length, 1, "the status names the length of the result once");
	} finally {
		await cleanup(rt, dir);
	}
});

test("the status shows no result line for a worker without a result", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		const job = nativeJob(sessionDir, { backend: "omp", status: "completed", result: null });
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.doesNotMatch(text, /result\s+:/);
		assert.doesNotMatch(text, /wezterm_worker_result/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("the monitor poll copies the count from the transcript to the job", () => {
	const { dir, sessionDir } = makeDirs();
	try {
		writeTranscript(sessionDir, ["edit", "ast_edit", "bash"]);
		const job = nativeJob(sessionDir, { backend: "omp", turns: 0 });
		observeTranscript(job, Date.now());
		assert.equal(job.editCalls, 2);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

const TEN_MIN_MS = 10 * 60 * 1000;

test("a running OMP worker with zero edits for 10 minutes shows a warning", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeTranscript(sessionDir, ["read"]);
		const job = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			startedAt: Date.now() - TEN_MIN_MS,
		});
		rt.jobs.set(job.id, job);
		const text = await statusText(rt);
		assert.match(text, /changes\s+: 0 edit call\(s\) in 1 turns - warning: no edit call in 10 minutes\./);
		assert.match(text, /read its transcript/i);
		assert.match(text, /research task/i);
	} finally {
		await cleanup(rt, dir);
	}
});

test("a running OMP worker below 10 minutes or with edits shows no warning", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeTranscript(sessionDir, ["read"]);
		const fresh = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			startedAt: Date.now() - (TEN_MIN_MS - 2_000),
		});
		rt.jobs.set(fresh.id, fresh);
		assert.doesNotMatch(await statusText(rt), /warning:/);

		writeTranscript(sessionDir, ["edit"]);
		const edited = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			startedAt: Date.now() - 15 * 60 * 1000,
		});
		rt.jobs.set(edited.id, edited);
		assert.doesNotMatch(await statusText(rt), /warning:/);
	} finally {
		await cleanup(rt, dir);
	}
});

test("editsText warns at the exact 10-minute boundary and skips restored runs", () => {
	const base = { status: "running" as const, startedAt: 1_000, restored: false };
	const before = editsText("omp", 0, turnsLabel(4, false), { ...base, now: 1_000 + TEN_MIN_MS - 1 });
	assert.equal(before, "0 edit call(s) in 4 turns");

	const atLimit = editsText("omp", 0, turnsLabel(4, false), { ...base, now: 1_000 + TEN_MIN_MS });
	assert.match(atLimit ?? "", /no edit call in 10 minutes/);

	const restored = editsText("omp", 0, turnsLabel(4, true), {
		...base,
		now: 1_000 + TEN_MIN_MS,
		restored: true,
	});
	assert.equal(restored, "0 edit call(s) in 4 since the restart turns");
});

test("ended, queued, Claude and agy workers show no edit warning", async () => {
	const cases: Array<Partial<Parameters<typeof nativeJob>[1]>> = [
		{ backend: "omp", status: "completed", editCalls: 0, finishedAt: Date.now() },
		{ backend: "omp", status: "failed", editCalls: 0, finishedAt: Date.now() },
		{ backend: "omp", status: "cancelled", editCalls: 0, finishedAt: Date.now() },
		{ backend: "omp", status: "queued", editCalls: 0 },
		{ backend: "claude", status: "running", editCalls: 0 },
		{ backend: "agy", status: "running", editCalls: 0 },
	];
	for (const overrides of cases) {
		const { dir, sessionDir } = makeDirs();
		const { rt } = fakeRuntime(dir, ["w1:p7"]);
		try {
			const job = nativeJob(sessionDir, {
				turns: 5,
				startedAt: Date.now() - 15 * 60 * 1000,
				...overrides,
			});
			rt.jobs.set(job.id, job);
			const text = await statusText(rt);
			assert.doesNotMatch(text, /warning:/);
		} finally {
			await cleanup(rt, dir);
		}
	}
});

test("a resumed OMP run counts source edits and times from its own start", async () => {
	const { dir, sessionDir } = makeDirs();
	const { rt } = fakeRuntime(dir, ["w1:p7"]);
	try {
		writeTranscript(sessionDir, ["edit", "read"]);
		const withSourceEdit = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			baselineTurns: 1,
			startedAt: Date.now() - 15 * 60 * 1000,
		});
		rt.jobs.set(withSourceEdit.id, withSourceEdit);
		assert.doesNotMatch(await statusText(rt), /warning:/);

		writeTranscript(sessionDir, ["read"]);
		const recentResume = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			baselineTurns: 1,
			startedAt: Date.now() - 2 * 60 * 1000,
		});
		rt.jobs.set(recentResume.id, recentResume);
		assert.doesNotMatch(await statusText(rt), /warning:/);

		const oldResume = nativeJob(sessionDir, {
			backend: "omp",
			status: "running",
			baselineTurns: 1,
			startedAt: Date.now() - TEN_MIN_MS,
		});
		rt.jobs.set(oldResume.id, oldResume);
		assert.match(await statusText(rt), /warning: no edit call in 10 minutes\./);
	} finally {
		await cleanup(rt, dir);
	}
});

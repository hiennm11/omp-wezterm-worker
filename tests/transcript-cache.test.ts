import assert from "node:assert/strict";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readCallLedger } from "../extensions/lib/calls.ts";
import { executionsOfRun } from "../extensions/lib/executions.ts";
import type { Job } from "../extensions/lib/job.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { monitorJob } from "../extensions/lib/monitor.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";
import { emptySummary, summarizeSession } from "../extensions/lib/transcript.ts";
import { readTranscriptCached, type TranscriptCache } from "../extensions/lib/transcript-cache.ts";

const line = (obj: unknown) => `${JSON.stringify(obj)}\n`;
const userLine = (id: string, ts: number, text: string) =>
	line({ type: "message", id, timestamp: ts, message: { role: "user", content: [{ type: "text", text }] } });
const textLine = (id: string, ts: number, text: string) =>
	line({
		type: "message",
		id,
		timestamp: ts,
		message: { role: "assistant", content: [{ type: "text", text }] },
	});
const callLine = (id: string, ts: number, callId: string, name: string, args: Record<string, unknown> = {}) =>
	line({
		type: "message",
		id,
		timestamp: ts,
		message: { role: "assistant", content: [{ type: "toolCall", id: callId, name, arguments: args }] },
	});
const resultLine = (id: string, ts: number, toolCallId: string, extra: Record<string, unknown> = {}) =>
	line({ type: "message", id, timestamp: ts, message: { role: "toolResult", toolCallId, ...extra } });

function countingFs() {
	let reads = 0;
	return {
		get reads() {
			return reads;
		},
		fs: {
			stat: (path: string) => statSync(path),
			read: (path: string) => {
				reads += 1;
				return readFileSync(path, "utf8");
			},
		},
	};
}

function makeMonitorSetup(dir: string) {
	const stateDir = join(dir, "state");
	const sessionDir = join(dir, "session");
	mkdirSync(stateDir, { recursive: true });
	mkdirSync(sessionDir, { recursive: true });
	const rt = createRuntime(async () => ({ code: 0, stdout: "[]", stderr: "" }));
	rt.config.stateDir = stateDir;
	const ticks: Array<() => void> = [];
	rt.timers = {
		setInterval(fn) {
			ticks.push(fn);
			return { unref() {} } as NodeJS.Timeout;
		},
	};
	const now = Date.now();
	const job: Job = {
		id: "wz-cache-1",
		label: "cache-test",
		task: "test",
		cwd: dir,
		model: null,
		tools: null,
		status: "running",
		paneId: null,
		tabId: null,
		windowId: null,
		placement: "tab",
		sessionDir,
		sessionFile: null,
		createdAt: now,
		startedAt: now,
		finishedAt: null,
		result: null,
		error: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		worktreeDirty: null,
		pendingStop: null,
		lastActivityAt: now,
		currentTool: null,
		turns: 0,
		baselineTurns: 0,
		usageBaseline: null,
		steers: 0,
		lastTranscriptSize: 0,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: false,
		paneClosed: false,
		editCalls: 0,
	};
	rt.jobs.set(job.id, job);
	monitorJob(rt, job, () => {});
	return { rt, job, sessionDir, ticks };
}

test("two reads of an unchanged file read the content once", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "session.jsonl");
		writeFileSync(file, userLine("u1", 1000, "go") + textLine("a1", 2000, "done"), "utf8");
		const cache: TranscriptCache = new Map();
		const spy = countingFs();

		const first = readTranscriptCached(cache, file, spy.fs);
		const second = readTranscriptCached(cache, file, spy.fs);

		assert.equal(spy.reads, 1);
		assert.equal(first.summary, second.summary);
		assert.equal(first.ledger, second.ledger);
		assert.equal(first.summary.finalText, "done");
		assert.equal(first.ledger.turns, 1);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an append causes one new parse and both monitor timers see the new entry", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const { rt, job, sessionDir, ticks } = makeMonitorSetup(dir);
		const file = join(sessionDir, "session.jsonl");
		writeFileSync(file, userLine("u1", 1000, "go") + callLine("a1", 2000, "c1", "read"), "utf8");

		const cache: TranscriptCache = new Map();
		const spy = countingFs();
		readTranscriptCached(cache, file, spy.fs);
		readTranscriptCached(cache, file, spy.fs);
		assert.equal(spy.reads, 1);

		ticks[0]();
		ticks[1]();
		assert.equal(job.turns, 1);
		assert.equal(job.currentTool, "read");
		assert.equal(executionsOfRun(rt.openDb(), job.id)[0]?.state, "open");
		assert.equal(rt.transcriptCache.has(file), true);

		appendFileSync(file, resultLine("r1", 3000, "c1") + textLine("a2", 4000, "ok"), "utf8");

		readTranscriptCached(cache, file, spy.fs);
		readTranscriptCached(cache, file, spy.fs);
		assert.equal(spy.reads, 2);

		ticks[0]();
		ticks[1]();
		assert.equal(job.turns, 2);
		assert.equal(job.currentTool, null);
		assert.equal(executionsOfRun(rt.openDb(), job.id)[0]?.state, "settled");
		assert.equal(rt.transcriptCache.get(file)?.ledger.turns, 2);

		rt.stopMonitor(job.id);
		rt.closeDb();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a rewrite with the same size and a new mtimeMs causes a new parse", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "session.jsonl");
		const firstContent = textLine("a1", 1000, "alpha");
		const secondContent = textLine("a1", 1000, "bravo");
		assert.equal(Buffer.byteLength(firstContent), Buffer.byteLength(secondContent));

		writeFileSync(file, firstContent, "utf8");
		const cache: TranscriptCache = new Map();
		const spy = countingFs();

		const first = readTranscriptCached(cache, file, spy.fs);
		assert.equal(first.summary.finalText, "alpha");
		assert.equal(spy.reads, 1);

		const oldTime = statSync(file).mtimeMs;
		writeFileSync(file, secondContent, "utf8");
		const nextTime = new Date(oldTime + 5000);
		utimesSync(file, nextTime, nextTime);

		const second = readTranscriptCached(cache, file, spy.fs);
		assert.equal(spy.reads, 2);
		assert.equal(second.summary.finalText, "bravo");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("summary and ledger equal summarizeSession and readCallLedger with cut and invalid lines", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "session.jsonl");
		const content = [
			line({ type: "session", id: "sess-42", timestamp: 1000 }),
			userLine("u1", 1100, "edit file"),
			"{not valid json\n",
			callLine("a1", 1200, "c1", "edit", { command: "apply" }),
			resultLine("r1", 1300, "c1", { toolName: "edit", details: { async: { jobId: "bg_1" } } }),
			line({
				type: "custom_message",
				id: "bg1",
				timestamp: 1400,
				customType: "async-result",
				details: { jobId: "bg_1", status: "completed" },
			}),
			textLine("a2", 1500, "finished"),
			'{"type":"message","id":"cut","message":{"role":"assistant"',
		].join("");
		writeFileSync(file, content, "utf8");

		const cached = readTranscriptCached(new Map(), file);
		assert.deepEqual(cached.summary, summarizeSession(file));
		assert.deepEqual(cached.ledger, readCallLedger(file));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("missing file gives empty values and a later file with that name is read", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "later.jsonl");
		const cache: TranscriptCache = new Map();

		const missing = readTranscriptCached(cache, file);
		assert.deepEqual(missing.summary, emptySummary());
		assert.deepEqual(missing.ledger, readCallLedger(file));
		assert.equal(cache.has(file), false);

		writeFileSync(file, userLine("u1", 1000, "hi") + textLine("a1", 2000, "hello"), "utf8");

		const present = readTranscriptCached(cache, file);
		assert.equal(present.summary.finalText, "hello");
		assert.equal(present.ledger.turns, 1);
		assert.equal(cache.has(file), true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("stat is read before content so growth during read triggers a new parse on the next poll", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "growing.jsonl");
		writeFileSync(file, userLine("u1", 1000, "start"), "utf8");
		const cache: TranscriptCache = new Map();
		const events: string[] = [];
		let reads = 0;
		const fs = {
			stat: (path: string) => {
				events.push("stat");
				return statSync(path);
			},
			read: (path: string) => {
				events.push("read");
				reads += 1;
				const content = readFileSync(path, "utf8");
				if (reads === 1) appendFileSync(path, textLine("a1", 2000, "grew"), "utf8");
				return content;
			},
		};

		const first = readTranscriptCached(cache, file, fs);
		assert.deepEqual(events, ["stat", "read"]);
		assert.equal(first.summary.finalText, null);

		const second = readTranscriptCached(cache, file, fs);
		assert.equal(reads, 2);
		assert.equal(second.summary.finalText, "grew");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the end of a run removes its transcript cache entry", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const { rt, job, sessionDir, ticks } = makeMonitorSetup(dir);
		const file = join(sessionDir, "session.jsonl");
		writeFileSync(file, userLine("u1", 1000, "go"), "utf8");

		ticks[0]();
		ticks[1]();
		assert.equal(rt.transcriptCache.has(file), true);

		await finalizeJob(rt, job, "completed", null, "done");
		assert.equal(rt.transcriptCache.has(file), false);
		assert.equal(rt.transcriptCache.size, 0);

		rt.closeDb();
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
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

function line(obj: unknown): string {
	return `${JSON.stringify(obj)}\n`;
}

function makeJob(dir: string, sessionDir: string): Job {
	const now = Date.now();
	return {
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
}

test("two reads of an unchanged file read the content once", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-tcache-"));
	try {
		const file = join(dir, "session.jsonl");
		writeFileSync(
			file,
			line({ type: "message", id: "u1", timestamp: 1000, message: { role: "user", content: [{ type: "text", text: "go" }] } }) +
				line({ type: "message", id: "a1", timestamp: 2000, message: { role: "assistant", content: [{ type: "text", text: "done" }] } }),
			"utf8",
		);
		const cache: TranscriptCache = new Map();
		let reads = 0;
		const fs = {
			stat: (path: string) => statSync(path),
			read: (path: string) => {
				reads += 1;
				return readFileSync(path, "utf8");
			},
		};

		const first = readTranscriptCached(cache, file, fs);
		const second = readTranscriptCached(cache, file, fs);

		assert.equal(reads, 1);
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
		const stateDir = join(dir, "state");
		const sessionDir = join(dir, "session");
		mkdirSync(stateDir, { recursive: true });
		mkdirSync(sessionDir, { recursive: true });
		const file = join(sessionDir, "session.jsonl");
		writeFileSync(
			file,
			line({ type: "message", id: "u1", timestamp: 1000, message: { role: "user", content: [{ type: "text", text: "go" }] } }) +
				line({
					type: "message",
					id: "a1",
					timestamp: 2000,
					message: { role: "assistant", content: [{ type: "toolCall", id: "c1", name: "read", arguments: {} }] },
				}),
			"utf8",
		);

		const cache: TranscriptCache = new Map();
		let reads = 0;
		const fs = {
			stat: (path: string) => statSync(path),
			read: (path: string) => {
				reads += 1;
				return readFileSync(path, "utf8");
			},
		};
		readTranscriptCached(cache, file, fs);
		readTranscriptCached(cache, file, fs);
		assert.equal(reads, 1);

		const rt = createRuntime(async () => ({ code: 0, stdout: "[]", stderr: "" }));
		rt.config.stateDir = stateDir;
		const ticks: Array<() => void> = [];
		rt.timers = {
			setInterval(fn) {
				ticks.push(fn);
				return { unref() {} } as NodeJS.Timeout;
			},
		};
		const job = makeJob(dir, sessionDir);
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});

		ticks[0]();
		ticks[1]();
		assert.equal(job.turns, 1);
		assert.equal(job.currentTool, "read");
		assert.equal(executionsOfRun(rt.openDb(), job.id)[0]?.state, "open");
		assert.equal(rt.transcriptCache.has(file), true);

		appendFileSync(
			file,
			line({ type: "message", id: "r1", timestamp: 3000, message: { role: "toolResult", toolCallId: "c1", content: [] } }) +
				line({ type: "message", id: "a2", timestamp: 4000, message: { role: "assistant", content: [{ type: "text", text: "ok" }] } }),
			"utf8",
		);

		readTranscriptCached(cache, file, fs);
		readTranscriptCached(cache, file, fs);
		assert.equal(reads, 2);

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
		const firstContent = line({
			type: "message",
			id: "a1",
			timestamp: 1000,
			message: { role: "assistant", content: [{ type: "text", text: "alpha" }] },
		});
		const secondContent = line({
			type: "message",
			id: "a1",
			timestamp: 1000,
			message: { role: "assistant", content: [{ type: "text", text: "bravo" }] },
		});
		assert.equal(Buffer.byteLength(firstContent), Buffer.byteLength(secondContent));

		writeFileSync(file, firstContent, "utf8");
		const cache: TranscriptCache = new Map();
		let reads = 0;
		const fs = {
			stat: (path: string) => statSync(path),
			read: (path: string) => {
				reads += 1;
				return readFileSync(path, "utf8");
			},
		};

		const first = readTranscriptCached(cache, file, fs);
		assert.equal(first.summary.finalText, "alpha");
		assert.equal(reads, 1);

		const oldTime = statSync(file).mtimeMs;
		writeFileSync(file, secondContent, "utf8");
		const nextTime = new Date(oldTime + 5000);
		utimesSync(file, nextTime, nextTime);

		const second = readTranscriptCached(cache, file, fs);
		assert.equal(reads, 2);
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
			line({ type: "message", id: "u1", timestamp: 1100, message: { role: "user", content: [{ type: "text", text: "edit file" }] } }),
			"{not valid json\n",
			line({
				type: "message",
				id: "a1",
				timestamp: 1200,
				message: {
					role: "assistant",
					content: [
						{ type: "text", text: "editing" },
						{ type: "toolCall", id: "c1", name: "edit", arguments: { command: "apply" } },
					],
				},
			}),
			line({
				type: "message",
				id: "r1",
				timestamp: 1300,
				message: {
					role: "toolResult",
					toolCallId: "c1",
					toolName: "edit",
					details: { async: { jobId: "bg_1" } },
				},
			}),
			line({
				type: "custom_message",
				id: "bg1",
				timestamp: 1400,
				customType: "async-result",
				details: { jobId: "bg_1", status: "completed" },
			}),
			line({ type: "message", id: "a2", timestamp: 1500, message: { role: "assistant", content: [{ type: "text", text: "finished" }] } }),
			'{"type":"message","id":"cut","message":{"role":"assistant"',
		].join("");
		writeFileSync(file, content, "utf8");

		const cache: TranscriptCache = new Map();
		const cached = readTranscriptCached(cache, file);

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

		writeFileSync(
			file,
			line({ type: "message", id: "u1", timestamp: 1000, message: { role: "user", content: [{ type: "text", text: "hi" }] } }) +
				line({ type: "message", id: "a1", timestamp: 2000, message: { role: "assistant", content: [{ type: "text", text: "hello" }] } }),
			"utf8",
		);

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
		writeFileSync(
			file,
			line({ type: "message", id: "u1", timestamp: 1000, message: { role: "user", content: [{ type: "text", text: "start" }] } }),
			"utf8",
		);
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
				if (reads === 1) {
					appendFileSync(
						path,
						line({ type: "message", id: "a1", timestamp: 2000, message: { role: "assistant", content: [{ type: "text", text: "grew" }] } }),
						"utf8",
					);
				}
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
		const stateDir = join(dir, "state");
		const sessionDir = join(dir, "session");
		mkdirSync(stateDir, { recursive: true });
		mkdirSync(sessionDir, { recursive: true });
		const file = join(sessionDir, "session.jsonl");
		writeFileSync(
			file,
			line({ type: "message", id: "u1", timestamp: 1000, message: { role: "user", content: [{ type: "text", text: "go" }] } }),
			"utf8",
		);

		const rt = createRuntime(async () => ({ code: 0, stdout: "[]", stderr: "" }));
		rt.config.stateDir = stateDir;
		const ticks: Array<() => void> = [];
		rt.timers = {
			setInterval(fn) {
				ticks.push(fn);
				return { unref() {} } as NodeJS.Timeout;
			},
		};
		const job = makeJob(dir, sessionDir);
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});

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

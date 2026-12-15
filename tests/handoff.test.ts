import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { appendChannelNote } from "../extensions/lib/channel-store.ts";
import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { createEvent, recordHandling, recordResultEvent } from "../extensions/lib/events.ts";
import { appendPromotedFact } from "../extensions/lib/facts-store.ts";
import {
	MAX_ACKNOWLEDGED_WORKERS,
	MAX_RESULT_CHARS,
	renderHandoffNote,
} from "../extensions/lib/handoff-note.ts";
import { collectHandoffData, openReadOnlyDatabase } from "../extensions/lib/handoff-source.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { runHandoff } from "../scripts/handoff.ts";

function makeTempDir(prefix: string): string {
	return mkdtempSync(join(tmpdir(), prefix));
}

function makeJob(dir: string, id: string, overrides: Partial<Job> = {}): Job {
	const now = overrides.createdAt ?? 1_700_000_000_000;
	const sessionDir = join(dir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return {
		...freshRunState(now),
		id,
		label: `label-${id}`,
		task: `task for ${id}`,
		cwd: dir,
		model: null,
		tools: null,
		placement: "tab",
		sessionDir,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: false,
		backend: "omp",
		...overrides,
	};
}

function writeTranscript(file: string, userMessages: string[]): void {
	const lines = userMessages.map((text) =>
		JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }),
	);
	writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
}

function sectionOf(note: string, heading: string): string {
	const marker = `## ${heading}\n`;
	const start = note.indexOf(marker);
	assert.notEqual(start, -1, `missing heading: ${heading}`);
	const after = note.slice(start + marker.length);
	const next = after.indexOf("\n## ");
	return (next === -1 ? after : after.slice(0, next)).trim();
}

test("fails when no owner session exists in the database", () => {
	const stateDir = makeTempDir("handoff-empty-");
	const db = openDatabase(databaseFile(stateDir));
	db.close();

	assert.throws(
		() =>
			collectHandoffData({
				stateDir,
				sessionsDir: join(stateDir, "omp-sessions"),
				now: 1_700_000_000_000,
			}),
		/no owner session/i,
	);
});

test("lists both candidate sessions and exits with code 1 when two are active in 24h", () => {
	const stateDir = makeTempDir("handoff-two-");
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	acquireOwnership(db, taskKey("w-1"), "sess-alpha", 100, "t1", now - 1000);
	acquireOwnership(db, taskKey("w-2"), "sess-beta", 101, "t2", now - 2000);
	db.close();

	const out: string[] = [];
	const err: string[] = [];
	const code = runHandoff(["--state-dir", stateDir, "--sessions-dir", join(stateDir, "omp")], {
		now,
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line),
	});
	assert.equal(code, 1);
	const combined = [...out, ...err].join("\n");
	assert.match(combined, /sess-alpha/);
	assert.match(combined, /sess-beta/);
});

test("missing transcript changes only section 9", () => {
	const stateDir = makeTempDir("handoff-transcript-");
	const sessionsDir = join(stateDir, "omp-sessions");
	mkdirSync(sessionsDir, { recursive: true });
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	acquireOwnership(db, taskKey("w-1"), "sess-1", 100, "t1", now - 5000);
	const job = makeJob(stateDir, "w-1", { status: "running", createdAt: now - 5000 });
	persistRuns(db, "sess-1", [job]);
	db.close();

	const withoutTranscript = renderHandoffNote(
		collectHandoffData({ stateDir, sessionsDir, sessionId: "sess-1", now }),
		now,
	);
	assert.equal(sectionOf(withoutTranscript, "Recent user messages"), "transcript not found");

	const transcriptFile = join(sessionsDir, "2026-01-01_sess-1.jsonl");
	writeTranscript(transcriptFile, ["First prompt", "Second prompt"]);
	const withTranscript = renderHandoffNote(
		collectHandoffData({ stateDir, sessionsDir, sessionId: "sess-1", now }),
		now,
	);
	assert.match(sectionOf(withTranscript, "Recent user messages"), /This text is not filtered for secrets\./);
	assert.match(sectionOf(withTranscript, "Recent user messages"), /Second prompt/);

	for (const heading of [
		"Rules for the successor",
		"Pending",
		"Running workers",
		"Finished workers whose events are not acknowledged",
		"Acknowledged workers",
		"Promoted facts",
		"Channel notes",
	]) {
		assert.equal(sectionOf(withoutTranscript, heading), sectionOf(withTranscript, heading));
	}
});

test("fails with a clear message when docs/successor-rules.md is missing", () => {
	const stateDir = makeTempDir("handoff-rules-");
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	acquireOwnership(db, taskKey("w-1"), "sess-1", 100, "t1", now - 1000);
	db.close();

	assert.throws(
		() =>
			collectHandoffData({
				stateDir,
				sessionsDir: join(stateDir, "omp"),
				sessionId: "sess-1",
				rulesFile: join(stateDir, "docs", "successor-rules.md"),
				now,
			}),
		/successor-rules\.md/i,
	);
});

test("cuts a 5000-character result to exactly 4000 characters", () => {
	const stateDir = makeTempDir("handoff-cut-");
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	acquireOwnership(db, taskKey("w-long"), "sess-1", 100, "t1", now - 2000);
	const longResult = "A".repeat(5000);
	const transcriptFile = join(stateDir, "worker-long.jsonl");
	writeTranscript(transcriptFile, ["task"]);
	const job = makeJob(stateDir, "w-long", {
		status: "completed",
		finishedAt: now - 1000,
		result: longResult,
		sessionFile: transcriptFile,
	});
	persistRuns(db, "sess-1", [job]);
	recordResultEvent(db, "w-long", now - 1000);
	db.close();

	const data = collectHandoffData({ stateDir, sessionsDir: join(stateDir, "omp"), sessionId: "sess-1", now });
	const note = renderHandoffNote(data, now);
	const section = sectionOf(note, "Finished workers whose events are not acknowledged");
	const matches = section.match(/A+/g) ?? [];
	const longest = matches.reduce((max, item) => Math.max(max, item.length), 0);
	assert.equal(longest, MAX_RESULT_CHARS);
	assert.equal(longest, 4000);
	assert.ok(section.includes(transcriptFile));
});

test("limits acknowledged workers to the 10 newest of 12 runs", () => {
	const stateDir = makeTempDir("handoff-ack-");
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	const jobs: Job[] = [];
	for (let i = 1; i <= 12; i += 1) {
		const id = `w-${String(i).padStart(2, "0")}`;
		acquireOwnership(db, taskKey(id), "sess-1", 100, "t1", now - 20_000 + i * 100);
		jobs.push(
			makeJob(stateDir, id, {
				status: "completed",
				createdAt: now - 20_000 + i * 100,
				finishedAt: now - 10_000 + i * 100,
				worktreeBranch: `branch-${i}`,
			}),
		);
		const ev = recordResultEvent(db, id, now - 10_000 + i * 100);
		recordHandling(db, ev.id, "accepted", null, "sess-1", 1, now - 5_000 + i * 100);
	}
	persistRuns(db, "sess-1", jobs);
	db.close();

	const data = collectHandoffData({ stateDir, sessionsDir: join(stateDir, "omp"), sessionId: "sess-1", now });
	const note = renderHandoffNote(data, now);
	const section = sectionOf(note, "Acknowledged workers");
	const lines = section.split("\n").filter((line) => line.trim().length > 0);
	assert.equal(lines.length, MAX_ACKNOWLEDGED_WORKERS);
	assert.equal(lines.length, 10);
	assert.ok(section.includes("w-12"));
	assert.ok(!section.includes("w-01"));
	assert.ok(!section.includes("w-02"));
});

test("shows none for every empty section", () => {
	const stateDir = makeTempDir("handoff-none-");
	const sessionsDir = join(stateDir, "omp-sessions");
	mkdirSync(sessionsDir, { recursive: true });
	const now = 1_700_000_000_000;
	const db = openDatabase(databaseFile(stateDir));
	acquireOwnership(db, taskKey("w-none"), "sess-empty", 100, "t1", now - 1000);
	db.close();
	writeFileSync(join(sessionsDir, "2026-01-01_sess-empty.jsonl"), "", "utf8");

	const data = collectHandoffData({ stateDir, sessionsDir, sessionId: "sess-empty", now });
	const note = renderHandoffNote(data, now);
	for (const heading of [
		"Pending",
		"Running workers",
		"Finished workers whose events are not acknowledged",
		"Acknowledged workers",
		"Promoted facts",
		"Channel notes",
		"Recent user messages",
	]) {
		assert.equal(sectionOf(note, heading), "none", `expected none for ${heading}`);
	}
});

test("running agy worker without a transcript shows no transcript file recorded and database is read-only", () => {
	const stateDir = makeTempDir("handoff-agy-");
	const sessionsDir = join(stateDir, "omp-sessions");
	mkdirSync(sessionsDir, { recursive: true });
	const now = 1_700_000_000_000;
	const dbFile = databaseFile(stateDir);
	const db = openDatabase(dbFile);
	acquireOwnership(db, taskKey("w-agy"), "sess-agy", 100, "t1", now - 5000);
	const job = makeJob(stateDir, "w-agy", {
		status: "running",
		backend: "agy",
		sessionFile: null,
		worktreePath: join(stateDir, "wt-agy"),
		worktreeBranch: "feat/agy",
	});
	persistRuns(db, "sess-agy", [job]);
	createEvent(db, "ev-ni", "k-ni", "w-agy", "needs_input", "needs_input", '{"q":"ok?"}', true, now - 2000);
	db.close();

	appendPromotedFact(stateDir, "sess-agy", { key: "api", text: "port 8080", writer: "main", at: now - 3000 });
	appendChannelNote(job.sessionDir, "worker", { runId: "w-agy", text: "working on tests", at: now - 1000 });

	const roHandle = openReadOnlyDatabase(dbFile);
	try {
		assert.throws(
			() => roHandle.exec("INSERT INTO meta (key, value) VALUES ('probe', 'write')"),
			/readonly/i,
		);
	} finally {
		roHandle.close();
	}

	chmodSync(dbFile, 0o444);
	const mtimeBefore = statSync(dbFile).mtimeMs;
	try {
		const out: string[] = [];
		const code = runHandoff(
			["--state-dir", stateDir, "--sessions-dir", sessionsDir, "--session", "sess-agy"],
			{
				now,
				stdout: (line) => out.push(line),
				stderr: () => {},
			},
		);
		assert.equal(code, 0);
		assert.equal(statSync(dbFile).mtimeMs, mtimeBefore);

		const outPath = join(stateDir, "handoff", "sess-agy.md");
		assert.ok(existsSync(outPath));
		const written = readFileSync(outPath, "utf8");
		assert.match(sectionOf(written, "Running workers"), /no transcript file recorded/);
		assert.match(sectionOf(written, "Pending"), /needs_input/);
		assert.match(sectionOf(written, "Promoted facts"), /api.*port 8080/);
		assert.match(sectionOf(written, "Channel notes"), /working on tests/);
		const joinedOut = out.join("\n");
		assert.ok(joinedOut.includes(`agy -i "Read ${outPath} and continue as the successor session"`));
		assert.ok(joinedOut.includes(`claude "Read ${outPath} and continue as the successor session"`));
	} finally {
		chmodSync(dbFile, 0o644);
	}
});

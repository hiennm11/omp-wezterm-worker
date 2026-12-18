import assert from "node:assert/strict";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	statSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { appendChannelNote } from "../extensions/lib/channel-store.ts";
import { databaseFile, type LifecycleDb, openDatabase } from "../extensions/lib/db.ts";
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

const NOW = 1_700_000_000_000;
const EMPTY_HEADINGS = [
	"Pending",
	"Running workers",
	"Finished workers whose events are not acknowledged",
	"Acknowledged workers",
	"Promoted facts",
	"Channel notes",
	"Recent user messages",
];

function makeFixture(prefix: string, init?: (db: LifecycleDb, dir: string) => void) {
	const stateDir = mkdtempSync(join(tmpdir(), prefix));
	const sessionsDir = join(stateDir, "omp");
	mkdirSync(sessionsDir, { recursive: true });
	const db = openDatabase(databaseFile(stateDir));
	try {
		init?.(db, stateDir);
	} finally {
		db.close();
	}
	return { stateDir, sessionsDir };
}

function makeJob(dir: string, id: string, overrides: Partial<Job> = {}): Job {
	const sessionDir = join(dir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return {
		...freshRunState(overrides.createdAt ?? NOW),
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

function writeTranscript(file: string, userMessages: string[], headerCwd?: string, mtimeMs?: number): void {
	const lines = headerCwd ? [JSON.stringify({ type: "session", id: "h", cwd: headerCwd })] : [];
	for (const text of userMessages) {
		lines.push(
			JSON.stringify({ type: "message", message: { role: "user", content: [{ type: "text", text }] } }),
		);
	}
	writeFileSync(file, `${lines.join("\n")}\n`, "utf8");
	if (mtimeMs !== undefined) utimesSync(file, new Date(mtimeMs), new Date(mtimeMs));
}

function sectionOf(note: string, heading: string): string {
	const marker = `## ${heading}\n`;
	const start = note.indexOf(marker);
	assert.notEqual(start, -1, `missing heading: ${heading}`);
	const after = note.slice(start + marker.length);
	const next = after.indexOf("\n## ");
	return (next === -1 ? after : after.slice(0, next)).trim();
}

function renderFor(stateDir: string, sessionsDir: string, sessionId: string): string {
	return renderHandoffNote(collectHandoffData({ stateDir, sessionsDir, sessionId, now: NOW }), NOW);
}

function runCli(argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = runHandoff(argv, { now: NOW, stdout: (l) => out.push(l), stderr: (l) => err.push(l) });
	return { code, out: out.join("\n"), err: err.join("\n") };
}

test("fails when no owner session exists in the database", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-empty-");
	assert.throws(() => collectHandoffData({ stateDir, sessionsDir, now: NOW }), /no owner session/i);
});

test("two sessions in cwd bucket 1 hour apart picks the newest", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-1h-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-old", 100, "t1", NOW - 3_700_000);
		acquireOwnership(db, taskKey("w-2"), "sess-new", 101, "t2", NOW - 1000);
	});
	const cwd = join(stateDir, "repo");
	writeTranscript(join(sessionsDir, "2026-01-01_sess-old.jsonl"), ["old"], cwd, NOW - 3_600_000);
	writeTranscript(join(sessionsDir, "2026-01-01_sess-new.jsonl"), ["new"], cwd, NOW - 1000);
	const { code, out } = runCli(["--state-dir", stateDir, "--sessions-dir", sessionsDir, "--cwd", cwd]);
	assert.equal(code, 0);
	assert.match(out, /Session: sess-new/);
});

test("two sessions in cwd bucket 5 minutes apart lists both and exits with code 1", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-5m-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-alpha", 100, "t1", NOW - 300_000);
		acquireOwnership(db, taskKey("w-2"), "sess-beta", 101, "t2", NOW - 1000);
	});
	const cwd = join(stateDir, "repo");
	writeTranscript(join(sessionsDir, "2026-01-01_sess-alpha.jsonl"), ["a"], cwd, NOW - 300_000);
	writeTranscript(join(sessionsDir, "2026-01-01_sess-beta.jsonl"), ["b"], cwd, NOW - 1000);
	const { code, err } = runCli(["--state-dir", stateDir, "--sessions-dir", sessionsDir, "--cwd", cwd]);
	assert.equal(code, 1);
	assert.match(err, /sess-alpha/);
	assert.match(err, /sess-beta/);
});

test("session in another bucket never wins by default", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-other-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-other", 100, "t1", NOW - 1000);
	});
	writeTranscript(
		join(sessionsDir, "2026-01-01_sess-other.jsonl"),
		["other"],
		join(stateDir, "other-repo"),
		NOW - 1000,
	);
	const { code, err } = runCli([
		"--state-dir",
		stateDir,
		"--sessions-dir",
		sessionsDir,
		"--cwd",
		join(stateDir, "my-repo"),
	]);
	assert.equal(code, 1);
	assert.match(err, /matched the current directory/i);
});

test("filters automatic messages and prints omitted count when above 0", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-auto-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-auto", 100, "t1", NOW - 1000);
	});
	writeTranscript(join(sessionsDir, "2026-01-01_sess-auto.jsonl"), [
		"First typed prompt",
		"Async worker w-1 completed",
		"<system-notice>event wake</system-notice>",
		"Second typed prompt",
		"Async worker w-2 failed",
	]);
	const sec = sectionOf(renderFor(stateDir, sessionsDir, "sess-auto"), "Recent user messages");
	assert.match(sec, /This text is not filtered for secrets\./);
	assert.match(sec, /3 automatic worker messages are omitted\./);
	assert.match(sec, /First typed prompt/);
	assert.match(sec, /Second typed prompt/);
	assert.doesNotMatch(sec, /Async worker w-1/);
	assert.doesNotMatch(sec, /<system-notice>/);
});

test("transcript with no automatic message has no omitted line", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-noauto-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-plain", 100, "t1", NOW - 1000);
	});
	writeTranscript(join(sessionsDir, "2026-01-01_sess-plain.jsonl"), ["Only typed prompt"]);
	const sec = sectionOf(renderFor(stateDir, sessionsDir, "sess-plain"), "Recent user messages");
	assert.match(sec, /Only typed prompt/);
	assert.doesNotMatch(sec, /automatic worker messages are omitted/);
});

test("missing transcript changes only section 9", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-transcript-", (db, dir) => {
		acquireOwnership(db, taskKey("w-1"), "sess-1", 100, "t1", NOW - 5000);
		persistRuns(db, "sess-1", [makeJob(dir, "w-1", { status: "running", createdAt: NOW - 5000 })]);
	});
	const without = renderFor(stateDir, sessionsDir, "sess-1");
	assert.equal(sectionOf(without, "Recent user messages"), "transcript not found");
	writeTranscript(join(sessionsDir, "2026-01-01_sess-1.jsonl"), ["First prompt", "Second prompt"]);
	const withFile = renderFor(stateDir, sessionsDir, "sess-1");
	assert.match(sectionOf(withFile, "Recent user messages"), /Second prompt/);
	for (const h of ["Rules for the successor", ...EMPTY_HEADINGS.slice(0, 6)]) {
		assert.equal(sectionOf(without, h), sectionOf(withFile, h));
	}
});

test("fails with a clear message when docs/successor-rules.md is missing", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-rules-", (db) => {
		acquireOwnership(db, taskKey("w-1"), "sess-1", 100, "t1", NOW - 1000);
	});
	assert.throws(
		() =>
			collectHandoffData({
				stateDir,
				sessionsDir,
				sessionId: "sess-1",
				rulesFile: join(stateDir, "docs", "successor-rules.md"),
				now: NOW,
			}),
		/successor-rules\.md/i,
	);
});

test("cuts a 10000-character result to exactly 8000 characters", () => {
	let transcriptFile = "";
	const { stateDir, sessionsDir } = makeFixture("handoff-cut-", (db, dir) => {
		acquireOwnership(db, taskKey("w-long"), "sess-1", 100, "t1", NOW - 2000);
		transcriptFile = join(dir, "worker-long.jsonl");
		writeTranscript(transcriptFile, ["task"]);
		persistRuns(db, "sess-1", [
			makeJob(dir, "w-long", {
				status: "completed",
				finishedAt: NOW - 1000,
				result: "A".repeat(10000),
				sessionFile: transcriptFile,
			}),
		]);
		recordResultEvent(db, "w-long", NOW - 1000);
	});
	const sec = sectionOf(
		renderFor(stateDir, sessionsDir, "sess-1"),
		"Finished workers whose events are not acknowledged",
	);
	assert.equal(
		(sec.match(/A+/g) ?? []).reduce((m, s) => Math.max(m, s.length), 0),
		MAX_RESULT_CHARS,
	);
	assert.ok(sec.includes(transcriptFile));
});

test("limits acknowledged workers to the 10 newest of 12 runs", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-ack-", (db, dir) => {
		const jobs: Job[] = [];
		for (let i = 1; i <= 12; i += 1) {
			const id = `w-${String(i).padStart(2, "0")}`;
			acquireOwnership(db, taskKey(id), "sess-1", 100, "t1", NOW - 20_000 + i * 100);
			jobs.push(
				makeJob(dir, id, {
					status: "completed",
					createdAt: NOW - 20_000 + i * 100,
					finishedAt: NOW - 10_000 + i * 100,
					worktreeBranch: `branch-${i}`,
				}),
			);
			const ev = recordResultEvent(db, id, NOW - 10_000 + i * 100);
			recordHandling(db, ev.id, "accepted", null, "sess-1", 1, NOW - 5_000 + i * 100);
		}
		persistRuns(db, "sess-1", jobs);
	});
	const sec = sectionOf(renderFor(stateDir, sessionsDir, "sess-1"), "Acknowledged workers");
	assert.equal(sec.split("\n").filter((l) => l.trim()).length, MAX_ACKNOWLEDGED_WORKERS);
	assert.ok(sec.includes("w-12") && !sec.includes("w-01") && !sec.includes("w-02"));
});

test("shows none for every empty section", () => {
	const { stateDir, sessionsDir } = makeFixture("handoff-none-", (db) => {
		acquireOwnership(db, taskKey("w-none"), "sess-empty", 100, "t1", NOW - 1000);
	});
	writeFileSync(join(sessionsDir, "2026-01-01_sess-empty.jsonl"), "", "utf8");
	const note = renderFor(stateDir, sessionsDir, "sess-empty");
	for (const h of EMPTY_HEADINGS) assert.equal(sectionOf(note, h), "none");
});

test("running agy worker without a transcript shows no transcript file recorded and database is read-only", () => {
	let job!: Job;
	const { stateDir, sessionsDir } = makeFixture("handoff-agy-", (db, dir) => {
		acquireOwnership(db, taskKey("w-agy"), "sess-agy", 100, "t1", NOW - 5000);
		job = makeJob(dir, "w-agy", {
			status: "running",
			backend: "agy",
			sessionFile: null,
			worktreePath: join(dir, "wt-agy"),
			worktreeBranch: "feat/agy",
		});
		persistRuns(db, "sess-agy", [job]);
		createEvent(db, "ev-ni", "k-ni", "w-agy", "needs_input", "needs_input", '{"q":"ok?"}', true, NOW - 2000);
	});
	appendPromotedFact(stateDir, "sess-agy", { key: "api", text: "port 8080", writer: "main", at: NOW - 3000 });
	appendChannelNote(job.sessionDir, "worker", { runId: "w-agy", text: "working on tests", at: NOW - 1000 });

	const dbFile = databaseFile(stateDir);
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
		const { code, out } = runCli([
			"--state-dir",
			stateDir,
			"--sessions-dir",
			sessionsDir,
			"--session",
			"sess-agy",
		]);
		assert.equal(code, 0);
		assert.equal(statSync(dbFile).mtimeMs, mtimeBefore);
		const outPath = join(stateDir, "handoff", "sess-agy.md");
		assert.ok(existsSync(outPath));
		const written = readFileSync(outPath, "utf8");
		assert.match(sectionOf(written, "Running workers"), /no transcript file recorded/);
		assert.match(sectionOf(written, "Pending"), /needs_input/);
		assert.match(sectionOf(written, "Promoted facts"), /api.*port 8080/);
		assert.match(sectionOf(written, "Channel notes"), /working on tests/);
		assert.ok(out.includes(`agy -i "Read ${outPath} and continue as the successor session"`));
		assert.ok(out.includes(`claude "Read ${outPath} and continue as the successor session"`));
	} finally {
		chmodSync(dbFile, 0o644);
	}
});

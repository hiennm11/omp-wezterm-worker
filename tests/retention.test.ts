import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { databaseFile, type LifecycleDb, openDatabase } from "../extensions/lib/db.ts";
import { createEvent, recordHandling, recordResultEvent } from "../extensions/lib/events.ts";
import {
	createGroup,
	markDisposing,
	markExecutionUnknown,
	readGroup,
	reserveExecution,
} from "../extensions/lib/groups.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { isSafeSessionChild, MS_PER_DAY, runRetentionPlan } from "../extensions/lib/retention.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { confirmStopIntent, recordStopIntent } from "../extensions/lib/stop-intent.ts";
import { runRetention } from "../scripts/retention.ts";

const NOW = 1_750_000_000_000;
const OLD = NOW - 40 * MS_PER_DAY;
const RECENT = NOW - 5 * MS_PER_DAY;

function makeState(prefix: string, init?: (db: LifecycleDb, stateDir: string) => void): string {
	const stateDir = mkdtempSync(join(tmpdir(), prefix));
	mkdirSync(join(stateDir, "sessions"), { recursive: true });
	const db = openDatabase(databaseFile(stateDir));
	try {
		init?.(db, stateDir);
	} finally {
		db.close();
	}
	return stateDir;
}

function addRun(
	db: LifecycleDb,
	stateDir: string,
	id: string,
	overrides: Partial<Job> & { dirName?: string } = {},
): string {
	const { dirName = id, ...rest } = overrides;
	const sessionDir = join(stateDir, "sessions", dirName);
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "transcript.jsonl"), `{"id":"${id}"}\n`, "utf8");
	const job: Job = {
		...freshRunState(OLD),
		id,
		label: `label-${id}`,
		task: `task-${id}`,
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "tab",
		sessionDir,
		sessionFile: join(sessionDir, "transcript.jsonl"),
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		status: "completed",
		finishedAt: OLD,
		backend: "omp",
		...rest,
	};
	persistRuns(db, null, [job]);
	return sessionDir;
}

function runCli(argv: string[]) {
	const out: string[] = [];
	const err: string[] = [];
	const code = runRetention(argv, {
		now: NOW,
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line),
	});
	return { code, out: out.join("\n"), err: err.join("\n") };
}

test("dry run changes no file and no database row and prints total size", () => {
	const stateDir = makeState("ret-dry-", (db, dir) => {
		const sDir = addRun(db, dir, "old-1");
		createGroup(db, "g-old-1", sDir, OLD);
	});
	const res = runCli(["--state-dir", stateDir, "--older-than-days", "30"]);
	assert.equal(res.code, 0, res.err);
	assert.match(res.out, /old-1/);
	assert.match(res.out, /delete/);
	assert.match(res.out, /Total size:/);
	assert.equal(existsSync(join(stateDir, "sessions", "old-1")), true);
	const db = openDatabase(databaseFile(stateDir));
	try {
		const count = db.handle.prepare("SELECT COUNT(*) AS n FROM runs").get() as { n: number };
		assert.equal(count.n, 1);
	} finally {
		db.close();
	}
});

test("keeps directory for each keep condition of step 7 and unknown directory of step 8", () => {
	const stateDir = makeState("ret-keep-", (db, dir) => {
		addRun(db, dir, "r-running", { status: "running", finishedAt: OLD });
		addRun(db, dir, "r-recent", { finishedAt: RECENT });
		addRun(db, dir, "r-no-end", { status: "completed", finishedAt: null });

		addRun(db, dir, "r-event");
		recordResultEvent(db, "r-event", OLD);

		addRun(db, dir, "r-stop");
		recordStopIntent(db, "si-1", "r-stop", "cancelled", "stop", OLD);

		const wtDir = join(dir, "worktrees", "wt-exists");
		mkdirSync(wtDir, { recursive: true });
		addRun(db, dir, "r-wt", { worktreePath: wtDir });

		const gHeldDir = addRun(db, dir, "r-held");
		createGroup(db, "g-held", gHeldDir, OLD);
		reserveExecution(db, "g-held", "r-held", OLD);

		const gUnkDir = addRun(db, dir, "r-gunk");
		createGroup(db, "g-unk", gUnkDir, OLD);
		markExecutionUnknown(db, "g-unk", OLD);

		const gDispDir = addRun(db, dir, "r-gdisp");
		createGroup(db, "g-disp", gDispDir, OLD);
		markDisposing(db, "g-disp", OLD);

		addRun(db, dir, "r-codex", { backend: "codex" });

		const orphanDir = join(dir, "sessions", "orphan-dir");
		mkdirSync(orphanDir, { recursive: true });
		writeFileSync(join(orphanDir, "note.txt"), "hello", "utf8");
	});

	const report = runRetentionPlan({ stateDir, olderThanDays: 30, apply: false, now: NOW });
	const byName = new Map(report.entries.map((entry) => [entry.name, entry]));
	for (const name of [
		"r-running",
		"r-recent",
		"r-no-end",
		"r-event",
		"r-stop",
		"r-wt",
		"r-held",
		"r-gunk",
		"r-gdisp",
		"r-codex",
		"orphan-dir",
	]) {
		const entry = byName.get(name);
		assert.ok(entry, `missing entry ${name}`);
		assert.equal(entry.decision, "keep", `${name} must be kept`);
	}
	assert.equal(byName.get("orphan-dir")?.reason, "unknown");
});

test("apply removes only old eligible directory, keeps all run rows, and toggles disposing", () => {
	const stateDir = makeState("ret-apply-", (db, dir) => {
		const oldDir = addRun(db, dir, "old-ok");
		createGroup(db, "g-old-ok", oldDir, OLD);
		const ev = recordResultEvent(db, "old-ok", OLD);
		recordHandling(db, ev.id, "accepted", "done", "owner-1", 1, OLD);
		recordStopIntent(db, "si-done", "old-ok", "cancelled", "stop", OLD);
		confirmStopIntent(db, "si-done", OLD);

		addRun(db, dir, "new-keep", { finishedAt: RECENT });
	});

	let disposingDuringDelete = false;
	const report = runRetentionPlan({
		stateDir,
		olderThanDays: 30,
		apply: true,
		now: NOW,
		removeDir(dirPath) {
			const checkDb = openDatabase(databaseFile(stateDir));
			try {
				disposingDuringDelete = readGroup(checkDb, "g-old-ok")?.disposing === true;
			} finally {
				checkDb.close();
			}
			assert.equal(dirPath, join(stateDir, "sessions", "old-ok"));
		},
	});
	assert.equal(disposingDuringDelete, true);
	assert.equal(report.failedCount, 0);

	// Now run real CLI with --apply to verify actual disk removal and preserved rows.
	const res = runCli(["--state-dir", stateDir, "--older-than-days", "30", "--apply"]);
	assert.equal(res.code, 0, res.err);
	assert.equal(existsSync(join(stateDir, "sessions", "old-ok")), false);
	assert.equal(existsSync(join(stateDir, "sessions", "new-keep")), true);

	const db = openDatabase(databaseFile(stateDir));
	try {
		const rows = db.handle.prepare("SELECT id FROM runs ORDER BY id").all() as Array<{ id: string }>;
		assert.deepEqual(
			rows.map((r) => r.id),
			["new-keep", "old-ok"],
		);
		assert.equal(readGroup(db, "g-old-ok")?.disposing, false);
	} finally {
		db.close();
	}
});

test("resume sharing a directory that ended yesterday keeps the directory", () => {
	const yesterday = NOW - MS_PER_DAY;
	const stateDir = makeState("ret-resume-", (db, dir) => {
		addRun(db, dir, "run-1", { dirName: "shared-task", finishedAt: OLD });
		addRun(db, dir, "run-2", { dirName: "shared-task", finishedAt: yesterday });
	});

	const res = runCli(["--state-dir", stateDir, "--older-than-days", "30", "--apply"]);
	assert.equal(res.code, 0, res.err);
	assert.equal(existsSync(join(stateDir, "sessions", "shared-task")), true);
	assert.match(res.out, /run-1/);
	assert.match(res.out, /run-2/);
	assert.match(res.out, /keep/);
});

test("junction inside sessions stays and its target stays, and outside path is refused", () => {
	const stateDir = makeState("ret-junc-", (db, dir) => {
		const targetDir = join(dir, "outside-target");
		mkdirSync(targetDir, { recursive: true });
		writeFileSync(join(targetDir, "keep.txt"), "precious", "utf8");
		const linkPath = join(dir, "sessions", "junc-dir");
		symlinkSync(targetDir, linkPath, "junction");
		addRun(db, dir, "junc-run", { dirName: "junc-dir", finishedAt: OLD });
	});

	const res = runCli(["--state-dir", stateDir, "--older-than-days", "30", "--apply"]);
	assert.equal(res.code, 0, res.err);
	assert.equal(existsSync(join(stateDir, "sessions", "junc-dir")), true);
	assert.equal(existsSync(join(stateDir, "outside-target", "keep.txt")), true);
	const outsideCheck = isSafeSessionChild(join(stateDir, "sessions"), join(stateDir, "outside-target"));
	assert.equal(outsideCheck.safe, false);
});

test("new pending event between list and removal keeps the directory", () => {
	const stateDir = makeState("ret-race-", (db, dir) => {
		const sDir = addRun(db, dir, "race-1", { finishedAt: OLD });
		createGroup(db, "g-race-1", sDir, OLD);
	});

	const report = runRetentionPlan({
		stateDir,
		olderThanDays: 30,
		apply: true,
		now: NOW,
		beforeRemove(entry) {
			if (entry.name !== "race-1") return;
			const db = openDatabase(databaseFile(stateDir));
			try {
				createEvent(
					db,
					"ev-late",
					"race-1|late|needs_input",
					"race-1",
					"needs_input",
					"needs_input",
					null,
					true,
					NOW,
				);
			} finally {
				db.close();
			}
		},
	});
	const entry = report.entries.find((item) => item.name === "race-1");
	assert.equal(entry?.decision, "keep");
	assert.equal(existsSync(join(stateDir, "sessions", "race-1")), true);
});

test("failed removal keeps group disposing, continues to next directory, and exits 1", () => {
	const stateDir = makeState("ret-fail-", (db, dir) => {
		const d1 = addRun(db, dir, "a-fail", { finishedAt: OLD });
		createGroup(db, "g-a-fail", d1, OLD);
		const d2 = addRun(db, dir, "b-ok", { finishedAt: OLD });
		createGroup(db, "g-b-ok", d2, OLD);
	});

	const deleted: string[] = [];
	const out: string[] = [];
	const err: string[] = [];
	const code = runRetention(["--state-dir", stateDir, "--older-than-days", "30", "--apply"], {
		now: NOW,
		stdout: (line) => out.push(line),
		stderr: (line) => err.push(line),
		removeDir(dirPath) {
			if (dirPath.endsWith("a-fail")) throw new Error("EPERM: locked");
			deleted.push(dirPath);
		},
	});
	assert.equal(code, 1);
	assert.equal(deleted.length, 1);
	assert.ok(deleted[0].endsWith("b-ok"));

	const db = openDatabase(databaseFile(stateDir));
	try {
		assert.equal(readGroup(db, "g-a-fail")?.disposing, true);
		assert.equal(readGroup(db, "g-b-ok")?.disposing, false);
	} finally {
		db.close();
	}
});

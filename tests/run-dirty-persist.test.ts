/**
 * Dirty-run persistence (issue 291, ADR 0044).
 *
 * A session writes the row of a run only when this session changed the run
 * since it loaded the run or wrote it last. An unchanged finished run stays
 * as the database holds it, while local changes to finished and running runs
 * still reach the database.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { loadRuns, persistRuns } from "../extensions/lib/runs.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

const SESSION_A = "session-owner-a";

function freshDir(): string {
	return mkdtempSync(join(tmpdir(), "wt-run-dirty-persist-"));
}

function runtimeIn(dir: string, sessionId: string | null): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.sessionId = sessionId;
	return rt;
}

function makeJob(dir: string, id: string, overrides: Partial<Job> = {}): Job {
	return {
		...freshRunState(1000),
		id,
		label: id,
		task: "task",
		cwd: dir,
		model: null,
		tools: null,
		status: "failed",
		paneId: null,
		tabId: null,
		windowId: null,
		placement: "split",
		sessionDir: join(dir, "sessions", id),
		sessionFile: null,
		createdAt: 1000,
		startedAt: 1001,
		finishedAt: 1002,
		result: null,
		error: "Worker pane was closed before this session re-attached",
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		worktreeDirty: null,
		pendingStop: null,
		lastActivityAt: 1002,
		currentTool: null,
		turns: 1,
		baselineTurns: 0,
		usageBaseline: null,
		steers: 0,
		lastTranscriptSize: 10,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		paneClosed: false,
		...overrides,
	};
}

function seedOwner(rt: WorkerRuntime, jobId: string, sessionId: string): void {
	acquireOwnership(rt.openDb(), taskKey(jobId), sessionId, 500, "2026-12-06T08:00:00.000Z", 1000);
}

test("persisting an unrelated run does not overwrite an externally repaired finished run", () => {
	const dir = freshDir();
	const rtA = runtimeIn(dir, SESSION_A);
	const rtB = runtimeIn(dir, null);
	try {
		const initial = makeJob(dir, "wz-finished", {
			status: "failed",
			error: "old failure",
			result: null,
		});
		seedOwner(rtA, initial.id, SESSION_A);
		persistRuns(rtB.openDb(), null, [initial]);

		// Runtime A loads the finished run as failed at start, just like the entry.
		const restored = rtA.readRegistry();
		for (const job of restored.finished) rtA.jobs.set(job.id, job);
		assert.equal(rtA.jobs.get("wz-finished")?.status, "failed");

		// A second connection repairs the finished row in lifecycle.db to completed.
		const repaired: Job = {
			...initial,
			status: "completed",
			error: null,
			result: "repaired result",
		};
		rtB
			.openDb()
			.handle.prepare("UPDATE runs SET status = ?, error = ?, result = ?, payload = ? WHERE id = ?")
			.run(repaired.status, repaired.error, repaired.result, JSON.stringify(repaired), repaired.id);

		// Runtime A persists an unrelated run. It never changed wz-finished.
		const unrelated = makeJob(dir, "wz-unrelated", {
			status: "running",
			paneId: "w1:p2",
			error: null,
			finishedAt: null,
		});
		seedOwner(rtA, unrelated.id, SESSION_A);
		rtA.jobs.set(unrelated.id, unrelated);
		rtA.persist();

		// The externally repaired row must stay completed, and the unrelated run must persist.
		const { finished, alive } = loadRuns(rtB.openDb());
		const stored = finished.find((j) => j.id === "wz-finished");
		assert.ok(stored, "the repaired finished run must still exist");
		assert.equal(stored.status, "completed", "an unchanged stale copy must not overwrite completed");
		assert.equal(stored.error, null, "the old error must not come back");
		assert.equal(stored.result, "repaired result", "the repaired result must survive");
		assert.equal(alive.length, 1, "the unrelated run must still be written");
		assert.equal(alive[0].id, "wz-unrelated");
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a local change to a finished run still reaches the database", () => {
	const dir = freshDir();
	const rtA = runtimeIn(dir, SESSION_A);
	const rtB = runtimeIn(dir, null);
	try {
		const initial = makeJob(dir, "wz-finished", {
			status: "completed",
			error: null,
			result: "done",
			paneClosed: false,
			worktreeDirty: null,
		});
		seedOwner(rtA, initial.id, SESSION_A);
		persistRuns(rtB.openDb(), null, [initial]);

		const restored = rtA.readRegistry();
		for (const job of restored.finished) rtA.jobs.set(job.id, job);
		const loaded = rtA.jobs.get("wz-finished");
		assert.ok(loaded, "the finished run must load into the runtime");

		loaded.paneClosed = true;
		loaded.worktreeDirty = false;
		rtA.persist();

		const { finished } = loadRuns(rtB.openDb());
		const stored = finished.find((j) => j.id === "wz-finished");
		assert.ok(stored, "the finished run must exist in the database");
		assert.equal(stored.paneClosed, true, "the paneClosed change must reach the database");
		assert.equal(stored.worktreeDirty, false, "the worktreeDirty change must reach the database");
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an externally repaired run stays intact after this session wrote it once and never changed it again", () => {
	const dir = freshDir();
	const rtA = runtimeIn(dir, SESSION_A);
	const rtB = runtimeIn(dir, null);
	try {
		const finishedRun = makeJob(dir, "wz-finished", {
			status: "failed",
			error: "old failure",
			result: null,
		});
		seedOwner(rtA, finishedRun.id, SESSION_A);
		rtA.jobs.set(finishedRun.id, finishedRun);
		rtA.persist();

		const repaired: Job = { ...finishedRun, status: "completed", error: null, result: "repaired result" };
		rtB
			.openDb()
			.handle.prepare("UPDATE runs SET status = ?, error = ?, result = ?, payload = ? WHERE id = ?")
			.run(repaired.status, repaired.error, repaired.result, JSON.stringify(repaired), repaired.id);

		const unrelated = makeJob(dir, "wz-other", {
			status: "running",
			paneId: "w1:p4",
			finishedAt: null,
			error: null,
		});
		seedOwner(rtA, unrelated.id, SESSION_A);
		rtA.jobs.set(unrelated.id, unrelated);
		rtA.persist();

		const after = loadRuns(rtB.openDb()).finished.find((j) => j.id === "wz-finished");
		assert.equal(after?.status, "completed", "an unchanged run after its last write must not overwrite");
		assert.equal(after?.result, "repaired result");
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a running run writes its progress at every persist", () => {
	const dir = freshDir();
	const rtA = runtimeIn(dir, SESSION_A);
	const rtB = runtimeIn(dir, null);
	try {
		const running = makeJob(dir, "wz-running", {
			status: "running",
			paneId: "w1:p3",
			error: null,
			finishedAt: null,
			turns: 0,
			steers: 0,
			currentTool: null,
			sessionFile: null,
			lastActivityAt: 1000,
		});
		seedOwner(rtA, running.id, SESSION_A);
		rtA.jobs.set(running.id, running);
		rtA.persist();

		let stored = loadRuns(rtB.openDb()).alive.find((j) => j.id === "wz-running");
		assert.equal(stored?.turns, 0);
		assert.equal(stored?.sessionFile, null);

		running.turns = 1;
		running.sessionFile = join(dir, "sessions", "wz-running", "session.jsonl");
		running.currentTool = "read";
		running.lastActivityAt = 2000;
		rtA.persist();

		stored = loadRuns(rtB.openDb()).alive.find((j) => j.id === "wz-running");
		assert.equal(stored?.turns, 1);
		assert.equal(stored?.sessionFile, join(dir, "sessions", "wz-running", "session.jsonl"));
		assert.equal(stored?.currentTool, "read");
		assert.equal(stored?.lastActivityAt, 2000);

		running.turns = 2;
		running.steers = 1;
		running.currentTool = "edit";
		running.lastActivityAt = 3000;
		rtA.persist();

		stored = loadRuns(rtB.openDb()).alive.find((j) => j.id === "wz-running");
		assert.equal(stored?.turns, 2);
		assert.equal(stored?.steers, 1);
		assert.equal(stored?.currentTool, "edit");
		assert.equal(stored?.lastActivityAt, 3000);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

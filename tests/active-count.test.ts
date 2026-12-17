import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { admitLaunch } from "../extensions/lib/limits.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

const START = 1_000_000;

/** A running Herdr job for active-count tests. */
function job(overrides: Partial<Job> = {}): Job {
	return {
		...freshRunState(START),
		id: "wz-test-1",
		label: "test",
		task: "task",
		cwd: "/work",
		model: null,
		tools: null,
		placement: "split",
		sessionDir: "/state/sessions/wz-test-1",
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		runtime: "herdr",
		status: "running",
		startedAt: START,
		paneId: "w1:p1",
		...overrides,
	};
}

/** A fake Herdr seam that returns the given pane ids. */
function fakeHerdr(paneIds: readonly string[], onCall?: () => void): WorkerRuntime["herdr"] {
	const payload = JSON.stringify({ result: { panes: paneIds.map((pane_id) => ({ pane_id })) } });
	return async () => {
		onCall?.();
		return { code: 0, stdout: payload, stderr: "" };
	};
}

/** A runtime bound to one state directory and one active-worker limit. */
function runtimeIn(
	stateDir: string,
	maxActiveWorkers: number,
	sessionId: string | null = null,
): WorkerRuntime {
	const rt = createRuntime();
	rt.config = { ...rt.config, stateDir, maxActiveWorkers, maxLaunchesPerRequest: 0 };
	rt.sessionId = sessionId;
	return rt;
}

test("a stale copy in another tab does not block a launch once the database row is completed", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-stale-"));
	const rtA = runtimeIn(stateDir, 1, "session-a");
	const rtB = runtimeIn(stateDir, 1, "session-b");
	try {
		const w = job({ id: "wz-stale-1", paneId: "w1:p1" });
		rtA.jobs.set(w.id, w);
		rtA.persist();

		// Tab B loads the running worker at startup and keeps a stale copy.
		for (const alive of rtB.readRegistry().alive) rtB.jobs.set(alive.id, alive);
		assert.equal(rtB.jobs.get(w.id)?.status, "running");

		// Tab A finishes the worker and persists the completed status.
		w.status = "completed";
		w.finishedAt = START + 500;
		rtA.persist();

		rtB.herdr = fakeHerdr([]);
		const result = await admitLaunch(rtB, null);
		assert.ok("jobId" in result, `expected launch to be allowed, got: ${JSON.stringify(result)}`);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a stale local copy does not block a launch when the database row is completed even if the pane stays open", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-stale-open-"));
	const rtA = runtimeIn(stateDir, 1, "session-a");
	const rtB = runtimeIn(stateDir, 1, "session-b");
	try {
		const w = job({ id: "wz-stale-open", paneId: "w1:p5", closePaneOnFinish: false });
		rtA.jobs.set(w.id, w);
		rtA.persist();

		for (const alive of rtB.readRegistry().alive) rtB.jobs.set(alive.id, alive);

		w.status = "completed";
		w.finishedAt = START + 500;
		rtA.persist();

		rtB.herdr = fakeHerdr(["w1:p5"]);
		const result = await admitLaunch(rtB, null);
		assert.ok("jobId" in result, `expected launch to be allowed, got: ${JSON.stringify(result)}`);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a released run whose pane is missing does not block a launch", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-released-"));
	const rtA = runtimeIn(stateDir, 1, "session-a");
	const rtB = runtimeIn(stateDir, 1, "session-b");
	try {
		const w = job({ id: "wz-released-1", paneId: "w1:p2" });
		rtA.jobs.set(w.id, w);
		rtA.persist();
		const db = rtA.openDb();
		acquireOwnership(db, taskKey(w.id), "session-a", 123, "2026-01-01T00:00:00Z", START);
		db.handle.prepare("UPDATE ownership SET phase = 'released' WHERE task_key = ?").run(taskKey(w.id));

		for (const alive of rtB.readRegistry().alive) rtB.jobs.set(alive.id, alive);
		rtB.herdr = fakeHerdr([]);

		const result = await admitLaunch(rtB, null);
		assert.ok("jobId" in result, `expected launch to be allowed, got: ${JSON.stringify(result)}`);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a live run of another tab blocks a launch and names the active worker id", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-other-tab-"));
	const rtA = runtimeIn(stateDir, 1, "session-a");
	const rtB = runtimeIn(stateDir, 1, "session-b");
	try {
		const w = job({ id: "wz-other-tab", paneId: "w1:p3" });
		rtA.jobs.set(w.id, w);
		rtA.persist();

		rtB.herdr = fakeHerdr(["w1:p3"]);
		const result = await admitLaunch(rtB, null);
		assert.ok("refusal" in result, "expected launch to be refused");
		assert.equal(result.refusal.rule, "maxActiveWorkers");
		assert.match(result.refusal.message, /wz-other-tab/);
		assert.match(result.refusal.message, /maxActiveWorkers/);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("an unreadable pane list keeps the worker in the count and refuses a launch", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-unreadable-"));
	const rtA = runtimeIn(stateDir, 1, "session-a");
	const rtB = runtimeIn(stateDir, 1, "session-b");
	try {
		const w = job({ id: "wz-unreadable", paneId: "w1:p4" });
		rtA.jobs.set(w.id, w);
		rtA.persist();

		rtB.herdr = async () => ({ code: 1, stdout: "", stderr: "herdr unavailable" });
		const result = await admitLaunch(rtB, null);
		assert.ok("refusal" in result, "expected launch to be refused");
		assert.equal(result.refusal.rule, "maxActiveWorkers");
		assert.match(result.refusal.message, /wz-unreadable/);
	} finally {
		rtA.closeDb();
		rtB.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a local launch in progress without a pane id or database row counts", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-in-progress-"));
	const rt = runtimeIn(stateDir, 1, "session-a");
	try {
		const w = job({ id: "wz-in-progress", status: "queued", paneId: null, startedAt: null });
		rt.jobs.set(w.id, w);
		rt.herdr = fakeHerdr([]);

		const result = await admitLaunch(rt, null);
		assert.ok("refusal" in result, "expected launch to be refused");
		assert.equal(result.refusal.rule, "maxActiveWorkers");
		assert.match(result.refusal.message, /wz-in-progress/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a local active job with a pane id and no database row counts", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-local-only-"));
	const rt = runtimeIn(stateDir, 1, "session-a");
	try {
		const w = job({ id: "wz-local-only", paneId: "w1:p7" });
		rt.jobs.set(w.id, w);
		rt.herdr = fakeHerdr(["w1:p7"]);

		const result = await admitLaunch(rt, null);
		assert.ok("refusal" in result, "expected launch to be refused");
		assert.equal(result.refusal.rule, "maxActiveWorkers");
		assert.match(result.refusal.message, /wz-local-only/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a local finished job does not count even when the database still holds running", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-local-done-"));
	const rt = runtimeIn(stateDir, 1, "session-a");
	try {
		const w = job({ id: "wz-local-done", paneId: "w1:p6" });
		rt.jobs.set(w.id, w);
		rt.persist();

		// Local job transitions to completed before the database write happens.
		w.status = "completed";
		w.finishedAt = START + 500;
		rt.herdr = fakeHerdr(["w1:p6"]);

		const result = await admitLaunch(rt, null);
		assert.ok("jobId" in result, `expected launch to be allowed, got: ${JSON.stringify(result)}`);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a limit of 0 allows a launch without reading the database or the pane list", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-active-zero-"));
	const rt = runtimeIn(stateDir, 0, "session-a");
	let paneCalls = 0;
	try {
		rt.herdr = fakeHerdr([], () => {
			paneCalls += 1;
		});
		const result = await admitLaunch(rt, null);
		assert.ok("jobId" in result, "expected launch to be allowed");
		assert.equal(paneCalls, 0);
		assert.equal(rt.db, null);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

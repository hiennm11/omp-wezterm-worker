/**
 * The delivery of a worker that lost its pane.
 *
 * A worker runs for a long time. Its pane closes, or OMP restarts. The main
 * session must learn that the worker ended. The result of the worker reaches
 * the main session, and the delivery leaves a row in the state `sent`.
 *
 * The test starts a main session that owns a running worker whose pane is
 * gone. A new main session with the same identity takes the task over. The
 * worker ends as `failed`, and the new main session delivers that result.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { writeTranscript } from "./execution-helpers.ts";
import { createHost, RUNTIME, sessionContext } from "./harness.ts";

/** The session that owns the workers of the tests. */
const SESSION = "session-restart";

/** A pane id that no WezTerm pane has. The pane of the worker is gone. */
const GONE_PANE = "w1:p999999";

/** A process id that no process has. The owner of the task is gone. */
const DEAD_PROCESS = 999_998;

/** The start time of the process that owned the task. */
const DEAD_START = "2026-10-23T01:00:00.000Z";

/** The worker of the tests. */
const WORKER = "wz-restart-1";

/** The result that the state directory holds for the worker. */
const RESULT_TEXT = "result owned by session A";

/**
 * A run that the state directory holds.
 *
 * The run row says that the worker runs in a pane. The ownership row names a
 * process that no longer exists, so a new session may take the task over.
 */
function seedRun(stateDir: string, overrides: Partial<Job> = {}): Job {
	const job: Job = {
		id: WORKER,
		label: "restart",
		task: "Do the work of the task.",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir: join(stateDir, "sessions", WORKER),
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: false,
		...freshRunState(Date.now()),
		status: "running",
		paneId: GONE_PANE,
		runtime: "herdr",
		startedAt: Date.now(),
		...overrides,
	};
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	acquireOwnership(db, taskKey(WORKER), SESSION, DEAD_PROCESS, DEAD_START, Date.now());
	persistRuns(db, SESSION, [job]);
	db.close();
	return job;
}

/** The delivery attempts of one run, under the job id and under the id of its result event. */
function deliveriesOf(stateDir: string, runId: string): Array<{ state: string; detail: string | null }> {
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	const rows = db.handle
		.prepare("SELECT state, detail FROM deliveries WHERE event_id IN (?, ?)")
		.all(runId, `ev-${runId}-result`) as Array<{
		state: string;
		detail: string | null;
	}>;
	db.close();
	return rows;
}

/** The status of a run in the state directory. */
function statusOf(stateDir: string, runId: string): string | null {
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	const row = db.handle.prepare("SELECT status FROM runs WHERE id = ?").get(runId) as
		| { status: string }
		| undefined;
	db.close();
	return row?.status ?? null;
}

/** Stub `RUNTIME.herdr` so `pane list` reports no open panes and never calls a real Herdr server. */
function withEmptyHerdrPanes<T>(fn: () => Promise<T>): Promise<T> {
	const origHerdr = RUNTIME.herdr;
	RUNTIME.herdr = async (args) => ({
		code: 0,
		stdout: args[0] === "pane" && args[1] === "list" ? JSON.stringify({ result: { panes: [] } }) : "",
		stderr: "",
	});
	return fn().finally(() => {
		RUNTIME.herdr = origHerdr;
	});
}

test("a new main session delivers the result of a worker that lost its pane", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-restart-"));
	const cwd = stateDir;
	seedRun(stateDir);

	const host = createHost({ stateDir, cwd, sessionId: SESSION });
	try {
		await withEmptyHerdrPanes(async () => {
			await host.fire("session_start", sessionContext(cwd, SESSION));
		});

		assert.equal(statusOf(stateDir, WORKER), "failed", "the worker did not end as failed");
		const deliveries = deliveriesOf(stateDir, WORKER);
		assert.equal(
			deliveries.filter((row) => row.state === "sent").length,
			1,
			`the main session got no delivery: ${JSON.stringify(deliveries)}`,
		);
		assert.ok(
			host.delivered.some((text) => text.includes(WORKER)),
			`the main session got no message: ${JSON.stringify(host.delivered)}`,
		);
	} finally {
		await host.cleanup();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a worker that finished before the first recovery is not delivered again", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-restart-"));
	const cwd = stateDir;
	/* The worker ended before the session started. Its result reached the
	   main session of the old process, but the row of the delivery is gone. */
	seedRun(stateDir, {
		status: "completed",
		finishedAt: Date.now() - 60_000,
		result: "the old answer",
		paneId: null,
		runtime: "herdr",
	});

	const host = createHost({ stateDir, cwd, sessionId: SESSION });
	try {
		await host.fire("session_start", sessionContext(cwd, SESSION));

		const deliveries = deliveriesOf(stateDir, WORKER);
		assert.deepEqual(deliveries, [], "the old run was delivered again");
		assert.deepEqual(host.delivered, [], "the main session got a message about the old run");
	} finally {
		await host.cleanup();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("hypothesis B: a dead owner process still delivers a finished run when the same session restarts", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-restart-hyp-b-"));
	const cwd = stateDir;
	const now = Date.now();
	const sessionDir = join(stateDir, "sessions", WORKER);
	const sessionFile = writeTranscript(sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(now - 5_000).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Finish the task." }] },
		},
		{
			type: "message",
			id: "a1",
			timestamp: new Date(now - 1_000).toISOString(),
			message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
		},
	]);
	seedRun(stateDir, {
		status: "completed",
		finishedAt: now,
		result: "finished while owner process was dead",
		paneId: null,
		sessionFile,
		runtime: "herdr",
	});
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	db.setMeta("delivery_replay_since", String(now - 60_000));
	db.close();

	const host = createHost({ stateDir, cwd, sessionId: SESSION });
	try {
		await host.fire("session_start", sessionContext(cwd, SESSION));

		const deliveries = deliveriesOf(stateDir, WORKER);
		assert.equal(deliveries.filter((row) => row.state === "sent").length, 1);
		assert.ok(host.delivered.some((text) => text.includes("finished while owner process was dead")));
	} finally {
		await host.cleanup();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("hypothesis B: a worker that completed on disk while the owner process was dead delivers on restart", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-restart-hyp-b2-"));
	const cwd = stateDir;
	const now = Date.now();
	const sessionDir = join(stateDir, "sessions", WORKER);
	const sessionFile = writeTranscript(sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(now - 5_000).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Finish the task." }] },
		},
	]);
	appendReport(sessionDir, {
		runId: WORKER,
		state: "completed",
		detail: "done",
		dependency: null,
		resumeCondition: null,
		needs: null,
		result: "completed while owner was offline",
		at: now,
	});
	seedRun(stateDir, {
		status: "running",
		paneId: GONE_PANE,
		sessionFile,
		runtime: "herdr",
	});

	const host = createHost({ stateDir, cwd, sessionId: SESSION });
	try {
		await withEmptyHerdrPanes(async () => {
			await host.fire("session_start", sessionContext(cwd, SESSION));
		});

		assert.equal(statusOf(stateDir, WORKER), "completed");
		const deliveries = deliveriesOf(stateDir, WORKER);
		assert.equal(deliveries.filter((row) => row.state === "sent").length, 1);
		assert.ok(host.delivered.some((text) => text.includes("completed while owner was offline")));
	} finally {
		await host.cleanup();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("hypothesis C: another session skips replay by design but can still read the finished result", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-restart-hyp-c-"));
	const cwd = stateDir;
	const now = Date.now();
	const sessionDir = join(stateDir, "sessions", WORKER);
	const sessionFile = writeTranscript(sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(now - 5_000).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Finish the task." }] },
		},
		{
			type: "message",
			id: "a1",
			timestamp: new Date(now - 1_000).toISOString(),
			message: { role: "assistant", content: [{ type: "text", text: "Done." }] },
		},
	]);
	seedRun(stateDir, {
		status: "completed",
		finishedAt: now,
		result: RESULT_TEXT,
		paneId: null,
		sessionFile,
		runtime: "herdr",
	});
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	db.setMeta("delivery_replay_since", String(now - 60_000));
	db.close();

	const host = createHost({ stateDir, cwd, sessionId: "session-other-b" });
	try {
		await host.fire("session_start", sessionContext(cwd, "session-other-b"));

		assert.deepEqual(deliveriesOf(stateDir, WORKER), []);
		assert.deepEqual(host.delivered, []);

		const resultReply = await host.call("wezterm_worker_result", { workerId: WORKER });
		assert.ok(host.text(resultReply).includes(RESULT_TEXT));

		/* The status names the length of the result and the tool that reads
		   it. The status never holds the text of the result. */
		const statusReply = await host.call("wezterm_worker_status", { workerId: WORKER });
		assert.ok(host.text(statusReply).includes("COMPLETED"));
		assert.ok(!host.text(statusReply).includes(RESULT_TEXT));
		assert.match(
			host.text(statusReply),
			new RegExp(`resultSize: ${RESULT_TEXT.length} characters\\. Read it with wezterm_worker_result\\.`),
		);
	} finally {
		await host.cleanup();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

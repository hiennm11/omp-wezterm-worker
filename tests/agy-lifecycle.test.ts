/**
 * The lifecycle of a worker of the Antigravity CLI.
 *
 * A worker of this backend survives a stop, a cleanup, a release, a takeover
 * and the crash of its owner.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * and the real MCP server of the session, so every proof goes through the
 * real code path.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { attachWorker } from "../extensions/lib/attach.ts";
import { readReports } from "../extensions/lib/report-store.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerCancelTool } from "../extensions/worker-tools/cancel.ts";
import { registerCleanupTool } from "../extensions/worker-tools/cleanup.ts";
import { registerReleaseTool } from "../extensions/worker-tools/release.ts";
import { registerTakeoverTool } from "../extensions/worker-tools/takeover.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

/** The session that calls the tool. */
const OWN = "session-main";

/** The context of a call of the tool. */
const CONTEXT = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };

/** A running worker of the Antigravity CLI. */
async function runningWorker(fixture: ReturnType<typeof agyFixture>, jobId: string) {
	const job = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(job.status, "running", job.error ?? "the spawn was refused");
	fixture.rt.jobs.set(job.id, job);
	fixture.rt.sessionId = OWN;
	seedOwner(fixture.rt, job.id, OWN);
	return job;
}

test("a stop of an agy worker kills only the pane of that worker", async () => {
	const fixture = agyFixture();
	try {
		const job = await runningWorker(fixture, "wz-agy-stop");
		/* A second pane of the user stays open. The stop of the worker must
		   not touch it. */
		await fixture.rt.herdr(["pane", "split"]);

		const result = await mainToolOf(fixture.rt, registerCancelTool, "wezterm_worker_cancel").execute(
			"t1",
			{ workerId: job.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the stop failed");
		assert.equal(result.details.stopped, true, result.content[0]?.text ?? "the stop was not confirmed");
		assert.equal(job.status, "cancelled");

		/* The pane list confirms the stop. The pane of the worker is gone
		   and the pane of the user is still there. */
		const listing = await fixture.rt.herdr(["pane", "list"]);
		const ids = (JSON.parse(listing.stdout).result.panes as { pane_id: string }[]).map(
			(pane) => pane.pane_id,
		);
		assert.ok(!ids.includes(job.paneId ?? ""), "the pane of the worker is still open");
		assert.equal(ids.length, 1, "the stop closed a pane of the user");
	} finally {
		await fixture.cleanup();
	}
});

test("a worker of the Antigravity CLI that loses its pane delivers its result", async () => {
	const fixture = agyFixture();
	try {
		const job = await runningWorker(fixture, "wz-agy-lost-pane");
		const program = fixture.program();
		assert.ok(program, "the program did not start");

		/* The worker reports that it finished its task. */
		await program.tool("wezterm_worker_report", { state: "completed", result: "The file holds the text." });
		await flush();
		assert.equal(readReports(job.sessionDir, job.id).length, 1, "the report did not reach the report file");

		/* The user closes the pane of the worker. The owner must learn that
		   the worker ended, as ADR 0013 says. */
		await fixture.rt.herdr(["pane", "close", job.paneId ?? ""]);
		const delivered: string[] = [];
		await attachWorker(fixture.rt, job, (ended) => delivered.push(ended.id));

		assert.equal(job.status, "completed", job.error ?? "the worker did not end");
		assert.equal(job.result, "The file holds the text.");
		assert.deepEqual(delivered, [job.id], "the owner did not learn that the worker ended");
	} finally {
		await fixture.cleanup();
	}
});

test("a cleanup of an agy worker keeps the dirty work and the native history", async () => {
	const fixture = agyFixture();
	try {
		const job = await runningWorker(fixture, "wz-agy-cleanup");
		const program = fixture.program();
		assert.ok(program, "the program did not start");

		/* The worker edits a file in its checkout. The file is the work of
		   the worker, so the cleanup keeps it. */
		const worktreePath = join(fixture.dir, "worktrees", job.id);
		mkdirSync(worktreePath, { recursive: true });
		writeFileSync(join(worktreePath, "dirty.txt"), "the work of the worker", "utf8");
		job.worktreePath = worktreePath;
		job.worktreeBranch = "omp/worker/wz-agy-cleanup";
		job.worktreeOrigin = fixture.dir;
		job.status = "completed";
		job.paneId = null;

		/* The history of the conversation lives outside the session
		   directory. The cleanup never removes it. */
		const history = join(fixture.rt.config.stateDir, "agy-home", "conversations");
		assert.ok(existsSync(history), "the history of the conversation is missing");
		const historyFile = join(history, "fake-conversation.jsonl");
		assert.ok(existsSync(historyFile), "the history of the conversation holds no file");

		const result = await mainToolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute(
			"t1",
			{ workerId: job.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");

		/* The dirty work stays. */
		assert.equal(result.details.keptWorktree, worktreePath, "the cleanup removed the work of the worker");
		assert.equal(
			existsSync(join(worktreePath, "dirty.txt")),
			true,
			"the cleanup removed the work of the worker",
		);
		/* The native history stays. The history of the conversation sits
		   outside the session directory of the run. */
		assert.equal(existsSync(historyFile), true, "the cleanup removed the history of the conversation");
		assert.match(readFileSync(historyFile, "utf8"), /Read the file/, "the cleanup emptied the history");
		/* The transcript stays. The cleanup kept the worktree, so the
		   transcript that explains the work stays with it. */
		assert.equal(existsSync(job.sessionDir), true, "the cleanup removed the session directory");
	} finally {
		await fixture.cleanup();
	}
});

test("a release of an agy worker keeps the worker running", async () => {
	const fixture = agyFixture();
	try {
		const job = await runningWorker(fixture, "wz-agy-release");

		const result = await mainToolOf(fixture.rt, registerReleaseTool, "wezterm_worker_release").execute(
			"t1",
			{ workerId: job.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the release failed");
		assert.equal(result.details.released, true);

		/* The worker keeps running. The session holds no bridge of it, so
		   the released owner receives no observation any more. */
		assert.equal(job.status, "running", "the release stopped the worker");
		assert.equal(fixture.rt.bridges.has(job.id), false, "the released session kept the bridge");
		assert.equal(fixture.rt.agyStates.has(job.id), false, "the released session kept the run state");
	} finally {
		await fixture.cleanup();
	}
});

test("a takeover of an agy worker gives the new owner a bridge again", async () => {
	const fixture = agyFixture();
	try {
		const job = await runningWorker(fixture, "wz-agy-takeover");
		const program = fixture.program();
		assert.ok(program, "the program did not start");

		/* The old owner released the task and stopped watching the worker. */
		const released = await mainToolOf(fixture.rt, registerReleaseTool, "wezterm_worker_release").execute(
			"t1",
			{ workerId: job.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(released.isError, true, released.content[0]?.text ?? "the release failed");

		/* The new owner takes the task over. It starts a new bridge and the
		   worker finds it through the handover file. */
		const result = await mainToolOf(fixture.rt, registerTakeoverTool, "wezterm_worker_takeover").execute(
			"t2",
			{ workerId: job.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the takeover failed");
		assert.equal(result.details.taken, true);
		assert.ok(fixture.rt.bridges.has(job.id), "the new owner holds no bridge");
		assert.ok(fixture.rt.agyStates.has(job.id), "the new owner holds no run state");
	} finally {
		await fixture.cleanup();
	}
});

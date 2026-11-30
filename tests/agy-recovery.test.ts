/**
 * The recovery of a worker of the Antigravity CLI after a crash of its owner.
 *
 * A crash loses the memory of the owner. The new owner must find the worker
 * that still runs, so it never starts a second worker.
 *
 * The worker of this backend runs the program with the flag `--add-dir` and
 * the session directory of the run. The command line of the process therefore
 * carries the session directory, and the session directory names the job.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { markIssued, readAttempt, reserveAttempt } from "../extensions/lib/attempts.ts";
import { agyJobIdOfCommandLine, workersOf } from "../extensions/lib/correlation.ts";
import { findLiveWorkers } from "../extensions/lib/process-table.ts";
import { reconcileAttempts } from "../extensions/lib/recovery.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { agyFixture, TASK } from "./agy-helpers.ts";

/** A runtime with a database in a fresh directory. */
function freshRuntime(): { rt: WorkerRuntime; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-recovery-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	return { rt, dir };
}

test("the job id of a worker of the Antigravity CLI comes from its session directory", () => {
	const line = 'agy.EXE --add-dir "C:\\state\\sessions\\wz-agy1" --settings C:\\state\\sessions\\wz-agy1\\settings.json';
	assert.equal(agyJobIdOfCommandLine(line), "wz-agy1");
});

test("a command line of the Antigravity CLI without a session directory names no worker", () => {
	assert.equal(agyJobIdOfCommandLine("agy.EXE --version"), null);
});

test("the process table finds the worker of the Antigravity CLI", () => {
	const workers = workersOf([
		{ processId: 1, commandLine: 'agy.EXE --add-dir "C:\\state\\sessions\\wz-agy1"' },
		{ processId: 2, commandLine: "notepad.exe" },
	]);
	assert.equal(workers.length, 1);
	assert.equal(workers[0].jobId, "wz-agy1");
});

test("a launch of the Antigravity CLI without a receipt never starts a second worker", async () => {
	const fixture = agyFixture();
	try {
		/* The launch of the worker started the program. The crash of the
		   owner came before the receipt, so the attempt stays open. */
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-crash",
			task: TASK,
			cwd: fixture.dir,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		/* The crash came before the receipt. The attempt of the launch goes
		   back to the issued state, so the recovery looks for the worker. */
		const attemptId = `att-${job.id}`;
		markIssued(fixture.rt.openDb(), attemptId, 1001);

		/* The recovery reads the process table of the machine. The program of
		   the pane runs, and its command line names the session directory of
		   the run. The recovery finds the worker, so it starts no second
		   worker. */
		const workers = await findLiveWorkers(fixture.rt);
		const outcomes = reconcileAttempts(fixture.rt, workers, "session-new", 1002, job.id);
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0].kind, "attached", "the recovery did not find the worker");
		assert.equal(outcomes[0].jobId, job.id);
		assert.equal(readAttempt(fixture.rt.openDb(), attemptId)?.state, "attached");

		/* The program of the pane runs one time. The recovery never sends a
		   launch command again. */
		assert.equal(fixture.argvs().length, 1, "the recovery started a second worker");
	} finally {
		await fixture.cleanup();
	}
});

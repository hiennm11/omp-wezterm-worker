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
import { reconcileAttempts } from "../extensions/lib/recovery.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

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

test("a launch of the Antigravity CLI without a receipt never starts a second worker", () => {
	const { rt, dir } = freshRuntime();
	try {
		/* The crash left the attempt without a receipt. The process of the
		   worker still runs, so the recovery finds it. */
		reserveAttempt(rt.openDb(), "att-agy-1", "wz-agy1", 1000);
		markIssued(rt.openDb(), "att-agy-1", 1001);

		const workers = workersOf([
			{ processId: 1, commandLine: 'agy.EXE --add-dir "C:\\state\\sessions\\wz-agy1"' },
		]);
		const outcomes = reconcileAttempts(rt, workers, "session-new", 1002);
		assert.equal(outcomes.length, 1);
		assert.equal(outcomes[0].kind, "attached", "the recovery did not find the worker");

		/* The attempt holds a receipt now, so a second recovery sends no
		   command and starts no second worker. */
		const state = readAttempt(rt.openDb(), "att-agy-1")?.state;
		assert.equal(state, "attached");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

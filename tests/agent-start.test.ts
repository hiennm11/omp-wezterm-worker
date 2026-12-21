/**
 * The retry of the start of a worker program.
 *
 * Herdr refuses to start a program in a pane whose shell is not ready. The
 * error of that refusal is `agent_pane_busy`. The start waits for the shell
 * of the pane and tries again.
 *
 * The tests protect the rules of the retry:
 *
 * - a busy pane is retried, and the program starts;
 * - another error is not retried;
 * - a busy pane that stays busy ends the start with the text of the first
 *   refusal.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { launchProgram } from "../extensions/lib/pane-launch.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";

/** The text of a refusal of Herdr whose pane holds no available shell. */
const BUSY = JSON.stringify({
	error: { code: "agent_pane_busy", message: "agent target pane w1:p1 is not an available shell" },
	id: "cli:agent:start",
});

/** The text of a refusal of Herdr that names another problem. */
const OTHER = JSON.stringify({
	error: { code: "agent_pane_not_found", message: "agent target pane w1:p1 not found" },
	id: "cli:agent:start",
});

/** A job of a worker that runs. */
function worker(): Job {
	return {
		id: "wz-1",
		label: "test",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		placement: "split",
		sessionDir: "/s/wz-1",
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(0),
		status: "running",
		paneId: "w1:p1",
		runtime: "herdr",
	};
}

/** The answers that a fake of Herdr gives. */
interface FakeAnswers {
	/** The refusals of the agent start, one per attempt. */
	starts: string[];
	/** The number of the starts that the fake answered. */
	asked: number;
}

/**
 * A runtime whose Herdr answers with the given refusals.
 *
 * The bound of the retry is short, so a test of the retry does not wait for
 * a real shell.
 */
function runtimeWith(fake: FakeAnswers): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => {
		if (args[0] === "agent" && args[1] === "start") {
			const refusal = fake.starts.shift();
			if (refusal === undefined) return { code: 0, stdout: "{}", stderr: "" };
			fake.asked += 1;
			return { code: 1, stdout: "", stderr: refusal };
		}
		if (args[0] === "pane" && args[1] === "split") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { pane: { pane_id: "w1:p1", tab_id: "w1:t1" } } }),
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};
	rt.paneRuntime = "herdr";
	rt.agentStartBound = { intervalMs: 1, attempts: 3 };
	return rt;
}

test("a busy pane is retried and the program starts", async () => {
	const fake: FakeAnswers = { starts: [BUSY, BUSY], asked: 0 };
	const rt = runtimeWith(fake);
	try {
		const failure = await launchProgram(rt, worker(), "omp", ["--no-title"]);
		assert.equal(failure, null, `the launch failed: ${failure}`);
		assert.equal(fake.asked, 2, "the launch did not retry the busy pane twice");
	} finally {
		rt.closeDb();
	}
});

test("a refusal that names another problem is not retried", async () => {
	const fake: FakeAnswers = { starts: [OTHER, OTHER], asked: 0 };
	const rt = runtimeWith(fake);
	try {
		const failure = await launchProgram(rt, worker(), "omp", ["--no-title"]);
		assert.ok(failure?.includes("agent_pane_not_found"), `unexpected failure: ${failure}`);
		assert.equal(fake.asked, 1, "the launch retried a refusal of another kind");
	} finally {
		rt.closeDb();
	}
});

test("a busy pane that stays busy ends the start with the text of the first refusal", async () => {
	const fake: FakeAnswers = { starts: [BUSY, BUSY, BUSY, BUSY, BUSY], asked: 0 };
	const rt = runtimeWith(fake);
	try {
		const failure = await launchProgram(rt, worker(), "omp", ["--no-title"]);
		assert.ok(failure?.includes("agent_pane_busy"), `unexpected failure: ${failure}`);
		assert.equal(fake.asked, 3, "the start did not stop at the bound of the retry");
	} finally {
		rt.closeDb();
	}
});

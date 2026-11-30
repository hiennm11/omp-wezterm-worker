/**
 * The reproduction of issue 263.
 *
 * Issue 263 reports a resume that returned success, while the worker never
 * received its message. The pane held the message in its composer, and the
 * pane showed the text that the previous OMP process exited before it
 * completed its turn.
 *
 * The test goes through the real code path. It calls `resumeWorker`, which
 * calls `launchPane`, which calls `awaitDelivery`. The fake of Herdr models
 * the case of the issue. The transcript of the source run holds many lines.
 * The resumed process appends one entry of the memory plugin, and the
 * composer never submits the message.
 *
 * A resume that returns success must have delivered the message. The test
 * fails when the resume reports a running worker without that proof.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createGroup } from "../extensions/lib/groups.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { resumeWorker } from "../extensions/lib/spawn.ts";
import type { HerdrFake } from "./herdr-fake.ts";
import { issue263Fake, writeLongSourceTranscript } from "./resume-repro-helpers.ts";

/** The message of the resume. */
const MESSAGE = "Continue with the parser only";

/** The number of turns of the source run. */
const SOURCE_TURNS = 200;

/** A bound that keeps the test short. */
const FAST = { intervalMs: 10, attempts: 3 };

/** A session directory in a fresh directory. */
function sessionDir(): { dir: string; sessionDir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wt-resume-repro-"));
	const session = join(dir, "session");
	mkdirSync(session, { recursive: true });
	return { dir, sessionDir: session };
}

/** The source run of a resume. */
function sourceJob(session: string): Job {
	return {
		id: "wz-source-1",
		label: "source",
		task: "Read the parser.",
		cwd: process.cwd(),
		model: null,
		tools: null,
		placement: "split",
		sessionDir: session,
		sessionFile: join(session, "session.jsonl"),
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(Date.now()),
		status: "completed",
		paneId: null,
		runtime: "herdr",
	};
}

/** A runtime whose Herdr answers with the given fake. */
function runtimeWith(fake: HerdrFake, dir: string): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => fake.answer(args);
	rt.paneRuntime = "herdr";
	rt.deliveryBound = FAST;
	rt.config.stateDir = join(dir, "state");
	rt.config.runtime = "herdr";
	return rt;
}

test("a resume whose message stays in the composer does not report success", async () => {
	const { dir, sessionDir: session } = sessionDir();
	const fake = issue263Fake(session);
	const rt = runtimeWith(fake, dir);
	try {
		writeLongSourceTranscript(session, SOURCE_TURNS);
		const source = sourceJob(session);
		createGroup(rt.openDb(), "grp-wz-source-1", session, Date.now());

		const resumed = await resumeWorker(rt, source, { jobId: "wz-resume-1", message: MESSAGE });

		assert.equal(
			resumed.status,
			"failed",
			"the resume reported a running worker, but the pane never received the message",
		);
		assert.match(resumed.error ?? "", /not delivered/, "the error did not name the missing delivery");
		assert.match(resumed.error ?? "", /w1:p101/, "the error did not name the pane");
		assert.equal(resumed.paneId, null, "the resume left the pane of the worker behind");
		const prompts = fake.calls.filter((args) => args[0] === "agent" && args[1] === "prompt");
		const keys = fake.calls.filter((args) => args[0] === "pane" && args[1] === "send-keys");
		assert.equal(prompts.length, 1, "the resume sent the message more than once");
		assert.equal(keys.length, 1, "the resume did not send exactly one Enter");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

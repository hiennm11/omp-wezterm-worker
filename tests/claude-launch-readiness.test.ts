/**
 * The launch of a Claude Code worker waits for a session that takes a prompt.
 *
 * A Claude Code session in a new folder shows its trust dialog. The dialog
 * holds no composer, so a prompt that arrives in that state goes to the
 * dialog and never reaches the session. The launch then finds no submit on
 * its bridge, and it reports "The task was not delivered to the worker in
 * pane <pane>".
 *
 * The tests use the fake of the Herdr CLI. The fake shows a startup question
 * for a while, and then it accepts an instruction. No pane and no process
 * are needed.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnClaudeWorker } from "../extensions/lib/spawn-claude.ts";
import { reportPromptSubmit } from "./delivery-helpers.ts";
import { type HerdrFake, herdrFake } from "./herdr-fake.ts";

/** How long the program of the fake shows its startup question. */
const QUESTION_MS = 300;

/** A runtime whose Herdr answers with the fake. */
function herdrRuntime(dir: string, fake: HerdrFake): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => {
		const res = fake.answer(args);
		/* The mod of a Claude Code worker reports the submit of a prompt.
		   The fake reports it only when the program took the prompt. */
		if (args[0] === "agent" && args[1] === "prompt" && res.code === 0) {
			reportPromptSubmit(rt, args[3] ?? "");
		}
		return res;
	};
	rt.paneRuntime = "herdr";
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.deliveryBound = { intervalMs: 10, attempts: 40 };
	return rt;
}

test("a Claude spawn waits for a session that shows its startup question", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-readiness-"));
	const fake = herdrFake({ startupQuestionMs: QUESTION_MS });
	const rt = herdrRuntime(dir, fake);
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-readiness",
			task: "Reply with the single word OK.",
			cwd: dir,
			sessionId: "11111111-1111-4111-8111-111111111111",
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.notEqual(job.paneId, null, "the spawn opened no pane");
		const prompts = fake.calls.filter((args) => args[0] === "agent" && args[1] === "prompt");
		assert.equal(prompts.length, 1, "the spawn sent the task more than once");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

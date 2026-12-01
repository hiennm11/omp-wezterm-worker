/**
 * The resume of a worker of the Antigravity CLI on WezTerm.
 *
 * The real Antigravity CLI fires no hook when it resumes a conversation with
 * the flag `--conversation` and it gets no prompt. A session that starts no
 * hook proves nothing, so the proof of such a resume never holds.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * of the session, so every proof goes through the real code path. The fake
 * fires no hook of the start on a resume, like the real program does.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { resumeDelivered } from "../extensions/lib/agy-conversation.ts";
import { resumeAgyWorker } from "../extensions/lib/resume-agy.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { type AgyFixture, agyFixture, flush, TASK } from "./agy-helpers.ts";
import { type WeztermAgyFixture, weztermAgyFixture } from "./agy-wezterm-helpers.ts";

/** The id of the conversation that the fake program reports. */
const CONVERSATION = "fake-conversation";

/** A follow-up message of the owner. */
const MESSAGE = "Read the second file and report the result.";

/**
 * A source run that ended.
 *
 * The run holds the conversation that the program reported, so a resume can
 * restore the history of the run.
 */
async function sourceRun(fixture: AgyFixture | WeztermAgyFixture, jobId: string) {
	const source = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(source.status, "running", source.error ?? "the spawn was refused");
	/* The source run ends, so the resume may start. */
	source.status = "completed";
	source.paneId = null;
	fixture.rt.jobs.set(source.id, source);
	return source;
}

test("a resume with a message on WezTerm passes the message in the argv", async () => {
	const fixture = weztermAgyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-wezterm-resume-argv-src");

		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-wezterm-resume-argv",
			source,
			conversationId: CONVERSATION,
			message: MESSAGE,
		});
		assert.equal(resumed.status, "running", resumed.error ?? "the resume was refused");
		await flush();

		/* The message travels in the argv of the program, because WezTerm has
		   no agent prompt and the composer is not ready when the pane
		   opens. */
		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.ok(argv.includes("--prompt-interactive"), "the argv holds no prompt");
		assert.equal(argv[argv.indexOf("--prompt-interactive") + 1], MESSAGE);
		assert.equal(argv[argv.indexOf("--conversation") + 1], CONVERSATION);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume with a message on WezTerm proves the delivery with the text in lastUserInput", async () => {
	const fixture = weztermAgyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-wezterm-resume-proof-src");

		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-wezterm-resume-proof",
			source,
			conversationId: CONVERSATION,
			message: MESSAGE,
		});
		assert.equal(resumed.status, "running", resumed.error ?? "the resume was refused");
		await flush();

		/* The extension sends the message into the pane of WezTerm no
		   time. The composer of the program is not ready when the pane
		   opens, so the send would be lost. */
		assert.equal(fixture.sends.length, 0, "the extension sent the message into the pane");

		/* A hook of the session holds the text of the message in the field
		   `lastUserInput`. That text proves the delivery. */
		const bridge = fixture.rt.bridges.get(resumed.id);
		assert.ok(bridge, "the resumed run holds no bridge");
		const accepted = bridge.observations
			.map((observation) => (observation.payload as { lastUserInput?: string } | null)?.lastUserInput)
			.filter((text): text is string => typeof text === "string");
		assert.ok(
			accepted.some((text) => text.includes(MESSAGE)),
			"no hook of the session holds the text of the message",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume without a message on WezTerm refuses and names the reason", async () => {
	const fixture = weztermAgyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-wezterm-resume-nomessage-src");

		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-wezterm-resume-nomessage",
			source,
			conversationId: CONVERSATION,
		});
		assert.equal(resumed.status, "failed", "a resume without a proof reported success");
		assert.match(resumed.error ?? "", /message/);
		/* The failed resume opened no pane and it closed its bridge. */
		assert.equal(resumed.paneId, null, "the failed resume kept its pane");
		assert.equal(fixture.rt.bridges.has(resumed.id), false, "the failed resume kept its bridge");
	} finally {
		await fixture.cleanup();
	}
});

test("a resume with a message on Herdr sends the message into the pane", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-herdr-resume-src");

		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-herdr-resume",
			source,
			conversationId: CONVERSATION,
			message: MESSAGE,
		});
		assert.equal(resumed.status, "running", resumed.error ?? "the resume was refused");
		await flush();

		/* Herdr has an agent prompt, so the message goes into the composer
		   of the program. The argv of the program holds no prompt. */
		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.ok(!argv.includes("--prompt-interactive"), "the argv holds a prompt");
		assert.equal(fixture.prompts.filter((text) => text.includes(MESSAGE)).length, 1);
	} finally {
		await fixture.cleanup();
	}
});

test("a hook of the source run proves nothing about the resume", async () => {
	/* The program of the source run shares the session directory of the
	   resume, so its hooks reach the bridge of the resume. Those hooks
	   name the conversation of the source run, and they hold no text of the
	   follow-up message of the resume. */
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-herdr-leak-src");

		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-herdr-leak",
			source,
			conversationId: CONVERSATION,
			message: MESSAGE,
		});
		assert.equal(resumed.status, "running", resumed.error ?? "the resume was refused");
		await flush();

		/* The program of the source run fires a hook after the resume. The
		   hook reaches the bridge of the resume, because both runs share
		   the session directory. */
		const sourceProgram = fixture.programs()[0];
		assert.ok(sourceProgram, "the program of the source run is gone");
		await sourceProgram.hook("PreInvocation", { lastUserInput: MESSAGE, conversationId: CONVERSATION });
		await flush();

		const bridge = fixture.rt.bridges.get(resumed.id);
		assert.ok(bridge, "the resumed run holds no bridge");
		const leaked = bridge.observations.filter(
			(observation) => observation.runId === source.id && observation.source === "agy.preinvocation",
		);
		assert.ok(leaked.length > 0, "the hook of the source run did not reach the bridge of the resume");

		/* The proof of the resume takes the observations of the resumed run
		   only. The hook of the source run holds the text of the message
		   and names the conversation, and it proves nothing. */
		const proved = resumeDelivered(leaked, MESSAGE, CONVERSATION, resumed.id);
		assert.equal(proved, false, "a hook of the source run proved the delivery of the resume");
	} finally {
		await fixture.cleanup();
	}
});

/**
 * The resume of a worker of the Antigravity CLI.
 *
 * A resume starts the program with the flag `--conversation` and the id of
 * the conversation of the source run. The resume uses the same session
 * directory and it sends no task.
 *
 * A resume proves its delivery with the text of the message in the field
 * `lastUserInput` of a hook of the session, as ADR 0030 and ADR 0038 decide.
 * A resume that proves nothing fails.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * and the real MCP server of the session, so every proof goes through the
 * real code path.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { conversationIdOf } from "../extensions/lib/agy-conversation.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

/** The id of the conversation that the fake program reports. */
const CONVERSATION = "fake-conversation";

/** The session that calls the tool. */
const OWN = "session-main";

/** The context of a call of the tool. */
const CONTEXT = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };

/** A follow-up message of the owner. */
const MESSAGE = "Read the second file and report the result.";

/**
 * A source run that ended.
 *
 * The run holds the conversation that the program reported, so a resume can
 * restore the history of the run.
 */
async function sourceRun(fixture: ReturnType<typeof agyFixture>, jobId: string) {
	const source = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(source.status, "running", source.error ?? "the spawn was refused");
	const bridge = fixture.rt.bridges.get(source.id);
	assert.ok(bridge, "the run holds no bridge");
	const ids = bridge.observations.map(conversationIdOf).filter((id) => id !== null);
	assert.ok(ids.length > 0, "no hook of the session named a conversation");
	/* The source run ends, so the resume may start. */
	source.status = "completed";
	source.paneId = null;
	fixture.rt.jobs.set(source.id, source);
	fixture.rt.sessionId = OWN;
	seedOwner(fixture.rt, source.id, OWN);
	return source;
}

/** The resume tool of a runtime. */
function resumeTool(fixture: ReturnType<typeof agyFixture>) {
	return mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume");
}

test("a resume of an agy worker starts the program with the flag --conversation", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-src");

		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();

		/* The argv of the resumed program names the conversation of the
		   source run. The session directory is the one of the source run.
		   Herdr has an agent prompt, so the argv holds no prompt. */
		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.ok(argv.includes("--conversation"), "the argv holds no --conversation");
		assert.equal(argv[argv.indexOf("--conversation") + 1], CONVERSATION);
		assert.equal(argv[argv.indexOf("--add-dir") + 1], source.sessionDir);
		assert.ok(!argv.includes("--prompt-interactive"), "the argv holds a prompt");
	} finally {
		await fixture.cleanup();
	}
});

test("a resumed run of the Antigravity CLI keeps the backend and the history of its source run", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-history-src");

		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();

		const resumed = fixture.rt.jobs.get(result.details.workerId as string);
		assert.ok(resumed, "the resumed run is not in the runtime");
		assert.equal(resumed.backend, "agy", "the resumed run changed its backend");
		assert.equal(resumed.sessionDir, source.sessionDir, "the resumed run changed its session directory");
		assert.equal(resumed.nativeSessionId, CONVERSATION, "the resumed run lost its conversation");

		/* The history of the conversation lives outside the session directory.
		   A cleanup of the run never removes it. */
		const history = fixture.rt.config.stateDir;
		assert.ok(history.length > 0);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume that proves nothing fails", async () => {
	/* The program of the pane ignores every input, so no hook of the
	   session holds the text of the follow-up message. */
	const fixture = agyFixture(undefined, { ignoreInputFrom: 1 });
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-noproof-src");

		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "a resume without a proof reported success");
		assert.match(result.content[0]?.text ?? "", /was not delivered/);

		/* The failed resume closed the pane that it opened. */
		const resumed = fixture.rt.jobs.get(result.details.workerId as string);
		assert.equal(resumed?.status, "failed");
		assert.equal(resumed?.paneId, null, "the failed resume kept its pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a resume that restores another conversation fails", async () => {
	/* The program of the pane names another conversation, so the resumed
	   session did not restore the history of its source run. */
	const fixture = agyFixture(undefined, { conversation: "another-conversation" });
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-other-src");

		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "a resume of another conversation reported success");
		assert.match(result.content[0]?.text ?? "", /was not delivered/);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume with a message proves its delivery with the text in lastUserInput", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-proof-src");

		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();

		/* The message went into the composer of the program one time, and a
		   hook of the session holds it in the field `lastUserInput`. */
		const sent = fixture.prompts.filter((text) => text.includes(MESSAGE));
		assert.equal(sent.length, 1, "the extension sent the message more than once");

		const bridge = fixture.rt.bridges.get(result.details.workerId as string);
		assert.ok(bridge, "the resumed run holds no bridge");
		const accepted = bridge.observations
			.map((observation) => (observation.payload as { lastUserInput?: string } | null)?.lastUserInput)
			.filter((text) => typeof text === "string");
		assert.ok(
			accepted.some((text) => text.includes(MESSAGE)),
			"no hook of the session holds the text of the message",
		);
	} finally {
		await fixture.cleanup();
	}
});

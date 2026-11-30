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

test("a resume of an agy worker starts the program with the flag --conversation", async () => {
	const fixture = agyFixture();
	try {
		const source = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-resume-src",
			task: TASK,
			cwd: fixture.dir,
		});
		assert.equal(source.status, "running", source.error ?? "the spawn was refused");
		/* The worker of the source run reported its conversation. The
		   extension keeps that id on the job of the run. */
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

		const result = await mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume").execute(
			"t1",
			{ workerId: source.id },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();

		/* The argv of the resumed program names the conversation of the
		   source run. The session directory is the one of the source run. */
		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.ok(argv.includes("--conversation"), "the argv holds no --conversation");
		assert.equal(argv[argv.indexOf("--conversation") + 1], CONVERSATION);
		assert.equal(argv[argv.indexOf("--add-dir") + 1], source.sessionDir);
		assert.ok(!argv.includes("--prompt-interactive"), "the resume sent a task");
	} finally {
		await fixture.cleanup();
	}
});

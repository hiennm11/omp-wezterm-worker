/**
 * The execution ledger of a resumed and of a restored worker of the
 * Antigravity CLI.
 *
 * A run that starts writes the evidence of its observations into the ledger
 * of the run. A resumed run and a restored run must do the same, because the
 * rows of the ledger live in the database and survive a restart of the
 * owner.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * of the session, so every observation goes through the real code path.
 */

import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { test } from "node:test";

import { executionsOfRun } from "../extensions/lib/executions.ts";
import { observationFile } from "../extensions/lib/observation-store.ts";
import { restoreAgyRunState } from "../extensions/lib/reattach-agy.ts";
import { resumeAgyWorker } from "../extensions/lib/resume-agy.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { type AgyFixture, agyFixture, flush, TASK } from "./agy-helpers.ts";

/** The id of the conversation that the fake program reports. */
const CONVERSATION = "fake-conversation";

/**
 * A source run that ended.
 *
 * The run holds the conversation that the program reported, so a resume can
 * restore the history of the run.
 */
async function sourceRun(fixture: AgyFixture, jobId: string) {
	const source = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(source.status, "running", source.error ?? "the spawn was refused");
	source.status = "completed";
	source.paneId = null;
	fixture.rt.jobs.set(source.id, source);
	return source;
}

test("a resumed run writes the rows of the ledger of its observations", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-resume-ledger-src");
		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-resume-ledger",
			source,
			conversationId: CONVERSATION,
			message: "Continue with the task of the source run.",
		});
		assert.equal(resumed.status, "running", resumed.error ?? "the resume was refused");
		await flush();

		/* The hooks of the resumed session report the calls of the worker.
		   The rows of the ledger of the resumed run hold them. */
		const program = fixture.programs()[1];
		assert.ok(program, "the program did not start again");
		await program.hook("PreToolUse", { toolCall: { id: "call-resumed", name: "run_command" } });
		await flush();

		const rows = executionsOfRun(fixture.rt.openDb(), resumed.id);
		assert.equal(rows.length, 1, "the resumed run wrote no row of its ledger");
		assert.equal(rows[0].callId, "call-resumed");
		assert.equal(rows[0].state, "open");
	} finally {
		await fixture.cleanup();
	}
});

test("a restored run writes the rows of the ledger of its observations", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-restore-ledger-src");
		/* The crash of the owner lost the memory of the run. The new owner
		   restores the run and gives the worker a bridge again. */
		const state = restoreAgyRunState(fixture.rt, source);
		assert.ok(state, "the restored run holds no state");

		/* The state of the restored run carries the writer of the ledger, so
		   every observation of the worker settles a row. */
		const writer = state.record;
		assert.equal(typeof writer, "function", "the restored run carries no writer of its ledger");
		writer?.({
			backend: "agy",
			runId: source.id,
			sessionId: null,
			source: "agy.pretooluse",
			payload: { event: "PreToolUse", toolCall: { id: "call-restored", name: "run_command" } },
		});

		const rows = executionsOfRun(fixture.rt.openDb(), source.id);
		assert.equal(rows.length, 1, "the restored run wrote no row of its ledger");
		assert.equal(rows[0].callId, "call-restored");
		assert.equal(rows[0].state, "open");
	} finally {
		await fixture.cleanup();
	}
});

test("a restored run replays the saved observations into the ledger", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-replay-ledger-src");
		const bridge = fixture.rt.bridges.get(source.id);
		assert.ok(bridge, "the run holds no bridge");

		/* The observations of the run are durable. The file of the session
		   directory holds them, so a restored run replays them. */
		const observation = {
			backend: "agy",
			runId: source.id,
			sessionId: null,
			source: "agy.pretooluse",
			payload: { event: "PreToolUse", toolCall: { id: "call-replayed", name: "run_command" } },
		};
		writeFileSync(observationFile(source.sessionDir, source.id), `${JSON.stringify(observation)}\n`, "utf8");

		/* The restored run replays the saved observations. The rows of the
		   ledger of the run hold them. */
		restoreAgyRunState(fixture.rt, source);
		const rows = executionsOfRun(fixture.rt.openDb(), source.id);
		assert.equal(rows.length, 1, "the restored run wrote no row for the saved observation");
		assert.equal(rows[0].callId, "call-replayed");
	} finally {
		await fixture.cleanup();
	}
});

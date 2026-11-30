/**
 * The worker of the Antigravity CLI.
 *
 * The worker reports its task state, takes steering, and uses the channel
 * and the facts. The main session reads the same replies as for the other
 * backends.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * and the real MCP server of the session, so every proof goes through the
 * real code path. The tests read a real report file of a real run.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { readAgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { agyBoundReport } from "../extensions/lib/agy-report.ts";
import { readChannelNotes } from "../extensions/lib/channel-store.ts";
import { CYCLE_SETTLE_MS } from "../extensions/lib/cycle-state.ts";
import { readProposedFacts } from "../extensions/lib/facts-store.ts";
import { readReports } from "../extensions/lib/report-store.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { agySteerProven, steerAgyWorker } from "../extensions/lib/steer-agy.ts";
import { registerFactsTool } from "../extensions/worker-tools/facts.ts";
import { registerNoteToWorkerTool } from "../extensions/worker-tools/note-to-worker.ts";
import { agyFixture, fakeClock, flush, TASK, toolText } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

/** The text of a result of a worker that finishes its task. */
const RESULT = "The file holds the text BASELINE.";

test("a report of an agy worker lands in the report file of the run", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-report", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");
		await fake.tool("wezterm_worker_report", { state: "working", detail: "The worker reads the file." });
		const reports = readReports(job.sessionDir, job.id);
		assert.equal(reports.length, 1, "the report did not reach the report file");
		assert.equal(reports[0]?.state, "working");
		assert.equal(reports[0]?.runId, job.id);
	} finally {
		await fixture.cleanup();
	}
});

test("a report of an older cycle never finishes newer work", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-cycle", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");

		/* The first cycle of the session. The worker reports that it waits
		   for a decision. */
		await fake.tool("wezterm_worker_report", { state: "needs_input", needs: "The owner must answer." });
		const first = readReports(job.sessionDir, job.id);
		assert.equal(first.length, 1);
		const firstCycle = first[0]?.cycleId;
		assert.ok(firstCycle, "the first report named no cycle");

		/* A second input opens a new cycle. The report of the old cycle
		   stays in the file, and it never finishes the new work. */
		await fake.hook("PreInvocation", { lastUserInput: "Carry on with the second part." });
		await fake.tool("wezterm_worker_report", { state: "completed", result: RESULT });
		const second = readReports(job.sessionDir, job.id);
		assert.equal(second.length, 2, "the second report did not reach the report file");
		assert.notEqual(second[1]?.cycleId, firstCycle, "the second report named the old cycle");

		/* The owner reads only the reports of the current cycle. A report of
		   the first cycle never finishes the work of the second cycle. */
		const bound = agyBoundReport(second, second[1]?.cycleId ?? null);
		assert.equal(bound?.cycleId, second[1]?.cycleId);
		const older = agyBoundReport(second, "a-cycle-that-never-ran");
		assert.equal(older, null, "a report of another cycle decided the state of the run");
	} finally {
		await fixture.cleanup();
	}
});

test("a note of the main session reaches the worker one time", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-note", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");
		fixture.rt.jobs.set(job.id, job);
		fixture.rt.sessionId = "session-main";
		seedOwner(fixture.rt, job.id, "session-main");

		/* The main session writes a note with its own tool. The tool writes
		   into the channel of the run of the worker. */
		const note = await mainToolOf(
			fixture.rt,
			registerNoteToWorkerTool,
			"wezterm_worker_note_to_worker",
		).execute("t1", { workerId: job.id, text: "The build needs Java 21." });
		assert.equal(note.isError, undefined);
		assert.match(note.content[0]?.text ?? "", /is in the channel of worker/);

		/* The worker reads the note with its own tool of the MCP server of
		   the session. The tool of the server forwards the read to the bridge
		   of the owner, and the bridge reads the file of the channel. */
		const first = await fake.tool("wezterm_worker_notes_from_main", { afterSeq: 0 });
		assert.match(toolText(first), /The build needs Java 21\./);

		/* A read after the number of the note gives no note. The note reaches
		   the worker one time. */
		const second = await fake.tool("wezterm_worker_notes_from_main", { afterSeq: 1 });
		assert.doesNotMatch(toolText(second), /The build needs Java 21\./);
		assert.equal(readChannelNotes(job.sessionDir, "main").length, 1, "the channel holds more than one note");
	} finally {
		await fixture.cleanup();
	}
});

test("a cycle that ends without a report gets one reminder", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-remind", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");

		/* The cycle ends without a report. */
		await fake.hook("Stop", { fullyIdle: true });
		await flush();

		/* The clock starts after the hook wrote the time of the cycle, so
		   the times of the extension and the times of the hook agree. */
		const clock = fakeClock();
		try {
			monitorAgyJob(fixture.rt, job, () => undefined);
			/* The reminder goes into the pane of the worker, once per cycle. */
			clock.advance(CYCLE_SETTLE_MS);
			fixture.tick();
			await flush();
			fixture.tick();
			await flush();
			const reminders = fixture.prompts.filter((text) => text.includes("wezterm_worker_report"));
			assert.equal(reminders.length, 1, "the cycle got more than one reminder");
		} finally {
			clock.restore();
		}
	} finally {
		await fixture.cleanup();
	}
});

test("a stop hook with fullyIdle false keeps the cycle open", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-open", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");

		/* The cycle ends at a stop hook with the field `fullyIdle` and the
		   value true. Another value leaves the cycle open. */
		await fake.hook("Stop", { fullyIdle: false });
		await flush();
		const cycle = readAgyCycle(job.sessionDir);
		assert.ok(cycle, "the session holds no cycle");
		assert.equal(cycle.closedAt, null, "the cycle ended at a stop hook with fullyIdle false");

		/* A stop hook with the value true ends the cycle. */
		await fake.hook("Stop", { fullyIdle: true });
		await flush();
		const closed = readAgyCycle(job.sessionDir);
		assert.ok(closed, "the session holds no cycle");
		assert.notEqual(closed.closedAt, null, "the cycle stayed open at a stop hook with fullyIdle true");
	} finally {
		await fixture.cleanup();
	}
});

test("a report that arrives while a call waits for the person does not finish the task", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-perm", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");

		/* A call of the program waits for the person. The hook of the tool
		   use names the call and its id. The call is not the report tool,
		   because a call of the report tool opens no row. */
		await fake.hook("PreToolUse", {
			toolCall: { id: "call-1", name: "run_command" },
		});
		await fake.tool("wezterm_worker_report", { state: "completed", result: RESULT });
		await flush();

		/* The monitor reads the report, but the open call blocks the
		   completion. The extension never answers the prompt of the person. */
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(job.status, "running", "the report finished the task while a call waited for the person");
	} finally {
		await fixture.cleanup();
	}
});

test("a fact that the worker proposes reaches the fact store of the owner", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-fact", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");
		fixture.rt.jobs.set(job.id, job);
		fixture.rt.sessionId = "session-main";
		seedOwner(fixture.rt, job.id, "session-main");

		/* The worker proposes a fact with its own tool of the MCP server of
		   the session. The server forwards the call to the bridge of the
		   owner, and the bridge writes the file of the proposed facts. */
		const answer = await fake.tool("wezterm_worker_propose_fact", {
			key: "build",
			text: "The build fails on Windows.",
		});
		assert.match(toolText(answer), /proposed/);

		const facts = readProposedFacts(job.sessionDir);
		assert.equal(facts.length, 1, "the fact did not reach the store");
		assert.equal(facts[0]?.key, "build");
		assert.equal(facts[0]?.text, "The build fails on Windows.");
		assert.equal(facts[0]?.writer, job.id);

		/* The main session promotes the fact with its own tool. The reply
		   names the worker that proposed the fact. */
		const promoted = await mainToolOf(fixture.rt, registerFactsTool, "wezterm_worker_facts").execute("t2", {
			action: "promote",
			workerId: job.id,
			key: "build",
		});
		assert.equal(promoted.isError, undefined);
		assert.match(promoted.content[0]?.text ?? "", /fact 'build' of worker wz-agy-fact is promoted/);
		const listed = await mainToolOf(fixture.rt, registerFactsTool, "wezterm_worker_facts").execute("t3", {
			action: "list",
		});
		assert.match(listed.content[0]?.text ?? "", /build \[promoted\]/);
	} finally {
		await fixture.cleanup();
	}
});

test("a steer of an agy worker takes effect and proves its delivery", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-steer", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");

		const bridge = fixture.rt.bridges.get(job.id);
		assert.ok(bridge, "the run holds no bridge");

		/* A text that no hook of the session holds has no proof. The state of
		   the agent in Herdr proves nothing for this backend. */
		assert.equal(
			agySteerProven(bridge.observations, "Stop the survey and read the parser only."),
			false,
			"a text that no hook holds proved its delivery",
		);

		const outcome = await steerAgyWorker(
			async (text) => {
				fixture.prompts.push(text);
				fake.send(text);
				return { ok: true, error: null };
			},
			() => bridge.observations,
			"Stop the survey and read the parser only.",
		);
		assert.equal(outcome.ok, true, outcome.error ?? "the delivery was not confirmed");
		assert.equal(outcome.attempts, 1, "the extension sent the instruction more than once");
		const sent = fixture.prompts.filter((text) => text.includes("Stop the survey"));
		assert.equal(sent.length, 1, "the extension sent the instruction more than once");
		assert.equal(
			agySteerProven(bridge.observations, "Stop the survey and read the parser only."),
			true,
			"no hook of the session holds the text of the instruction",
		);
	} finally {
		await fixture.cleanup();
	}
});

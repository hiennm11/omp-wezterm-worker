/**
 * The startup block and the usage of a worker of the Antigravity CLI.
 *
 * A worker in a folder that the program does not trust waits at the trust
 * dialog of the program. The command `herdr agent start` answers with the
 * error `agent_not_ready`, and the `SessionStart` hook never runs. The
 * extension raises the event of the block and never answers the dialog.
 *
 * The program reports no count of tokens in its TUI. Every usage field of a
 * worker of this backend stays missing, and the status tool and the delivery
 * show the word `unknown` for each one of them.
 */

import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { agyStartupBlockReason, resolveAgyStartupBlock } from "../extensions/lib/agy-startup.ts";
import { agyUsageReport } from "../extensions/lib/agy-usage.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { statusRow } from "../extensions/lib/status-row.ts";
import { formatUsage, usageReport } from "../extensions/lib/usage-report.ts";
import { agyFixture, fakeClock, flush, TASK } from "./agy-helpers.ts";
import { freshDb } from "./execution-helpers.ts";

/** The text of a result of a worker that finishes its task. */
const RESULT = "The file holds the text BASELINE.";

test("the error agent_not_ready of herdr agent start with a missing SessionStart raises the startup block", async () => {
	const fixture = agyFixture(undefined, { agentNotReady: true });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-block", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.match(job.error ?? "", /agent_not_ready/);

		/* The monitor reads the two facts. The error of the start and the
		   missing `SessionStart` hook raise the event. */
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		const events = pendingEvents(fixture.rt.openDb());
		assert.equal(events.length, 1, "the run raised no event for the startup block");
		assert.equal(events[0].condition, "startup_blocked");
		assert.equal(events[0].runId, job.id);
		/* The extension never answers the trust dialog. The pane of the
		   worker stays open, so the person can answer it. */
		assert.notEqual(job.paneId, null, "the pane of a blocked worker was closed");
	} finally {
		await fixture.cleanup();
	}
});

test("a start that Herdr accepts raises no startup block", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-noblock", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(
			pendingEvents(fixture.rt.openDb()).length,
			0,
			"a worker whose session started raised the event of the startup block",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("the startup block needs the error of the start and the missing SessionStart hook", () => {
	/* The two facts decide the block. A run with only one of them waits at
	   no dialog, so it raises no event. */
	const refused = createAgyRunState("wz-agy-refused");
	refused.startNotReady = true;
	assert.equal(agyStartupBlockReason(refused), "trust_dialog", "the two facts raised no block");

	const started = createAgyRunState("wz-agy-started");
	started.startNotReady = true;
	started.sessionStarted = true;
	assert.equal(agyStartupBlockReason(started), null, "a started session raised the block");

	const accepted = createAgyRunState("wz-agy-accepted");
	assert.equal(agyStartupBlockReason(accepted), null, "an accepted start raised the block");
});

test("a run without the event of the startup block writes nothing when it resolves", () => {
	const { db, dir } = freshDb();
	try {
		resolveAgyStartupBlock(db, "wz-agy-noevent", 1000);
		assert.equal(pendingEvents(db).length, 0, "the resolve created an event of its own");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a later SessionStart hook resolves the startup block", async () => {
	const fixture = agyFixture(undefined, { agentNotReady: true });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-resolve", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(
			pendingEvents(fixture.rt.openDb()).length,
			1,
			"the run raised no event for the startup block",
		);

		/* The person answered the trust dialog of the program. The session
		   started, so the hook of the start of the session ran. */
		const state = fixture.rt.agyStates.get(job.id);
		assert.ok(state, "the run holds no state");
		state.sessionStarted = true;

		fixture.tick();
		await flush();
		assert.equal(
			pendingEvents(fixture.rt.openDb()).length,
			0,
			"the event of the startup block stayed open after the session started",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("every usage field of an agy worker stays missing", () => {
	const report = agyUsageReport();
	assert.equal(report.state, "unknown");
	assert.equal(report.totals, null, "the report of the usage holds totals");
	assert.equal(report.cost, null, "the report of the usage holds a cost");
	assert.deepEqual(report.missing, [
		"input",
		"output",
		"cacheRead",
		"cacheWrite",
		"reasoning",
		"total",
		"cost",
	]);
});

test("the status tool shows the word unknown for every missing usage field", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-usage", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		/* The row of the status tool reads the usage of the run. The row
		   decides that the usage of a worker of this backend is missing, so
		   the caller passes the reading of OMP. */
		const row = statusRow(job, Date.now(), usageReport(null, "no transcript"), fixture.rt, null);
		const text = formatUsage(row.usage);
		assert.equal(row.usage.state, "unknown", "the row of the status tool holds a measured usage");
		assert.deepEqual(
			row.usage.missing,
			["input", "output", "cacheRead", "cacheWrite", "reasoning", "total", "cost"],
			"the row of the status tool names no missing usage field",
		);
		for (const field of row.usage.missing ?? []) {
			assert.match(text, new RegExp(`${field} unknown`), `the status hides the field ${field}`);
		}
		assert.doesNotMatch(text, /\b0 tokens\b/, "the status claims a zero of tokens");
	} finally {
		await fixture.cleanup();
	}
});

test("the delivery shows the word unknown for every missing usage field", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-deliver", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		/* The delivery goes through the real path of the extension. The text
		   that reaches the main session must name every missing field. */
		const delivered: string[] = [];
		fixture.rt.sendToMainSession = (text) => {
			delivered.push(text);
			return "sendUserMessage";
		};
		createDeliver(fixture.rt)(job);
		assert.equal(delivered.length, 1, "the delivery reached no main session");
		const text = delivered[0];
		for (const field of ["input", "output", "cacheRead", "cacheWrite", "reasoning", "total", "cost"]) {
			assert.match(text, new RegExp(`${field} unknown`), `the delivery hides the field ${field}`);
		}
		assert.doesNotMatch(text, /\b0 tokens\b/, "the delivery claims a zero of tokens");
	} finally {
		await fixture.cleanup();
	}
});

test("the result of a worker of the Antigravity CLI reaches the owner", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-result", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");
		await fake.tool("wezterm_worker_report", { state: "completed", result: RESULT });
		await flush();
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(job.status, "completed", job.error ?? "the worker did not finish");
		assert.equal(job.result, RESULT);
	} finally {
		await fixture.cleanup();
	}
});

test("the last hook observation is the sign of activity of an agy worker", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-idle", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = fixture.program();
		assert.ok(fake, "the program did not start");
		const clock = fakeClock();
		try {
			/* The worker writes no OMP transcript, so a hook observation is
			   the only sign of activity. */
			await fake.hook("PreInvocation", { lastUserInput: "Carry on." });
			await flush();
			monitorAgyJob(fixture.rt, job, () => undefined);
			fixture.tick();
			const afterHook = job.lastActivityAt;
			assert.ok(afterHook > 0, "the hook observation gave no sign of activity");

			/* The clock moves past the idle deadline, but a hook observation
			   keeps the worker alive. */
			clock.advance(120_000);
			await fake.hook("PreInvocation", { lastUserInput: "Carry on." });
			await flush();
			fixture.tick();
			assert.equal(job.status, "running", "the idle deadline stopped a worker that keeps working");
			assert.ok(job.lastActivityAt > afterHook, "the hook observation changed no sign of activity");
		} finally {
			clock.restore();
		}
	} finally {
		await fixture.cleanup();
	}
});

test("the total deadline stops an agy worker", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-deadline",
			task: TASK,
			cwd: fixture.dir,
			timeoutMs: 1000,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const clock = fakeClock();
		try {
			clock.advance(120_000);
			monitorAgyJob(fixture.rt, job, () => undefined);
			fixture.tick();
			await flush();
			assert.equal(job.status, "failed", "the total deadline did not stop the worker");
			assert.match(job.error ?? "", /timed out/);
		} finally {
			clock.restore();
		}
	} finally {
		await fixture.cleanup();
	}
});

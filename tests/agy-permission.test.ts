/**
 * The permission box of a worker of the Antigravity CLI.
 *
 * The program shows a box when a shell command of a worker needs a
 * permission. The extension finds the box in the pane, tells the owner, and
 * holds the state of the worker. The extension never sends a key into that
 * pane, and it never answers the box.
 *
 * The tests use the real text of a pane. The text of a box that holds a
 * command that the pane wrapped gives the second fixture.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { agyPermissionDecision, permissionBoxCommand } from "../extensions/lib/agy-permission.ts";
import { watchAgyPermissionBox } from "../extensions/lib/agy-permission-watch.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { statusRow } from "../extensions/lib/status-row.ts";
import { usageReport } from "../extensions/lib/usage-report.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";

/** The text of a real pane that shows the box of a shell command. */
const BOX = [
	"Requesting permission for:",
	"   git log --oneline -1",
	"",
	"Run this command?",
	"> 1. Yes, run command",
	"  2. Yes, and always allow in this conversation for commands",
	"that start with 'git log --oneline -1'",
	"  3. Yes, and always allow for commands that start with 'git",
	"log --oneline -1' (Persist to settings.json)",
	"  4. No, cancel",
].join("\n");

/** The text of a pane whose box holds a command that the pane cut. */
const CUT_BOX = [
	"Requesting permission for:",
	"   git -C C:/Users/Admin/.omp/agent/wezterm-workers/worktrees/wz-mx6yq968-3 log --o",
	"neline -1",
	"",
	"Run this command?",
].join("\n");

/** The command that the cut box holds. */
const CUT_COMMAND =
	"git -C C:/Users/Admin/.omp/agent/wezterm-workers/worktrees/wz-mx6yq968-3 log --oneline -1";

/** The text of a pane whose box holds a command with a space inside it. */
const SPACE_BOX = ["Requesting permission for:", "   git log --oneline -1", "", "Run this command?"].join(
	"\n",
);

/** The text of a pane that holds a box for another command. */
const OTHER_BOX = [
	"Requesting permission for:",
	"   git status --short",
	"",
	"Run this command?",
	"> 1. Yes, run command",
].join("\n");

/** The text of a pane that holds no box. */
const NO_BOX = "bypass permissions on\n> Ready.\n";

test("the text of a box gives the command of the box", () => {
	assert.equal(permissionBoxCommand(BOX), "git log --oneline -1");
});

test("a box that holds a command that the pane cut at the column gives the whole command", () => {
	assert.equal(permissionBoxCommand(CUT_BOX), CUT_COMMAND);
});

test("a box that holds a command with a space inside it keeps that space", () => {
	assert.equal(permissionBoxCommand(SPACE_BOX), "git log --oneline -1");
});

test("a pane without the box gives no command", () => {
	assert.equal(permissionBoxCommand(NO_BOX), null);
});

test("a pane with the line of the box and no question gives no command", () => {
	assert.equal(permissionBoxCommand("Requesting permission for:\n   git log\n"), null);
});

test("a pane with the question and no line of the box gives no command", () => {
	assert.equal(permissionBoxCommand("Run this command?\n> 1. Yes, run command\n"), null);
});

test("the same box sends no second notice and a new command sends a new notice", () => {
	const first = agyPermissionDecision(null, "git log --oneline -1");
	assert.equal(first.notice, true, "the first box sends no notice");
	assert.equal(first.command, "git log --oneline -1");

	const second = agyPermissionDecision(first.command, "git log --oneline -1");
	assert.equal(second.notice, false, "the same box sends a second notice");
	assert.equal(second.command, "git log --oneline -1");

	const gone = agyPermissionDecision(second.command, null);
	assert.equal(gone.notice, false, "a pane without a box sends a notice");
	assert.equal(gone.command, null);

	const other = agyPermissionDecision(gone.command, "git status --short");
	assert.equal(other.notice, true, "a new command sends no notice");
	assert.equal(other.command, "git status --short");
});

test("the monitor finds the box of a worker and tells the owner once", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-box", task: TASK, cwd: fixture.dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();

		const events = pendingEvents(fixture.rt.openDb());
		assert.equal(events.length, 1, "the box of the pane raised no notice");
		assert.equal(events[0].condition, "permission_box");
		assert.equal(JSON.parse(events[0].payload ?? "{}").command, "git log --oneline -1");

		/* The box stays open. A second poll finds the same box, so it sends
		   no second notice. */
		fixture.tick();
		await flush();
		assert.equal(pendingEvents(fixture.rt.openDb()).length, 1, "the box sent a second notice");
	} finally {
		await fixture.cleanup();
	}
});

test("the monitor names the whole command of a box that the pane cut", async () => {
	const fixture = agyFixture(undefined, { paneText: CUT_BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-cut", task: TASK, cwd: fixture.dir });
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();

		const events = pendingEvents(fixture.rt.openDb());
		assert.equal(events.length, 1, "the cut box raised no notice");
		assert.equal(
			JSON.parse(events[0].payload ?? "{}").command,
			CUT_COMMAND,
			"the notice holds a command that the pane cut",
		);

		const row = statusRow(job, Date.now(), usageReport(null, "no transcript"), fixture.rt, null);
		assert.equal(row.permission?.command, CUT_COMMAND, "the status holds a command that the pane cut");
	} finally {
		await fixture.cleanup();
	}
});

test("a new command in the pane sends a new notice", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-box2", task: TASK, cwd: fixture.dir });
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(pendingEvents(fixture.rt.openDb()).length, 1, "the first box raised no notice");

		fixture.setPaneText(OTHER_BOX);
		fixture.tick();
		await flush();
		const events = pendingEvents(fixture.rt.openDb());
		assert.equal(events.length, 2, "the new command sent no notice");
		assert.equal(JSON.parse(events[1].payload ?? "{}").command, "git status --short");
	} finally {
		await fixture.cleanup();
	}
});

test("the status of a worker that waits for a permission names the state and the command", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-box3", task: TASK, cwd: fixture.dir });
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();

		const row = statusRow(job, Date.now(), usageReport(null, "no transcript"), fixture.rt, null);
		assert.equal(row.permission?.state, "waits for a permission", "the row names no state");
		assert.equal(row.permission?.command, "git log --oneline -1", "the row names no command");

		/* The box is gone. The state of the worker clears. */
		fixture.setPaneText(NO_BOX);
		fixture.tick();
		await flush();
		const after = statusRow(job, Date.now(), usageReport(null, "no transcript"), fixture.rt, null);
		assert.equal(after.permission, null, "the state of the worker stayed after the box was gone");
	} finally {
		await fixture.cleanup();
	}
});

test("the task file of an agy worker names the worktree", async () => {
	const fixture = agyFixture();
	try {
		fixture.rt.git = async (_cwd, args) => {
			if (args[0] === "rev-parse") return { code: 0, stdout: "true", stderr: "" };
			return { code: 0, stdout: "", stderr: "" };
		};
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-task",
			task: TASK,
			cwd: fixture.dir,
			isolated: true,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.ok(job.worktreePath, "the run holds no worktree");
		const text = readFileSync(join(job.sessionDir, ".agy-task.md"), "utf8");
		assert.match(text, /worktree/i, "the task file names no worktree");
		assert.ok(text.includes(job.worktreePath), "the task file names no path of the worktree");
		assert.match(text, /shell command/i, "the task file says nothing about the shell commands");
		assert.match(text, /mcp_weztermworker_wezterm_worker_report/, "the task file names no report tool");
	} finally {
		await fixture.cleanup();
	}
});

test("the task file of an agy worker without a worktree names the report tool", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-task-report",
			task: TASK,
			cwd: fixture.dir,
			isolated: false,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.equal(job.worktreePath, null, "the run holds an unexpected worktree");
		const text = readFileSync(join(job.sessionDir, ".agy-task.md"), "utf8");
		assert.match(text, /mcp_weztermworker_wezterm_worker_report/, "the task file names no report tool");
	} finally {
		await fixture.cleanup();
	}
});

test("the extension sends no key into the pane of a box", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-nokey", task: TASK, cwd: fixture.dir });
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		const sends = fixture.herdrCalls().filter((call) => call[0] === "pane" && call[1] === "send-keys");
		assert.deepEqual(sends, [], "the extension sent a key into the pane of a box");
	} finally {
		await fixture.cleanup();
	}
});

test("a worker of this backend on WezTerm reads no pane and raises no notice", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await spawnAgyWorker(fixture.rt, { jobId: "wz-agy-wezterm", task: TASK, cwd: fixture.dir });
		/* The first release covers Herdr only. A worker on WezTerm reads no
		   pane, so it raises no notice. The extension does not refuse it. */
		job.runtime = "wezterm";
		const state = fixture.rt.agyStates.get(job.id);
		assert.ok(state, "the run holds no state");
		const command = await watchAgyPermissionBox(fixture.rt, job, state, Date.now());
		assert.equal(command, null, "the worker on WezTerm found a box");
		assert.equal(state.permissionCommand, null, "the worker on WezTerm holds a box");
		assert.equal(pendingEvents(fixture.rt.openDb()).length, 0, "the worker on WezTerm raised a notice");
		assert.equal(job.status, "running", job.error ?? "the worker on WezTerm was refused");
	} finally {
		await fixture.cleanup();
	}
});

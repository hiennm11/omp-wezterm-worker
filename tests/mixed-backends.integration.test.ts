/**
 * One OMP session with a real OMP worker and a real Claude Code worker.
 *
 * The two workers run at the same time. Each one writes a file in its own
 * worktree and reports its task as completed. The test then checks the
 * acknowledgement and the cleanup of each worker apart from the other:
 * the cleanup refuses a result that nobody acknowledged, keeps a worktree
 * that holds changes, and a force removes it while the branch survives.
 *
 * The file holds a second case. That case runs a real OMP worker and a real
 * worker of the Antigravity CLI in one session. The worker of the Antigravity
 * CLI waits at the trust dialog of the program in a new folder, so the test
 * answers that dialog, as the person does.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { answerTrustDialogs } from "./claude-trust-helpers.ts";
import {
	createHost,
	detailString,
	gatedTask,
	RELEASE_FILE,
	removeDir,
	sessionContext,
	waitFor,
} from "./harness.ts";
import {
	agyTaskFor,
	changedPaths,
	FINAL_STATUSES,
	FINISH_WAIT_MS,
	makeRepo,
	type Row,
	readRow,
	taskFor,
} from "./mixed-backends-helpers.ts";

/** The programs the test needs. */
function hasProgram(name: string): boolean {
	const probe = spawnSync(name, ["--version"], { windowsHide: true, encoding: "utf8" });
	return probe.status === 0 || probe.status === 1;
}

const CAN_RUN =
	hasProgram("omp") && hasProgram("claude") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

/**
 * The programs that the case of the Antigravity CLI needs.
 *
 * The case skips when the program of the Antigravity CLI or Herdr is
 * missing. A missing program proves nothing, so the case never reports a
 * pass that it did not observe.
 */
const CAN_RUN_AGY = hasProgram("agy") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

/**
 * The folder that the trust store of the user holds.
 *
 * The Antigravity CLI asks the person for the trust of a folder that it does
 * not know. The extension never answers that dialog, so the test must run
 * the worker of the Antigravity CLI in a folder that the store holds.
 */
const TRUSTED_HOME = "C:\\Users\\Admin";

test("an OMP worker and a Claude worker run in one session and are handled apart", {
	skip: !CAN_RUN ? "omp, claude or herdr is not available, or this is not a Herdr session" : false,
}, async () => {
	const repo = makeRepo();
	const stateDir = mkdtempSync(join(tmpdir(), "wt-mixed-state-"));
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));
	const stopAnswering = answerTrustDialogs();

	try {
		const claude = await host.call("wezterm_spawn_worker", {
			task: gatedTask(taskFor("claude")),
			cwd: repo,
			label: "mixed-claude",
			backend: "claude",
			model: "haiku",
			isolated: true,
			placement: "tab",
		});
		const claudeId = detailString(claude.details, "workerId") ?? "";
		const claudeTree = detailString(claude.details, "worktreePath") ?? "";
		assert.ok(claudeId, `The Claude spawn returned no worker id: ${host.text(claude)}`);
		assert.ok(
			claudeTree,
			`The Claude worker got no worktree: ${host.text(claude)} ${JSON.stringify(claude.details)}`,
		);

		const omp = await host.call("wezterm_spawn_worker", {
			task: gatedTask(taskFor("omp")),
			cwd: repo,
			label: "mixed-omp",
			isolated: true,
			placement: "tab",
		});
		const ompId = detailString(omp.details, "workerId") ?? "";
		const ompTree = detailString(omp.details, "worktreePath") ?? "";
		assert.ok(ompId, `The OMP spawn returned no worker id: ${host.text(omp)}`);
		assert.ok(ompTree, `The OMP worker got no worktree: ${host.text(omp)} ${JSON.stringify(omp.details)}`);
		assert.notEqual(ompTree, claudeTree, "The two workers share one worktree");

		// --- both workers wait for the file of the release ---
		//
		// The two tasks wait for a file that the test writes. The workers
		// therefore run at the same time because the test says so, and not
		// because the machine was fast enough.
		const bothRunning = await waitFor(
			async () => {
				const ompRow = await readRow(host, ompId);
				const claudeRow = await readRow(host, claudeId);
				return ompRow?.status === "running" && claudeRow?.status === "running";
			},
			FINISH_WAIT_MS,
			1000,
		);
		assert.ok(bothRunning, "The two workers never ran at the same time");

		// --- the release ends both workers ---
		for (const tree of [ompTree, claudeTree]) {
			writeFileSync(join(tree, RELEASE_FILE), "go\n", "utf8");
		}

		// --- both workers finish, each on its own backend ---
		let ompRow: Row | null = null;
		let claudeRow: Row | null = null;
		const finished = await waitFor(
			async () => {
				ompRow = await readRow(host, ompId);
				claudeRow = await readRow(host, claudeId);
				return (
					ompRow !== null &&
					claudeRow !== null &&
					FINAL_STATUSES.includes(ompRow.status) &&
					FINAL_STATUSES.includes(claudeRow.status)
				);
			},
			FINISH_WAIT_MS,
			1000,
		);
		const rows = `omp=${JSON.stringify(ompRow)} claude=${JSON.stringify(claudeRow)}`;
		assert.ok(finished, `The workers did not both finish: ${rows}`);
		assert.deepEqual(ompRow, { status: "completed", backend: "OMP" }, rows);
		assert.deepEqual(claudeRow, { status: "completed", backend: "Claude Code" }, rows);

		// --- each worker left its own work in its own worktree ---
		for (const [name, tree] of [
			["OMP", ompTree],
			["Claude", claudeTree],
		] as const) {
			assert.ok(existsSync(join(tree, "worker-output.txt")), `The ${name} worker output is gone`);
			assert.ok(changedPaths(tree).length > 0, `The ${name} worktree has no changes`);
		}

		// --- the cleanup refuses a result that nobody acknowledged ---
		const ompEvent = `ev-${ompId}-result`;
		const claudeEvent = `ev-${claudeId}-result`;
		const ompRefused = await host.call("wezterm_worker_cleanup", { workerId: ompId });
		const claudeRefused = await host.call("wezterm_worker_cleanup", { workerId: claudeId });
		assert.equal(ompRefused.isError, true, "The cleanup passed an unacknowledged OMP result");
		assert.equal(claudeRefused.isError, true, "The cleanup passed an unacknowledged Claude result");
		assert.match(host.text(ompRefused), new RegExp(ompEvent));
		assert.match(host.text(claudeRefused), new RegExp(claudeEvent));

		// --- the acknowledgement of one worker does not settle the other ---
		const ackOmp = await host.call("wezterm_worker_ack", {
			workerId: ompId,
			eventId: ompEvent,
			disposition: "accepted",
		});
		assert.notEqual(ackOmp.isError, true, `The OMP acknowledgement failed: ${host.text(ackOmp)}`);
		const claudeStillRefused = await host.call("wezterm_worker_cleanup", { workerId: claudeId });
		assert.equal(
			claudeStillRefused.isError,
			true,
			"The acknowledgement of the OMP result settled the Claude result",
		);

		const ackClaude = await host.call("wezterm_worker_ack", {
			workerId: claudeId,
			eventId: claudeEvent,
			disposition: "accepted",
		});
		assert.notEqual(ackClaude.isError, true, `The Claude acknowledgement failed: ${host.text(ackClaude)}`);

		// --- the cleanup keeps a worktree that holds changes ---
		for (const [name, id, tree] of [
			["OMP", ompId, ompTree],
			["Claude", claudeId, claudeTree],
		] as const) {
			const kept = await host.call("wezterm_worker_cleanup", { workerId: id });
			assert.ok(existsSync(tree), `The cleanup removed the ${name} worktree that holds changes`);
			assert.match(host.text(kept), /kept/, `The ${name} cleanup did not report that it kept the work`);
			assert.match(host.text(kept), /worker-output\.txt/, `The ${name} cleanup did not list the changes`);
		}

		// --- a force removes each worktree, and each branch survives ---
		for (const [id, tree] of [
			[ompId, ompTree],
			[claudeId, claudeTree],
		] as const) {
			await host.call("wezterm_worker_cleanup", { workerId: id, force: true });
			assert.ok(!existsSync(tree), "The cleanup with force did not remove a worktree");
		}
		const branches = spawnSync("git", ["branch", "--list", "omp/worker/*"], { cwd: repo, encoding: "utf8" });
		assert.ok(branches.stdout.includes(`omp/worker/${ompId}`), "The branch of the OMP worker is gone");
		assert.ok(branches.stdout.includes(`omp/worker/${claudeId}`), "The branch of the Claude worker is gone");
	} finally {
		stopAnswering();
		await host.cleanup();
		await removeDir(repo);
	}
});

test("an OMP worker and an Antigravity worker run in one session and are handled apart", {
	skip: !CAN_RUN_AGY ? "agy or herdr is not available, or this is not a Herdr session" : false,
}, async () => {
	const repo = makeRepo();
	const stateDir = mkdtempSync(join(tmpdir(), "wt-mixed-agy-state-"));
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));
	const stopAnswering = answerTrustDialogs();

	try {
		/* The Antigravity CLI asks the person for the trust of a folder
		   that it does not know. The trust store of the user holds the
		   folder of the home directory of the user and no other folder, so
		   the worker of the Antigravity CLI runs there. The extension never
		   answers that dialog, so the test must not ask for it. */
		const agy = await host.call("wezterm_spawn_worker", {
			task: agyTaskFor("MIXED-AGY-OK", join(repo, "README.md")),
			cwd: TRUSTED_HOME,
			label: "mixed-agy",
			backend: "agy",
			placement: "tab",
		});
		const agyId = detailString(agy.details, "workerId") ?? "";
		assert.ok(agyId, `The Antigravity spawn returned no worker id: ${host.text(agy)}`);

		const omp = await host.call("wezterm_spawn_worker", {
			task: gatedTask(taskFor("omp")),
			cwd: repo,
			label: "mixed-omp",
			isolated: true,
			placement: "tab",
		});
		const ompId = detailString(omp.details, "workerId") ?? "";
		const ompTree = detailString(omp.details, "worktreePath") ?? "";
		assert.ok(ompId, `The OMP spawn returned no worker id: ${host.text(omp)}`);
		assert.ok(ompTree, `The OMP worker got no worktree: ${host.text(omp)} ${JSON.stringify(omp.details)}`);
		assert.notEqual(ompTree, repo, "The worker of OMP has no worktree");

		// --- both workers run at the same time, each on its own backend ---
		//
		// The OMP worker waits for the file of the release, so the test
		// controls the moment when it ends. The worker of the Antigravity CLI
		// ends on its own. The test waits for the worker of the Antigravity
		// CLI to run, and the worker of OMP runs from that moment on. The
		// overlap therefore needs no race.
		const agyRunning = await waitFor(
			async () => (await readRow(host, agyId))?.status === "running",
			FINISH_WAIT_MS,
			1000,
		);
		assert.ok(agyRunning, "The worker of the Antigravity CLI never ran");
		const ompRunning = await waitFor(
			async () => (await readRow(host, ompId))?.status === "running",
			FINISH_WAIT_MS,
			1000,
		);
		assert.ok(ompRunning, "The worker of OMP never ran");
		// The release ends the worker of OMP, so the test waits for it.
		writeFileSync(join(ompTree, RELEASE_FILE), "go\n", "utf8");
		let ompRow: Row | null = null;
		let agyRow: Row | null = null;
		const finished = await waitFor(
			async () => {
				ompRow = await readRow(host, ompId);
				agyRow = await readRow(host, agyId);
				return (
					ompRow !== null &&
					agyRow !== null &&
					FINAL_STATUSES.includes(ompRow.status) &&
					FINAL_STATUSES.includes(agyRow.status)
				);
			},
			FINISH_WAIT_MS,
			1000,
		);
		const rows = `omp=${JSON.stringify(ompRow)} agy=${JSON.stringify(agyRow)}`;
		assert.ok(finished, `The workers did not both finish: ${rows}`);
		assert.deepEqual(ompRow, { status: "completed", backend: "OMP" }, rows);
		assert.deepEqual(agyRow, { status: "completed", backend: "Antigravity CLI" }, rows);

		// --- the worker of OMP left its work in its own worktree ---
		assert.ok(existsSync(join(ompTree, "worker-output.txt")), "The OMP worker output is gone");
		assert.ok(changedPaths(ompTree).length > 0, "The OMP worktree has no changes");

		// --- the cleanup of one worker does not settle the other ---
		const ompEvent = `ev-${ompId}-result`;
		const agyEvent = `ev-${agyId}-result`;
		const ompRefused = await host.call("wezterm_worker_cleanup", { workerId: ompId });
		const agyRefused = await host.call("wezterm_worker_cleanup", { workerId: agyId });
		assert.equal(ompRefused.isError, true, "The cleanup passed an unacknowledged OMP result");
		assert.equal(agyRefused.isError, true, "The cleanup passed an unacknowledged Antigravity result");

		const ackOmp = await host.call("wezterm_worker_ack", {
			workerId: ompId,
			eventId: ompEvent,
			disposition: "accepted",
		});
		assert.notEqual(ackOmp.isError, true, `The OMP acknowledgement failed: ${host.text(ackOmp)}`);
		const agyStillRefused = await host.call("wezterm_worker_cleanup", { workerId: agyId });
		assert.equal(
			agyStillRefused.isError,
			true,
			"The acknowledgement of the OMP result settled the Antigravity result",
		);

		const ackAgy = await host.call("wezterm_worker_ack", {
			workerId: agyId,
			eventId: agyEvent,
			disposition: "accepted",
		});
		assert.notEqual(ackAgy.isError, true, `The Antigravity acknowledgement failed: ${host.text(ackAgy)}`);

		// --- a force removes the worktree, and the branch survives ---
		await host.call("wezterm_worker_cleanup", { workerId: ompId, force: true });
		assert.ok(!existsSync(ompTree), "The cleanup with force did not remove a worktree");
		const branches = spawnSync("git", ["branch", "--list", "omp/worker/*"], { cwd: repo, encoding: "utf8" });
		assert.ok(branches.stdout.includes(`omp/worker/${ompId}`), "The branch of the OMP worker is gone");
		assert.ok(
			!branches.stdout.includes(`omp/worker/${agyId}`),
			"The worker of the Antigravity CLI got a branch",
		);
	} finally {
		stopAnswering();
		await host.cleanup();
		await removeDir(repo);
	}
});

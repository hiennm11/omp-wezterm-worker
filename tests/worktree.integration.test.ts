/**
 * The isolated worktree, with a real worker.
 *
 * The worker writes a file in its own checkout. The test then checks that the
 * checkout survives the worker, and that cleanup keeps it while it holds
 * changes.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { worktreeDiagnostics } from "./diagnostic-helpers.ts";
import { createHost, removeDir, sessionContext, waitFor } from "./harness.ts";
import { startStubModel } from "./stub-model.ts";
import { assertStubOnlyTranscript, attachStubAgentDir } from "./stub-worker.ts";

/** The programs the test needs. */
function hasProgram(name: string): boolean {
	const probe = spawnSync(name, ["--version"], { windowsHide: true, encoding: "utf8" });
	return probe.status === 0 || probe.status === 1;
}

const CAN_RUN = hasProgram("omp") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

/** Build a small git repository for the worker to work in. */
function makeRepo(): string {
	const dir = mkdtempSync(join(tmpdir(), "wt-worktree-"));
	writeFileSync(join(dir, "README.md"), "# worktree\n", "utf8");
	spawnSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
	spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
	spawnSync("git", ["add", "-A"], { cwd: dir });
	spawnSync("git", ["commit", "-m", "init"], { cwd: dir });
	return dir;
}

/** The changed paths in a checkout. */
function changedPaths(cwd: string): string[] {
	const out = spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
	return out.stdout
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
}

test("the worktree survives the worker and cleanup keeps the changes", {
	skip: !CAN_RUN ? "omp or herdr is not available, or this is not a Herdr session" : false,
}, async () => {
	const repo = makeRepo();
	const stateDir = mkdtempSync(join(tmpdir(), "wt-worktree-state-"));
	const stub = await startStubModel([
		{ includes: "worker-output.txt", toolResultCount: 2, reply: { type: "text", text: "DONE" } },
		{
			includes: "worker-output.txt",
			toolResultCount: 1,
			reply: {
				type: "tool_call",
				name: "wezterm_worker_report",
				arguments: { state: "completed", result: "DONE" },
			},
		},
		{
			includes: "worker-output.txt",
			toolResultCount: 0,
			reply: {
				type: "tool_call",
				name: "write",
				arguments: { path: "worker-output.txt", content: "DONE\n" },
			},
		},
	]);
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));
	const restoreHerdr = attachStubAgentDir(stub.agentDir);

	try {
		const spawned = await host.call("wezterm_spawn_worker", {
			task:
				"Create a file named worker-output.txt in the current working directory. " +
				"Put the word DONE in it. Use the write tool. " +
				"Then report the task as completed with wezterm_worker_report.",
			cwd: repo,
			isolated: true,
			label: "worktree",
			model: stub.model,
		});
		const details = spawned.details as { workerId?: string; worktreePath?: string };
		const workerId = details?.workerId ?? "";
		const worktreePath = details?.worktreePath ?? "";
		assert.ok(workerId, "The spawn tool returned no worker id");
		assert.ok(worktreePath, "The spawn tool returned no worktree path");

		const finished = await waitFor(
			async () => {
				const status = await host.call("wezterm_worker_status", { workerId });
				return /COMPLETED|FAILED|CANCELLED/.test(host.text(status));
			},
			180_000,
			1000,
		);
		const status = await host.call("wezterm_worker_status", { workerId });
		const statusDetails =
			status.details && typeof status.details === "object" && "workers" in status.details
				? status.details.workers
				: null;
		const worker =
			Array.isArray(statusDetails) && statusDetails[0] && typeof statusDetails[0] === "object"
				? statusDetails[0]
				: null;
		const finalStatus =
			worker && "status" in worker && typeof worker.status === "string" ? worker.status : "unknown";
		const error = worker && "error" in worker && typeof worker.error === "string" ? worker.error : null;
		const gitStatus = existsSync(worktreePath)
			? spawnSync("git", ["status", "--porcelain"], { cwd: worktreePath, encoding: "utf8" }).stdout
			: "(worktree missing)";
		const diagnostics = worktreeDiagnostics(finalStatus, error, gitStatus);
		assert.ok(finished, `The worker did not finish: ${host.text(status)}\n${diagnostics}`);
		assertStubOnlyTranscript(join(stateDir, "sessions", workerId));

		// --- the worktree survives the worker ---
		assert.ok(
			existsSync(worktreePath),
			`The worktree was removed when the worker finished. The extension must keep it.\n${diagnostics}`,
		);
		assert.ok(
			existsSync(join(worktreePath, "worker-output.txt")),
			`The worker output is gone. The worktree was removed too early.\n${diagnostics}`,
		);
		assert.ok(
			changedPaths(worktreePath).length > 0,
			`The worktree has no changes, so the dirty check has nothing to find\n${diagnostics}`,
		);
		// --- cleanup is refused while nobody acknowledged the result ---
		const eventId = `ev-${workerId}-result`;
		const refused = await host.call("wezterm_worker_cleanup", { workerId });
		assert.equal(refused.isError, true, `Cleanup passed before the result was acknowledged\n${diagnostics}`);
		assert.match(
			host.text(refused),
			new RegExp(eventId),
			`Cleanup did not name the result event\n${diagnostics}`,
		);
		assert.ok(
			existsSync(worktreePath),
			`Cleanup removed a worktree before the result was read\n${diagnostics}`,
		);
		const acknowledged = await host.call("wezterm_worker_ack", {
			workerId,
			eventId,
			disposition: "accepted",
		});
		assert.notEqual(
			acknowledged.isError,
			true,
			`The acknowledgement was refused: ${host.text(acknowledged)}`,
		);

		// --- cleanup without force keeps the dirty worktree ---
		const kept = await host.call("wezterm_worker_cleanup", { workerId });
		assert.ok(existsSync(worktreePath), `Cleanup removed a worktree that holds changes\n${diagnostics}`);
		assert.match(host.text(kept), /kept/, `Cleanup did not report that it kept the worktree\n${diagnostics}`);
		assert.match(
			host.text(kept),
			/worker-output\.txt/,
			`Cleanup did not list the changed path\n${diagnostics}`,
		);

		// --- cleanup with force removes it, and the branch survives ---
		const forced = await host.call("wezterm_worker_cleanup", { workerId, force: true });
		assert.ok(!existsSync(worktreePath), "Cleanup with force did not remove the worktree");
		assert.match(host.text(forced), /branch kept/, "Cleanup did not report that it kept the branch");

		const branches = spawnSync("git", ["branch", "--list", "omp/worker/*"], {
			cwd: repo,
			encoding: "utf8",
		});
		assert.ok(
			branches.stdout.includes(`omp/worker/${workerId}`),
			"The branch of the worker is gone. Commits must survive the worktree.",
		);
	} finally {
		restoreHerdr();
		await host.cleanup();
		await stub.close();
		await removeDir(repo);
	}
});

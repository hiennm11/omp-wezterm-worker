/**
 * The worker lifecycle, with a real worker in a real pane.
 *
 * This test spawns a real `omp` process in a real Herdr pane. It needs both
 * programs. On a machine without them the test reports that it cannot run,
 * instead of reporting a pass.
 */

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openDatabase } from "../extensions/lib/db.ts";
import { loadRuns } from "../extensions/lib/runs.ts";
import { readUsageTotals } from "../extensions/lib/usage.ts";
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
	const dir = mkdtempSync(join(tmpdir(), "wt-integration-"));
	writeFileSync(join(dir, "README.md"), "# integration\n", "utf8");
	spawnSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
	spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
	spawnSync("git", ["add", "-A"], { cwd: dir });
	spawnSync("git", ["commit", "-m", "init"], { cwd: dir });
	return dir;
}

/** The pane ids that Herdr reports now. */
function currentPanes(): string[] {
	const out = execFileSync("herdr", ["pane", "list"], { encoding: "utf8", windowsHide: true });
	const reply = JSON.parse(out) as { result?: { panes?: Array<{ pane_id: string }> } };
	return (reply.result?.panes ?? []).map((p) => p.pane_id);
}

test("the worker lifecycle, with a real worker", {
	skip: !CAN_RUN ? "omp or herdr is not available, or this is not a Herdr session" : false,
}, async () => {
	const repo = makeRepo();
	const stateDir = mkdtempSync(join(tmpdir(), "wt-integration-state-"));
	const stub = await startStubModel([
		{ includes: "RESUMED", toolResultCount: 2, reply: { type: "text", text: "RESUMED" } },
		{
			includes: "RESUMED",
			toolResultCount: 1,
			reply: {
				type: "tool_call",
				name: "wezterm_worker_report",
				arguments: { state: "completed", result: "RESUMED" },
			},
		},
		{ includes: "PONG", toolResultCount: 1, reply: { type: "text", text: "PONG" } },
		{
			includes: "PONG",
			toolResultCount: 0,
			reply: {
				type: "tool_call",
				name: "wezterm_worker_report",
				arguments: { state: "completed", result: "PONG" },
			},
		},
	]);
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));
	const restoreHerdr = attachStubAgentDir(stub.agentDir);

	try {
		// --- spawn ---
		const spawned = await host.call("wezterm_spawn_worker", {
			task:
				"Reply with the single word PONG and nothing else. " +
				"Then report the task as completed with the result PONG, using wezterm_worker_report.",
			cwd: repo,
			label: "integration",
			model: stub.model,
		});
		const details = spawned.details as { workerId?: string; paneId?: string | null };
		const workerId = details?.workerId ?? "";
		const paneId = details?.paneId ?? "";
		assert.ok(workerId, "The spawn tool returned no worker id");
		assert.match(paneId, /^w[0-9A-Za-z]+:p[0-9A-Za-z]+$/, "The spawn tool returned no Herdr pane id");

		// --- the worker finishes ---
		const finished = await waitFor(
			async () => {
				const status = await host.call("wezterm_worker_status", { workerId });
				return /COMPLETED|FAILED|CANCELLED/.test(host.text(status));
			},
			180_000,
			1000,
		);
		const status = await host.call("wezterm_worker_status", { workerId });
		assert.ok(finished, `The worker did not finish: ${host.text(status)}`);
		assert.match(host.text(status), /COMPLETED/, `The worker did not complete: ${host.text(status)}`);

		// --- the result is delivered ---
		const delivered = await waitFor(() => host.delivered.some((t) => t.includes(workerId)), 20_000, 250);
		assert.ok(delivered, "The extension did not deliver the result");
		assert.ok(
			host.delivered.some((t) => t.includes(workerId) && t.includes("PONG")),
			"The delivered result did not carry the worker's answer",
		);

		// --- the pane is closed ---
		const paneGone = await waitFor(() => !currentPanes().includes(paneId), 20_000, 500);
		assert.ok(paneGone, "The worker pane is still open after the worker finished");

		// --- the database records the worker ---
		const recorded = loadRuns(openDatabase(join(stateDir, "lifecycle.db")));
		const entry = [...recorded.finished, ...recorded.alive].find((j) => j.id === workerId);
		assert.ok(entry, "The database does not hold the worker");
		assert.equal(entry?.paneId, paneId);
		assert.equal(entry?.status, "completed");

		// --- a new host sees the worker ---
		const second = createHost({ stateDir, cwd: repo });
		await second.fire("session_start", sessionContext(repo));
		const listed = await second.call("wezterm_worker_status", {});
		assert.ok(
			host.text(listed).includes(workerId) || second.text(listed).includes(workerId),
			"A new process does not list the worker from the database",
		);

		// --- the worker can be resumed and answers the new message ---
		const resumed = await second.call("wezterm_worker_resume", {
			workerId,
			message:
				"Now reply with the single word RESUMED and nothing else. " +
				"Then report the task as completed with the result RESUMED, using wezterm_worker_report.",
		});
		const resumeDetails = resumed.details as { workerId?: string };
		const resumedId = resumeDetails?.workerId ?? "";
		assert.ok(resumedId && resumedId !== workerId, "The resume tool returned no new worker id");

		const resumedFinished = await waitFor(
			async () => {
				const status = await second.call("wezterm_worker_status", { workerId: resumedId });
				return /COMPLETED|FAILED|CANCELLED/.test(second.text(status));
			},
			180_000,
			1000,
		);
		const resumeStatus = await second.call("wezterm_worker_status", { workerId: resumedId });
		assert.ok(resumedFinished, `The resumed worker did not finish: ${second.text(resumeStatus)}`);
		assert.match(second.text(resumeStatus), /COMPLETED/);

		const resumeDelivered = await waitFor(
			() => second.delivered.some((t) => t.includes(resumedId)),
			20_000,
			250,
		);
		assert.ok(resumeDelivered, "The extension did not deliver the resumed result");
		assert.ok(
			second.delivered.some((t) => t.includes("RESUMED")),
			"The resumed worker did not answer the new message",
		);

		// --- the resumed worker reports only its own turns ---
		const resumeStatusResult = await second.call("wezterm_worker_status", { workerId: resumedId });
		const usageDetails = resumeStatusResult.details as {
			workers?: Array<{ usage?: { totals?: { calls?: number } } }>;
		};
		const reportedCalls = usageDetails.workers?.[0]?.usage?.totals?.calls ?? 0;
		// The resumed worker writes into the folder of the worker it resumes.
		const allCalls = readUsageTotals(join(stateDir, "sessions", workerId)).calls;
		assert.ok(reportedCalls > 0, "The resumed worker reported no usage");
		assert.ok(
			reportedCalls < allCalls,
			`The baseline was not subtracted: ${reportedCalls} of ${allCalls} calls`,
		);
		assertStubOnlyTranscript(join(stateDir, "sessions", workerId));

		await second.cleanup();
	} finally {
		restoreHerdr();
		await host.cleanup();
		await stub.close();
		await removeDir(repo);
	}
});

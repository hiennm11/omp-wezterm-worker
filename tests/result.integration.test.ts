/**
 * The `wezterm_worker_result` tool.
 *
 * The tool reads a finished worker. The tests here use a worker that a real
 * run has already finished, so the result is a fact and not a fixture.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createHost, detailString, removeDir, sessionContext, waitFor } from "./harness.ts";
import { startStubModel } from "./stub-model.ts";
import { assertStubOnlyTranscript, attachStubAgentDir, pongReportRules } from "./stub-worker.ts";

function hasProgram(name: string): boolean {
	const probe = spawnSync(name, ["--version"], { windowsHide: true, encoding: "utf8" });
	return probe.status === 0 || probe.status === 1;
}

const CAN_RUN = hasProgram("omp") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

test("the result tool returns the worker's answer", {
	skip: !CAN_RUN ? "omp or herdr is not available, or this is not a Herdr session" : false,
}, async () => {
	const repo = mkdtempSync(join(tmpdir(), "wt-result-"));
	const stateDir = mkdtempSync(join(tmpdir(), "wt-result-state-"));
	const stub = await startStubModel(pongReportRules());
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));
	const restoreHerdr = attachStubAgentDir(stub.agentDir);

	try {
		const spawned = await host.call("wezterm_spawn_worker", {
			task:
				"Reply with the single word PONG and nothing else. " +
				"Then report the task as completed with the result PONG, using wezterm_worker_report.",
			cwd: repo,
			label: "result",
			model: stub.model,
		});
		const workerId = detailString(spawned.details, "workerId") ?? "";

		const finished = await waitFor(
			async () => {
				const status = await host.call("wezterm_worker_status", { workerId });
				return /COMPLETED|FAILED|CANCELLED/.test(host.text(status));
			},
			180_000,
			1000,
		);
		assert.ok(finished, "The worker did not finish");

		// The usage comes from the transcript of the worker.
		const status = await host.call("wezterm_worker_status", { workerId });
		const details = status.details as {
			workers?: Array<{ usage?: { state?: string; totals?: { turns?: { total?: number } } } }>;
			requestUsage?: { state?: string };
		};
		const usage = details.workers?.[0]?.usage;
		assert.equal(usage?.state, "measured", `The usage is not measured: ${host.text(status)}`);
		assert.ok((usage?.totals?.turns?.total ?? 0) > 0, `The worker used no tokens: ${host.text(status)}`);
		assert.equal(details.requestUsage?.state, "measured");

		const delivered = await waitFor(() => host.delivered.some((t) => t.includes(workerId)), 20_000, 250);
		assert.ok(delivered, "The extension did not deliver the result");
		const delivery = host.delivered.find((t) => t.includes(workerId)) ?? "";
		assert.match(delivery, /tokens: \d+ tokens, measured/);

		const result = await host.call("wezterm_worker_result", { workerId });
		assert.equal(result.isError, undefined);
		assert.match(host.text(result), /PONG/, "The result tool did not return the worker's answer");
		assert.equal(detailString(result.details, "workerId"), workerId);
		assert.equal(detailString(result.details, "status"), "completed");
		assertStubOnlyTranscript(join(stateDir, "sessions", workerId));
	} finally {
		restoreHerdr();
		await host.cleanup();
		await stub.close();
		await removeDir(repo);
	}
});

test("the result tool reports an unknown worker", async () => {
	const repo = mkdtempSync(join(tmpdir(), "wt-result-"));
	const stateDir = mkdtempSync(join(tmpdir(), "wt-result-state-"));
	const host = createHost({ stateDir, cwd: repo });
	await host.fire("session_start", sessionContext(repo));

	try {
		const result = await host.call("wezterm_worker_result", { workerId: "no-such-worker" });
		assert.equal(result.isError, true);
		assert.match(host.text(result), /Unknown worker id/);
	} finally {
		await host.cleanup();
		await removeDir(repo);
	}
});

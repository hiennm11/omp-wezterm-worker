/**
 * Issue 339: expected stops (cancel, deadline, pending stop on restart) and
 * runs that never started must not raise an `execution_loss` event. Open rows
 * still become `unknown`, and failed deliveries plus cancel replies name the
 * count of lost calls.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createDeliver } from "../extensions/lib/deliver.ts";
import { eventsOfRun } from "../extensions/lib/events.ts";
import { executionsOfRun, openExecution } from "../extensions/lib/executions.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import {
	finalizeJob,
	settleDetachedAgyJob,
	settleDetachedJob,
	stopJob,
} from "../extensions/lib/lifecycle.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import type { RunFn } from "../extensions/lib/process.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerCancelTool } from "../extensions/worker-tools/cancel.ts";

interface ToolHandle {
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		update?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

const SESSION_ID = "session-main-339";
const GONE = JSON.stringify({ result: { panes: [] } });

function makeRuntime(stateDir: string): {
	rt: WorkerRuntime;
	cancelTool: ToolHandle;
	sent: string[];
	deliver: (job: Job) => void;
} {
	const exec: RunFn = async (_bin, args) => {
		if (args[0] === "pane" && args[1] === "list") return { code: 0, stdout: GONE, stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};
	const rt = createRuntime(exec);
	rt.config.stateDir = stateDir;
	rt.stopConfirm = { attempts: 2, intervalMs: 1 };
	rt.sessionId = SESSION_ID;
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	let cancelTool: ToolHandle | null = null;
	const pi = {
		zod: {
			object: (shape: unknown) => shape,
			string: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
		},
		registerTool: (def: { name: string; execute: ToolHandle["execute"] }) => {
			if (def.name === "wezterm_worker_cancel") cancelTool = { execute: def.execute };
		},
	};
	const deliver = createDeliver(rt);
	registerCancelTool({ pi: pi as never, rt, deliver });
	assert.ok(cancelTool);
	return { rt, cancelTool, sent, deliver };
}

function makeJob(stateDir: string, id: string, overrides: Partial<Job> = {}): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return {
		id,
		label: id,
		task: "work",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "tab",
		sessionDir,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(1000),
		status: "running",
		startedAt: 1000,
		paneId: "w1:p7",
		runtime: "herdr",
		...overrides,
	};
}

function seedOpenCalls(rt: WorkerRuntime, runId: string, count: number): void {
	const db = rt.openDb();
	for (let i = 1; i <= count; i += 1) {
		openExecution(
			db,
			`ex-${runId}-call-${i}`,
			runId,
			"tool",
			"bash",
			`call-${i}`,
			null,
			"turn 1",
			"transcript",
			1100 + i,
		);
	}
}

test("a cancel with open rows gives no execution_loss event and names lost calls in text and details", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-339-cancel-"));
	const { rt, cancelTool } = makeRuntime(stateDir);
	try {
		const job = makeJob(stateDir, "wz-cancel-1");
		rt.jobs.set(job.id, job);
		const db = rt.openDb();
		acquireOwnership(db, taskKey(job.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);
		seedOpenCalls(rt, job.id, 2);

		const res = await cancelTool.execute("call-1", { workerId: job.id });
		assert.equal(res.details.stopped, true);
		assert.equal(res.details.lostCalls, 2, "cancel details must include lostCalls");
		assert.match(res.content[0]?.text ?? "", /2 lost call\(s\)/, "cancel text must name lost calls");

		const rows = executionsOfRun(db, job.id);
		assert.equal(rows.length, 2);
		assert.ok(
			rows.every((r) => r.state === "unknown"),
			"open rows must become unknown",
		);
		const lossEvents = eventsOfRun(db, job.id).filter((e) => e.condition === "execution_loss");
		assert.equal(lossEvents.length, 0, "cancel must not raise execution_loss");
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a deadline stop gives no execution_loss event and the delivery names the lost calls", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-339-deadline-"));
	const { rt, sent, deliver } = makeRuntime(stateDir);
	try {
		const job = makeJob(stateDir, "wz-deadline-1");
		rt.jobs.set(job.id, job);
		const db = rt.openDb();
		acquireOwnership(db, taskKey(job.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);
		seedOpenCalls(rt, job.id, 3);

		const outcome = await stopJob(rt, job, "failed", "Worker timed out after 1m");
		assert.equal(outcome.stopped, true);
		const rows = executionsOfRun(db, job.id);
		assert.ok(rows.every((r) => r.state === "unknown"));
		const lossEvents = eventsOfRun(db, job.id).filter((e) => e.condition === "execution_loss");
		assert.equal(lossEvents.length, 0, "deadline stop must not raise execution_loss");

		deliver(job);
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /3 lost call\(s\)/, "failed delivery must name lost calls");
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a pending stop finished after restart gives no execution_loss event and names lost calls in delivery", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-339-restart-stop-"));
	const { rt, sent, deliver } = makeRuntime(stateDir);
	try {
		const db = rt.openDb();
		const ompJob = makeJob(stateDir, "wz-restart-omp", {
			pendingStop: { status: "failed", error: "Worker timed out after 1m", failure: "pane busy" },
		});
		const agyJob = makeJob(stateDir, "wz-restart-agy", {
			backend: "agy",
			pendingStop: { status: "failed", error: "Worker timed out after 1m", failure: "pane busy" },
		});
		for (const job of [ompJob, agyJob]) {
			rt.jobs.set(job.id, job);
			acquireOwnership(db, taskKey(job.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);
			seedOpenCalls(rt, job.id, 2);
		}

		await settleDetachedJob(rt, ompJob);
		await settleDetachedAgyJob(rt, agyJob);

		for (const job of [ompJob, agyJob]) {
			const rows = executionsOfRun(db, job.id);
			assert.ok(rows.every((r) => r.state === "unknown"));
			const lossEvents = eventsOfRun(db, job.id).filter((e) => e.condition === "execution_loss");
			assert.equal(lossEvents.length, 0, `${job.id} must not raise execution_loss`);
			deliver(job);
		}
		assert.equal(sent.length, 2);
		assert.match(sent[0] ?? "", /2 lost call\(s\)/);
		assert.match(sent[1] ?? "", /2 lost call\(s\)/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a run that never started gives no execution_loss event", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-339-never-started-"));
	const { rt } = makeRuntime(stateDir);
	try {
		const job = makeJob(stateDir, "wz-unstarted-1", { startedAt: null });
		rt.jobs.set(job.id, job);
		seedOpenCalls(rt, job.id, 1);

		await finalizeJob(rt, job, "failed", "failed to start", null);
		const db = rt.openDb();
		const rows = executionsOfRun(db, job.id);
		assert.equal(rows[0].state, "unknown");
		const lossEvents = eventsOfRun(db, job.id).filter((e) => e.condition === "execution_loss");
		assert.equal(lossEvents.length, 0, "a run with startedAt null must not raise execution_loss");
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a lost pane with open rows still raises execution_loss and names lost calls in delivery", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-339-lost-pane-"));
	const { rt, sent, deliver } = makeRuntime(stateDir);
	try {
		const job = makeJob(stateDir, "wz-lost-1");
		rt.jobs.set(job.id, job);
		const db = rt.openDb();
		acquireOwnership(db, taskKey(job.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);
		seedOpenCalls(rt, job.id, 2);

		await settleDetachedJob(rt, job);
		const rows = executionsOfRun(db, job.id);
		assert.ok(rows.every((r) => r.state === "unknown"));
		const lossEvents = eventsOfRun(db, job.id).filter((e) => e.condition === "execution_loss");
		assert.equal(lossEvents.length, 1, "an unexpected lost pane must still raise execution_loss");

		deliver(job);
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /2 lost call\(s\)/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

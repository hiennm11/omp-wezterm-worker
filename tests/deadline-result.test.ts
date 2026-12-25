import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE, type AgyCycle } from "../extensions/lib/agy-cycle.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import { agyUsageReport } from "../extensions/lib/agy-usage.ts";
import { applyObservation, createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { formatDelivery } from "../extensions/lib/deliver.ts";
import { MAX_RESULT_CHARS } from "../extensions/lib/handoff-note.ts";
import { cancelJob, settleDetachedAgyJob, settleDetachedJob, stopJob } from "../extensions/lib/lifecycle.ts";
import { monitorJob, monitorNativeJob } from "../extensions/lib/monitor.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { registerResultTool } from "../extensions/worker-tools/result.ts";
import { writeTranscript } from "./execution-helpers.ts";
import {
	fakeClock,
	fakeRuntime,
	flush,
	freshStateDir,
	removeStateDir,
	runningJob,
	START,
} from "./report-reminder-helpers.ts";

function userEntry(id: string, at: number) {
	return {
		type: "message",
		id,
		timestamp: new Date(at).toISOString(),
		message: { role: "user", content: [{ type: "text", text: "do it" }] },
	};
}

function callEntry(id: string, name: string) {
	return {
		type: "message",
		id: `m-${id}`,
		message: { role: "assistant", content: [{ type: "toolCall", id, name }] },
	};
}

function writeCycle(sessionDir: string, cycle: AgyCycle): void {
	writeFileSync(join(sessionDir, AGY_CYCLE_FILE), JSON.stringify(cycle), "utf8");
}

function herdrWithPanes(alive: () => boolean) {
	return async (args: string[]) => {
		if (args[0] === "pane" && args[1] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { panes: alive() ? [{ pane_id: "w1:p7", cwd: "/repo" }] : [] } }),
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};
}

function observe(
	state: ReturnType<typeof createClaudeRunState>,
	source: Parameters<typeof applyObservation>[1]["source"],
	payload: Record<string, unknown>,
) {
	applyObservation(state, { backend: "claude", runId: state.runId, sessionId: "s1", source, payload });
}

function addReport(
	sessionDir: string,
	runId: string,
	cycleId: string | null,
	state: "completed" | "working",
	result: string | null,
) {
	appendReport(sessionDir, {
		runId,
		cycleId,
		state,
		result,
		dependency: null,
		resumeCondition: null,
		needs: null,
		detail: null,
	});
}

test("OMP deadline keeps failed status, deadline error, and reported completed result", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	rt.stopConfirm = { attempts: 1, intervalMs: 0 };
	rt.herdr = herdrWithPanes(() => false);
	try {
		const job = { ...runningJob(sessionDir), timeoutMs: 60_000 };
		job.sessionFile = writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			callEntry("call-1", "bash"),
		]);
		addReport(sessionDir, job.id, null, "completed", "OMP-FINAL-RESULT");
		rt.jobs.set(job.id, job);
		monitorJob(rt, job, () => {});

		clock.advance(60_001);
		tick();
		await flush();
		assert.equal(job.status, "failed");
		assert.match(job.error ?? "", /timed out after 60s/);
		assert.equal(job.result, "OMP-FINAL-RESULT");
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("Claude Code deadline keeps reported result across second attempt and detached restart", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	rt.stopConfirm = { attempts: 1, intervalMs: 0 };
	try {
		let paneAlive = true;
		rt.herdr = herdrWithPanes(() => paneAlive);
		const job = { ...runningJob(sessionDir), backend: "claude" as const, timeoutMs: 60_000 };
		const state = createClaudeRunState(job.id);
		observe(state, "turn.start", { turnId: "turn-1" });
		observe(state, "report", { cycleId: "turn-1", state: "completed", result: "CLAUDE-RESULT" });
		rt.jobs.set(job.id, job);
		rt.claudeStates.set(job.id, state);
		monitorNativeJob(rt, job, () => {});

		// First attempt fails to close the pane; report is persisted before pane close.
		clock.advance(60_001);
		tick();
		await flush();
		assert.equal(job.status, "running");
		assert.ok(job.pendingStop !== null);

		// Second attempt in the same process succeeds when the pane closes.
		paneAlive = false;
		tick();
		await flush();
		assert.equal(job.status, "failed");
		assert.match(job.error ?? "", /timed out after 60s/);
		assert.equal(job.result, "CLAUDE-RESULT");

		// Detached restart: in-memory state is gone, pane is gone, settleDetachedJob uses persisted report.
		const job2 = {
			...runningJob(sessionDir),
			id: "wz-detached",
			backend: "claude" as const,
			pendingStop: { status: "failed" as const, error: "Worker timed out after 60s", failure: "busy" },
		};
		const state2 = createClaudeRunState(job2.id);
		observe(state2, "turn.start", { turnId: "turn-2" });
		observe(state2, "report", { cycleId: "turn-2", state: "completed", result: "CLAUDE-DETACHED" });
		rt.jobs.set(job2.id, job2);
		rt.claudeStates.set(job2.id, state2);
		paneAlive = true;
		await stopJob(rt, job2, "failed", "Worker timed out after 60s");
		assert.equal(job2.status, "running");
		rt.claudeStates.delete(job2.id);
		paneAlive = false;
		await settleDetachedJob(rt, job2);
		assert.equal(job2.status, "failed");
		assert.match(job2.error ?? "", /timed out after 60s/);
		assert.equal(job2.result, "CLAUDE-DETACHED");
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("Antigravity CLI deadline keeps reported result on live stop and detached restart", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt, tick } = fakeRuntime(stateDir);
	rt.stopConfirm = { attempts: 1, intervalMs: 0 };
	rt.herdr = herdrWithPanes(() => false);
	try {
		const job = {
			...runningJob(sessionDir),
			backend: "agy" as const,
			bypassPermissions: true,
			timeoutMs: 60_000,
		};
		const state = createAgyRunState(job.id);
		state.sessionStarted = true;
		writeCycle(sessionDir, {
			cycleId: "agy-c1",
			startedAt: START,
			closedAt: START,
			input: "task",
			note: false,
		});
		addReport(sessionDir, job.id, "agy-c1", "completed", "AGY-RESULT");
		rt.jobs.set(job.id, job);
		rt.agyStates.set(job.id, state);
		monitorAgyJob(rt, job, () => {});

		clock.advance(60_001);
		tick();
		await flush();
		assert.equal(job.status, "failed");
		assert.match(job.error ?? "", /timed out after 60s/);
		assert.equal(job.result, "AGY-RESULT");

		// Detached agy job with pending deadline stop also preserves the reported result.
		const job2 = {
			...runningJob(sessionDir),
			id: "wz-2",
			backend: "agy" as const,
			pendingStop: { status: "failed" as const, error: "Worker timed out after 60s", failure: "busy" },
		};
		addReport(sessionDir, job2.id, "agy-c1", "completed", "AGY-DETACHED");
		rt.jobs.set(job2.id, job2);
		await settleDetachedAgyJob(rt, job2);
		assert.equal(job2.status, "failed");
		assert.equal(job2.result, "AGY-DETACHED");
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("deadline without a report or with an older cycle report gives no result, and cancel keeps null", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const clock = fakeClock();
	const { rt } = fakeRuntime(stateDir);
	rt.stopConfirm = { attempts: 1, intervalMs: 0 };
	rt.herdr = herdrWithPanes(() => false);
	try {
		// OMP older cycle report
		const ompJob = runningJob(sessionDir);
		addReport(sessionDir, ompJob.id, null, "completed", "STALE-OMP");
		clock.advance(5_000);
		ompJob.sessionFile = writeTranscript(sessionDir, "a.jsonl", [
			userEntry("e0", START),
			userEntry("e1", START + 5_000),
		]);
		rt.jobs.set(ompJob.id, ompJob);
		await stopJob(rt, ompJob, "failed", "Worker timed out after 60s");
		assert.equal(ompJob.status, "failed");
		assert.equal(ompJob.result, null);

		// Claude older cycle report
		const claudeJob = { ...runningJob(sessionDir), id: "wz-c", backend: "claude" as const };
		const cState = createClaudeRunState(claudeJob.id);
		observe(cState, "turn.start", { turnId: "t1" });
		observe(cState, "report", { cycleId: "t1", state: "completed", result: "STALE-CLAUDE" });
		observe(cState, "turn.start", { turnId: "t2" });
		rt.jobs.set(claudeJob.id, claudeJob);
		rt.claudeStates.set(claudeJob.id, cState);
		await stopJob(rt, claudeJob, "failed", "Worker timed out after 60s");
		assert.equal(claudeJob.result, null);

		// Agy older cycle report
		const agyJob = { ...runningJob(sessionDir), id: "wz-a", backend: "agy" as const };
		writeCycle(sessionDir, {
			cycleId: "agy-c2",
			startedAt: START,
			closedAt: null,
			input: "task",
			note: false,
		});
		addReport(sessionDir, agyJob.id, "agy-c1", "completed", "STALE-AGY");
		rt.jobs.set(agyJob.id, agyJob);
		await stopJob(rt, agyJob, "failed", "Worker timed out after 60s");
		assert.equal(agyJob.result, null);

		// Cancel by owner keeps result null even when a completed report exists.
		const cancelTarget = { ...runningJob(sessionDir), id: "wz-cancel", backend: "agy" as const };
		addReport(sessionDir, cancelTarget.id, "agy-c2", "completed", "IGNORED-ON-CANCEL");
		rt.jobs.set(cancelTarget.id, cancelTarget);
		await cancelJob(rt, cancelTarget);
		assert.equal(cancelTarget.status, "cancelled");
		assert.equal(cancelTarget.result, null);
	} finally {
		clock.restore();
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

test("delivery and wezterm_worker_result show both error and reported result for failed runs", async () => {
	const stateDir = freshStateDir();
	const sessionDir = join(stateDir, "sessions", "wz-1");
	mkdirSync(sessionDir, { recursive: true });
	const { rt } = fakeRuntime(stateDir);
	try {
		const longResult = `${"A".repeat(5000)}${"B".repeat(5000)}${"C".repeat(3000)}`;
		assert.ok(longResult.length > MAX_RESULT_CHARS);
		const job = {
			...runningJob(sessionDir),
			status: "failed" as const,
			error: "Worker timed out after 60s",
			result: longResult,
		};
		rt.jobs.set(job.id, job);

		const delivered = formatDelivery(job, {
			worker: agyUsageReport(),
			request: agyUsageReport(),
		});
		const errIdx = delivered.indexOf("Worker timed out after 60s");
		const reportedIdx = delivered.indexOf("reported");
		const headIdx = delivered.indexOf("A".repeat(100));
		assert.ok(errIdx >= 0, "delivery includes the error");
		assert.ok(reportedIdx > errIdx, "reported line comes after the error");
		assert.ok(headIdx > reportedIdx, "result comes after the reported line");
		assert.match(delivered, /Result cut:/, "long result is cut with cutDeliveryResult");

		let registered:
			| { execute: (id: string, params: { workerId: string }) => Promise<{ content: { text: string }[] }> }
			| undefined;
		const chain = { describe: () => chain };
		registerResultTool({
			pi: {
				zod: { string: () => chain, object: () => chain },
				registerTool: (tool: typeof registered) => {
					registered = tool;
				},
			} as never,
			rt,
			deliver: () => {},
		});
		assert.ok(registered);
		const reply = await registered.execute("t1", { workerId: job.id });
		const text = reply.content[0]?.text ?? "";
		assert.ok(text.includes("Worker timed out after 60s"), "result tool shows error");
		assert.ok(text.includes(longResult), "result tool shows full result");
	} finally {
		rt.closeDb();
		removeStateDir(stateDir);
	}
});

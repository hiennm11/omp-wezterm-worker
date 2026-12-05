/**
 * Completion of an Antigravity CLI run with an orphan foreground row (ADR 0043).
 *
 * A refused shell command can leave a foreground `agy.pretooluse` row without a
 * `PostToolUse` hook while the worker keeps working. A later settled foreground
 * call of the same run supersedes that orphan row so a completed report of the
 * current cycle finishes the run.
 *
 * A background row (`agy.stop`) and a foreground row with no later settled call
 * still block completion.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { AGY_CYCLE_FILE } from "../extensions/lib/agy-cycle.ts";
import { recordAgyCall } from "../extensions/lib/agy-ledger.ts";
import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { applyAgyObservation, createAgyRunState } from "../extensions/lib/agy-run-state.ts";
import type { BridgeObservation } from "../extensions/lib/claude-bridge.ts";
import { markOpenUnknown, openExecution, settleByCallId } from "../extensions/lib/executions.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { settleDetachedAgyJob } from "../extensions/lib/lifecycle.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { seedOwner } from "./worker-channel-helpers.ts";

/** The current cycle written to the session directory. */
const CYCLE_ID = "cycle-1";

/** The completion text stored in the real report file. */
const RESULT = "Committed the fix on the worker branch.";

/** Build a temporary runtime backed by a real SQLite database and session directory. */
function makeFixture(runId: string): {
	rt: WorkerRuntime;
	job: Job;
	stateDir: string;
	sessionDir: string;
	cleanup: () => void;
} {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-agy-orphan-"));
	const sessionDir = join(stateDir, "sessions", runId);
	mkdirSync(sessionDir, { recursive: true });
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = stateDir;
	rt.sessionId = "session-main";
	const job: Job = {
		id: runId,
		label: "agy-orphan",
		task: "Fix the bug.",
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
		paneId: "w1:p9",
		runtime: "herdr",
		backend: "agy",
	};
	rt.jobs.set(job.id, job);
	seedOwner(rt, job.id, rt.sessionId);
	return {
		rt,
		job,
		stateDir,
		sessionDir,
		cleanup: () => {
			rt.stopMonitor(job.id);
			rt.closeDb();
			rmSync(stateDir, { recursive: true, force: true });
		},
	};
}

/** Write the current cycle file and append a completed report for that cycle. */
function writeCompletedReport(sessionDir: string, runId: string, result: string = RESULT): void {
	writeFileSync(
		join(sessionDir, AGY_CYCLE_FILE),
		JSON.stringify({
			cycleId: CYCLE_ID,
			startedAt: 1000,
			closedAt: 4000,
			input: "Fix the bug.",
			note: false,
		}),
		"utf8",
	);
	appendReport(sessionDir, {
		runId,
		cycleId: CYCLE_ID,
		state: "completed",
		result,
		dependency: null,
		resumeCondition: null,
		needs: null,
		detail: null,
	});
}

/** Build an observation payload for a real Antigravity CLI hook event. */
function agyObservation(runId: string, event: string, payload: Record<string, unknown>): BridgeObservation {
	return {
		backend: "agy",
		runId,
		sessionId: null,
		source: `agy.${event.toLowerCase()}`,
		payload: { ...payload, event },
	};
}

/** Insert a foreground tool row with `agy.pretooluse` start evidence. */
function openAgyForeground(
	rt: WorkerRuntime,
	runId: string,
	callId: string,
	toolName: string,
	now: number,
): void {
	openExecution(
		rt.openDb(),
		`ex-${runId}-${callId}`,
		runId,
		"tool",
		toolName,
		callId,
		null,
		"agy.pretooluse",
		"bridge",
		now,
	);
}

test("an unknown agy.pretooluse row superseded by a later settled row lets a detached run complete", async () => {
	const fixture = makeFixture("wz-orphan-complete");
	try {
		const db = fixture.rt.openDb();
		openAgyForeground(fixture.rt, fixture.job.id, "call-1", "run_command", 1000);
		markOpenUnknown(db, fixture.job.id, 1500);

		openAgyForeground(fixture.rt, fixture.job.id, "call-2", "read_file", 2000);
		settleByCallId(db, fixture.job.id, "call-2", "tool result", 2500);

		writeCompletedReport(fixture.sessionDir, fixture.job.id);

		await settleDetachedAgyJob(fixture.rt, fixture.job);

		assert.equal(fixture.job.status, "completed", fixture.job.error ?? "expected completed status");
		assert.equal(fixture.job.error, null);
		assert.equal(fixture.job.result, RESULT);
	} finally {
		fixture.cleanup();
	}
});

test("an unsettled agy.stop background row still blocks completion even with a later settled call", async () => {
	const fixture = makeFixture("wz-bg-blocks");
	try {
		const db = fixture.rt.openDb();
		openExecution(
			db,
			`ex-${fixture.job.id}-agy-background`,
			fixture.job.id,
			"background",
			null,
			null,
			"agy-background",
			"agy.stop",
			"bridge",
			1000,
		);
		markOpenUnknown(db, fixture.job.id, 1500);

		openAgyForeground(fixture.rt, fixture.job.id, "call-2", "read_file", 2000);
		settleByCallId(db, fixture.job.id, "call-2", "tool result", 2500);

		writeCompletedReport(fixture.sessionDir, fixture.job.id);

		await settleDetachedAgyJob(fixture.rt, fixture.job);

		assert.equal(fixture.job.status, "failed", "an unsettled agy.stop background row must block completion");
		assert.match(fixture.job.error ?? "", /1 execution\(s\) have no settlement evidence/);
	} finally {
		fixture.cleanup();
	}
});

test("a foreground row that is the last row with no later settled call still blocks completion", async () => {
	const fixture = makeFixture("wz-last-fg-blocks");
	try {
		const db = fixture.rt.openDb();
		openAgyForeground(fixture.rt, fixture.job.id, "call-1", "read_file", 1000);
		settleByCallId(db, fixture.job.id, "call-1", "tool result", 1500);

		openAgyForeground(fixture.rt, fixture.job.id, "call-2", "run_command", 2000);
		markOpenUnknown(db, fixture.job.id, 2500);

		writeCompletedReport(fixture.sessionDir, fixture.job.id);

		await settleDetachedAgyJob(fixture.rt, fixture.job);

		assert.equal(fixture.job.status, "failed", "a trailing foreground row must block completion");
		assert.match(fixture.job.error ?? "", /1 execution\(s\) have no settlement evidence/);
	} finally {
		fixture.cleanup();
	}
});

test("the live monitor and agyRunBlocker complete a run when an open foreground call is superseded", async () => {
	const fixture = makeFixture("wz-live-orphan");
	try {
		const db = fixture.rt.openDb();
		let tick: () => void = () => {};
		fixture.rt.timers = {
			setInterval: (fn) => {
				tick = fn;
				return setTimeout(() => {}, 0);
			},
		};
		/* Keep the pane alive so the live monitor decides completion itself. */
		fixture.rt.herdr = async (args) => {
			if (args[0] === "pane" && args[1] === "list") {
				return {
					code: 0,
					stdout: JSON.stringify({ result: { panes: [{ pane_id: fixture.job.paneId }] } }),
					stderr: "",
				};
			}
			return { code: 0, stdout: "", stderr: "" };
		};

		const state = createAgyRunState(fixture.job.id);
		const pre1 = agyObservation(fixture.job.id, "PreToolUse", {
			toolCall: { id: "call-1", name: "run_command" },
		});
		const pre2 = agyObservation(fixture.job.id, "PreToolUse", {
			toolCall: { id: "call-2", name: "read_file" },
		});
		const post2 = agyObservation(fixture.job.id, "PostToolUse", {
			toolCall: { id: "call-2", name: "read_file" },
			error: "",
		});

		applyAgyObservation(state, pre1);
		recordAgyCall(db, fixture.job.id, pre1, 1000);
		applyAgyObservation(state, pre2);
		recordAgyCall(db, fixture.job.id, pre2, 2000);
		applyAgyObservation(state, post2);
		recordAgyCall(db, fixture.job.id, post2, 2500);
		fixture.rt.agyStates.set(fixture.job.id, state);

		writeCompletedReport(fixture.sessionDir, fixture.job.id);

		let notified = false;
		monitorAgyJob(fixture.rt, fixture.job, () => {
			notified = true;
		});
		tick();
		for (let i = 0; i < 20 && !notified; i += 1) {
			await new Promise((resolve) => setTimeout(resolve, 10));
		}

		assert.equal(notified, true, "live monitor did not notify completion");
		assert.equal(fixture.job.status, "completed", fixture.job.error ?? "live monitor did not complete");
		assert.equal(fixture.job.result, RESULT);
	} finally {
		fixture.cleanup();
	}
});

test("settleDetachedAgyJob completes when in-memory agyState also holds the superseded foreground call", async () => {
	const fixture = makeFixture("wz-detached-state");
	try {
		const db = fixture.rt.openDb();
		const state = createAgyRunState(fixture.job.id);
		const pre1 = agyObservation(fixture.job.id, "PreToolUse", {
			toolCall: { id: "call-1", name: "run_command" },
		});
		const pre2 = agyObservation(fixture.job.id, "PreToolUse", {
			toolCall: { id: "call-2", name: "read_file" },
		});
		const post2 = agyObservation(fixture.job.id, "PostToolUse", {
			toolCall: { id: "call-2", name: "read_file" },
			error: "",
		});

		applyAgyObservation(state, pre1);
		recordAgyCall(db, fixture.job.id, pre1, 1000);
		applyAgyObservation(state, pre2);
		recordAgyCall(db, fixture.job.id, pre2, 2000);
		applyAgyObservation(state, post2);
		recordAgyCall(db, fixture.job.id, post2, 2500);
		fixture.rt.agyStates.set(fixture.job.id, state);

		writeCompletedReport(fixture.sessionDir, fixture.job.id);

		await settleDetachedAgyJob(fixture.rt, fixture.job);

		assert.equal(fixture.job.status, "completed", fixture.job.error ?? "detached settlement failed");
		assert.equal(fixture.job.result, RESULT);
	} finally {
		fixture.cleanup();
	}
});

/**
 * Native re-attachment, event wake markSent, and shutdown timer stop under database locks.
 * Covers cases 11, 18 and 19 of issue #329.
 */

import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { databaseFile, openDatabase } from "../extensions/lib/db.ts";
import { deliveriesOfEvent } from "../extensions/lib/delivery.ts";
import { replayEvents, wakeEvent } from "../extensions/lib/event-wake.ts";
import { createEvent, eventKey } from "../extensions/lib/events.ts";
import { openExecution, outstandingExecutions } from "../extensions/lib/executions.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { observationFile } from "../extensions/lib/observation-store.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { flushWriteSteps } from "../extensions/lib/write-retry.ts";
import {
	createLockTestRuntime,
	flushAsync,
	holdDbLock,
	manualSessionContext,
	resetSharedRuntime,
	writeMinimalTranscript,
} from "./db-lock-helpers.ts";
import { createHost, RUNTIME } from "./harness.ts";

const SESSION = "session-reattach-test";
const PROCESS_START = "2026-11-05T01:00:00.000Z";

function makeNativeJob(stateDir: string, id: string, backend: "claude" | "agy", paneId: string): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	const now = Date.now();
	return {
		id,
		label: id,
		task: "Do work.",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(now),
		backend,
		status: "running",
		startedAt: now - 5_000,
		paneId,
		runtime: "herdr",
	};
}

function configureNativeMocks(panes: string[]) {
	RUNTIME.processStartedAt = PROCESS_START;
	RUNTIME.sessionLeaseHeld = async () => false;
	RUNTIME.exec = async (_bin, args) => {
		if (args.join(" ").includes("Get-CimInstance")) return { code: 0, stdout: "[]", stderr: "" };
		return { code: 0, stdout: PROCESS_START, stderr: "" };
	};
	RUNTIME.herdr = async (args) => {
		if (args[0] === "pane" && args[1] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { panes: panes.map((pane_id) => ({ pane_id })) } }),
				stderr: "",
			};
		}
		return { code: 0, stdout: "", stderr: "" };
	};
}

test("case 11: lock during re-attachment of Claude Code and Antigravity workers does not stop them; retry attaches and settles rows", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-reattach-case11-"));
	const locker = { release: () => {} };
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");

		const claudeJob = makeNativeJob(stateDir, "wz-c11-claude", "claude", "w1:p7");
		const agyJob = makeNativeJob(stateDir, "wz-c11-agy", "agy", "w1:p8");
		acquireOwnership(db, taskKey(claudeJob.id), SESSION, process.pid, PROCESS_START, now - 5_000);
		acquireOwnership(db, taskKey(agyJob.id), SESSION, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION, [claudeJob, agyJob]);

		// Seed open execution rows and saved observations that settle them.
		openExecution(
			db,
			`ex-${claudeJob.id}-call-1`,
			claudeJob.id,
			"background",
			"Bash",
			"call-1",
			null,
			"tool.call.opened",
			"bridge",
			now - 4_000,
		);
		appendFileSync(
			observationFile(claudeJob.sessionDir, claudeJob.id),
			`${JSON.stringify({
				runId: claudeJob.id,
				source: "background.settled",
				at: now - 3_000,
				payload: { callId: "call-1", status: "completed", uuid: "u-1" },
			})}\n`,
			"utf8",
		);

		openExecution(
			db,
			`ex-${agyJob.id}-call-2`,
			agyJob.id,
			"tool",
			"run_command",
			"call-2",
			null,
			"agy.pretooluse",
			"bridge",
			now - 4_000,
		);
		appendFileSync(
			observationFile(agyJob.sessionDir, agyJob.id),
			`${JSON.stringify({
				runId: agyJob.id,
				source: "agy.hook",
				at: now - 3_000,
				payload: { event: "PostToolUse", toolCall: { id: "call-2", name: "run_command" } },
			})}\n`,
			"utf8",
		);
		db.close();

		configureNativeMocks(["w1:p7", "w1:p8"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });

		// Hold lock during session_start; also test when acquireOwnership succeeds and lock hits during observation replay.
		// First acquire fails on lock, then let's test lock specifically right after acquire by locking during pane list!
		let lockOnPaneList = true;
		const origHerdr = RUNTIME.herdr;
		RUNTIME.herdr = async (args, env) => {
			const res = await origHerdr(args, env);
			if (args[0] === "pane" && args[1] === "list" && lockOnPaneList) {
				lockOnPaneList = false;
				locker.release = holdDbLock(stateDir).release;
			}
			return res;
		};

		await host.fire("session_start", timers.ctx);

		// Neither worker must be stopped or have a pendingStop, and failed re-attachment must leave no bridge or run state.
		assert.equal(RUNTIME.jobs.get(claudeJob.id)?.status, "running", "Claude worker must not be stopped");
		assert.equal(
			RUNTIME.jobs.get(claudeJob.id)?.pendingStop,
			null,
			"Claude worker must not get a pendingStop",
		);
		assert.equal(RUNTIME.jobs.get(agyJob.id)?.status, "running", "Agy worker must not be stopped");
		assert.equal(RUNTIME.jobs.get(agyJob.id)?.pendingStop, null, "Agy worker must not get a pendingStop");
		assert.equal(RUNTIME.bridges.has(claudeJob.id), false, "failed reattach must leave no Claude bridge");
		assert.equal(RUNTIME.claudeStates.has(claudeJob.id), false, "failed reattach must leave no Claude state");
		assert.equal(RUNTIME.bridges.has(agyJob.id), false, "failed reattach must leave no Agy bridge");
		assert.equal(RUNTIME.agyStates.has(agyJob.id), false, "failed reattach must leave no Agy state");

		locker.release();
		locker.release = () => {};

		timers.runAll(5000);
		await flushAsync();

		assert.equal(RUNTIME.monitors.has(claudeJob.id), true, "Claude worker must be monitored after retry");
		assert.equal(RUNTIME.monitors.has(agyJob.id), true, "Agy worker must be monitored after retry");
		assert.equal(RUNTIME.bridges.has(claudeJob.id), true, "Claude bridge must exist after retry");
		assert.equal(RUNTIME.bridges.has(agyJob.id), true, "Agy bridge must exist after retry");
		assert.equal(
			outstandingExecutions(RUNTIME.openDb(), claudeJob.id).length,
			0,
			"Claude saved observation must settle its row",
		);
		assert.equal(
			outstandingExecutions(RUNTIME.openDb(), agyJob.id).length,
			0,
			"Agy saved observation must settle its row",
		);
	} finally {
		locker.release();
		for (const bridge of RUNTIME.bridges.values()) await bridge.close();
		RUNTIME.bridges.clear();
		RUNTIME.claudeStates.clear();
		RUNTIME.agyStates.clear();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("case 18: lock after send of an event wake sends the text once and marks sent on retry", () => {
	const ctx = createLockTestRuntime("wt-wake-case18-");
	const locker = { release: () => {} };
	let locked = false;
	try {
		const now = Date.now();
		const db = ctx.rt.openDb();
		db.setMeta("delivery_replay_since", String(now - 60_000));
		acquireOwnership(db, taskKey("wz-c18"), "session-lock", ctx.rt.processId, "t0", now - 5_000);
		const { event } = createEvent(
			db,
			"ev-wz-c18-1",
			eventKey("wz-c18", "c1", "needs_input"),
			"wz-c18",
			"needs_input",
			"needs_input",
			null,
			true,
			now,
		);

		// Acquire the DB lock right inside sendToMainSession so markSent hits the lock.
		const origSend = ctx.rt.sendToMainSession;
		ctx.rt.sendToMainSession = (text) => {
			const res = origSend(text);
			if (!locked) {
				locked = true;
				locker.release = holdDbLock(ctx.stateDir).release;
			}
			return res;
		};

		const woken = wakeEvent(ctx.rt, event, { id: "wz-c18", label: "c18", startedAt: now - 1000 }, now);
		assert.equal(woken, true, "wake sent its text");
		assert.equal(ctx.delivered.length, 1, "wake text must go out once");

		// A replay while markSent is still waiting must not send the text a second time.
		const replayed = replayEvents(ctx.rt, now + 1000);
		assert.equal(replayed.length, 0, "replay must skip event with waiting markSent step");
		assert.equal(ctx.delivered.length, 1, "wake text must still have gone out only once");

		locker.release();
		locker.release = () => {};

		flushWriteSteps(ctx.rt);
		const deliveries = deliveriesOfEvent(db, event.id);
		assert.equal(
			deliveries.some((d) => d.state === "sent"),
			true,
			"markSent retry must record sent",
		);
		assert.equal(ctx.delivered.length, 1, "text must never go out a second time");
	} finally {
		locker.release();
		ctx.cleanup();
	}
});

test("case 19: shutdown during a waiting recovery stops the retry timer", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-shutdown-case19-"));
	let lock: { release: () => void } | null = null;
	const timers = manualSessionContext(stateDir, SESSION);
	try {
		resetSharedRuntime(RUNTIME);
		const now = Date.now();
		const db = openDatabase(databaseFile(stateDir));
		db.setMeta("schema_version", "1");
		const sessionDir = join(stateDir, "sessions", "wz-c19");
		mkdirSync(sessionDir, { recursive: true });
		const running: Job = {
			id: "wz-c19",
			label: "c19",
			task: "Do work.",
			cwd: stateDir,
			model: null,
			tools: null,
			placement: "split",
			sessionDir,
			sessionFile: writeMinimalTranscript(sessionDir, now - 5_000),
			worktreePath: null,
			worktreeBranch: null,
			worktreeOrigin: null,
			timeoutMs: 0,
			idleTimeoutMs: 0,
			closePaneOnFinish: true,
			...freshRunState(now),
			status: "running",
			startedAt: now - 5_000,
			paneId: "w1:p7",
			runtime: "herdr",
		};
		acquireOwnership(db, taskKey(running.id), SESSION, process.pid, PROCESS_START, now - 5_000);
		persistRuns(db, SESSION, [running]);
		db.close();

		configureNativeMocks(["w1:p7"]);
		const host = createHost({ stateDir, cwd: stateDir, sessionId: SESSION });

		lock = holdDbLock(stateDir);
		await host.fire("session_start", timers.ctx);
		assert.ok(timers.activeCount() > 0, "recovery retry timer must be active while waiting");

		await host.fire("session_shutdown", timers.ctx);
		assert.equal(timers.activeCount(), 0, "shutdown must stop the recovery retry timer");
	} finally {
		lock?.release();
		timers.dispose();
		resetSharedRuntime(RUNTIME);
		rmSync(stateDir, { recursive: true, force: true });
	}
});

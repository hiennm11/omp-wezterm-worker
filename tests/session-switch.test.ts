import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type TestContext, test } from "node:test";

import { openDatabase } from "../extensions/lib/db.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import type { EventCtx } from "../extensions/lib/host.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { monitorJob } from "../extensions/lib/monitor.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership, type OwnerPhase } from "../extensions/lib/ownership.ts";
import type { RunResult } from "../extensions/lib/process.ts";
import { appendReport } from "../extensions/lib/report-store.ts";
import { persistRuns } from "../extensions/lib/runs.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";
import { switchSession } from "../extensions/lib/session-switch.ts";
import { writeTranscript } from "./execution-helpers.ts";
import { createHost, RUNTIME, sessionContext } from "./harness.ts";

const OLD_SESSION = "session-switch-old";
const NEW_SESSION = "session-switch-new";
const WORKER = "wz-session-switch-1";
const PROCESS_START = "2026-11-05T01:00:00.000Z";

function setup(t: TestContext, ownerId = OLD_SESSION) {
	const stateDir = mkdtempSync(join(tmpdir(), "wt-session-switch-"));
	const rt = createRuntime(async (_bin, args) => {
		if (args.join(" ").includes("Get-CimInstance")) return { code: 0, stdout: "[]", stderr: "" };
		return { code: 0, stdout: PROCESS_START, stderr: "" };
	});
	t.after(() => {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	});
	rt.config.stateDir = stateDir;
	rt.processStartedAt = PROCESS_START;
	rt.herdr = async (args): Promise<RunResult> =>
		args[0] === "pane" && args[1] === "list"
			? {
					code: 0,
					stdout: JSON.stringify({ result: { panes: [{ pane_id: "w1:p21", tab_id: "w1:t1" }] } }),
					stderr: "",
				}
			: { code: 0, stdout: "", stderr: "" };
	rt.sessionLeaseHeld = async () => false;
	const job: Job = {
		id: WORKER,
		label: "session-switch",
		task: "Do the work of the task.",
		cwd: stateDir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir: join(stateDir, "sessions", WORKER),
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(Date.now()),
		status: "running",
		paneId: "w1:p21",
		runtime: "herdr",
		startedAt: Date.now(),
		finishedAt: null,
	};
	rt.jobs.set(WORKER, job);
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	acquireOwnership(db, taskKey(WORKER), ownerId, rt.processId, PROCESS_START, Date.now());
	db.close();
	return { rt, stateDir, job };
}

function phaseOf(stateDir: string): OwnerPhase | null {
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	const row = db.handle.prepare("SELECT phase FROM ownership WHERE task_key = ?").get(taskKey(WORKER)) as
		| { phase: string }
		| undefined;
	db.close();
	return (row?.phase as OwnerPhase | undefined) ?? null;
}

function context(sessionId: string, kind: "main" | "sub" = "main"): EventCtx {
	return {
		sessionManager: { getSessionId: () => sessionId },
		setInterval: () => ({ fake: true }) as unknown as NodeJS.Timeout,
		agent: { kind, id: kind === "sub" ? "sub-1" : "main", name: "test" },
	};
}

test("a session branch releases old tasks and binds the new id", async (t) => {
	const { rt, stateDir, job } = setup(t);
	RUNTIME.closeDb();
	RUNTIME.config.stateDir = stateDir;
	RUNTIME.processStartedAt = PROCESS_START;
	RUNTIME.exec = rt.exec;
	RUNTIME.herdr = rt.herdr;
	RUNTIME.sessionLeaseHeld = async () => false;
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	persistRuns(db, OLD_SESSION, [job]);
	db.close();
	const host = createHost({ stateDir, cwd: stateDir, sessionId: OLD_SESSION });
	await host.fire("session_start", sessionContext(stateDir, OLD_SESSION));
	await host.fire("session_branch", sessionContext(stateDir, NEW_SESSION));
	assert.equal(RUNTIME.sessionId, NEW_SESSION);
	assert.equal(phaseOf(stateDir), "released");
	RUNTIME.closeDb();
	RUNTIME.jobs.clear();
	RUNTIME.monitors.clear();
});

test("the switch acquires and attaches tasks owned by the new session", async (t) => {
	const { rt, stateDir } = setup(t, NEW_SESSION);
	rt.sessionId = OLD_SESSION;
	await switchSession(rt, context(NEW_SESSION), () => {});
	assert.equal(rt.sessionId, NEW_SESSION);
	assert.equal(phaseOf(stateDir), "active");
	assert.ok(rt.monitors.has(WORKER));
});

test("a subagent switch does nothing", async (t) => {
	const { rt, stateDir } = setup(t);
	rt.sessionId = OLD_SESSION;
	await switchSession(rt, context(NEW_SESSION, "sub"), () => {});
	assert.equal(rt.sessionId, OLD_SESSION);
	assert.equal(phaseOf(stateDir), "active");
});

test("a switch logs release and acquisition details", async (t) => {
	const { rt, stateDir, job } = setup(t);
	rt.sessionId = OLD_SESSION;
	const acquiredJob = { ...job, id: "wz-session-switch-2" };
	rt.jobs.set(acquiredJob.id, acquiredJob);
	const db = openDatabase(join(stateDir, "lifecycle.db"));
	acquireOwnership(db, taskKey(acquiredJob.id), NEW_SESSION, rt.processId, PROCESS_START, Date.now());
	db.close();
	const logs: string[] = [];
	await switchSession(
		rt,
		context(NEW_SESSION),
		() => {},
		(message) => logs.push(message),
	);
	assert.ok(logs.some((message) => message.includes(OLD_SESSION) && message.includes(NEW_SESSION)));
	assert.ok(logs.some((message) => message.includes(WORKER) && message.includes("released")));
	assert.ok(logs.some((message) => message.includes(acquiredJob.id) && message.includes("generation")));
});

test("a subagent switch logs nothing", async (t) => {
	const { rt } = setup(t);
	const logs: string[] = [];
	await switchSession(
		rt,
		context(NEW_SESSION, "sub"),
		() => {},
		(message) => logs.push(message),
	);
	assert.deepEqual(logs, []);
});

test("a switch without a new owner logs releases without acquisition", async (t) => {
	const { rt } = setup(t);
	rt.sessionId = OLD_SESSION;
	const logs: string[] = [];
	await switchSession(
		rt,
		context(NEW_SESSION),
		() => {},
		(message) => logs.push(message),
	);
	assert.ok(logs.some((message) => message.includes(WORKER) && message.includes("released")));
	assert.ok(!logs.some((message) => message.includes("acquired")));
});

test("a monitor poll before session_switch keeps old ownership authority", (t) => {
	const { rt, stateDir, job } = setup(t);
	rt.sessionId = OLD_SESSION;
	const ticks: (() => void)[] = [];
	rt.timers = {
		setInterval: (fn) => {
			ticks.push(fn);
			return { fake: true } as unknown as NodeJS.Timeout;
		},
	};
	monitorJob(rt, job, () => {});
	const owner = rt
		.openDb()
		.handle.prepare("SELECT session_id, phase FROM ownership WHERE task_key = ?")
		.get(taskKey(WORKER)) as { session_id: string; phase: string };
	assert.equal(owner.session_id, OLD_SESSION);
	assert.equal(owner.phase, "active");
	ticks[0]?.();
	assert.equal(rt.sessionId, OLD_SESSION);
	assert.equal(phaseOf(stateDir), "active");
	assert.equal(job.status, "running");
});

test("hypothesis A: switching to another session releases the running worker and leaves no monitor", async (t) => {
	const { rt, stateDir, job } = setup(t, OLD_SESSION);
	rt.sessionId = OLD_SESSION;
	const cycleStart = Date.now() - 10_000;
	job.sessionFile = writeTranscript(job.sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(cycleStart).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Do the work." }] },
		},
	]);
	const notified: string[] = [];
	rt.timers = {
		setInterval: () => ({ fake: true }) as unknown as NodeJS.Timeout,
	};
	monitorJob(rt, job, (finished) => notified.push(finished.id));
	assert.ok(rt.monitors.has(WORKER));

	await switchSession(rt, context(NEW_SESSION), (finished) => notified.push(finished.id));

	appendReport(job.sessionDir, {
		runId: WORKER,
		state: "completed",
		detail: "done",
		dependency: null,
		resumeCondition: null,
		needs: null,
		result: "final answer",
		at: Date.now(),
	});
	assert.equal(phaseOf(stateDir), "released");
	assert.equal(rt.monitors.has(WORKER), false);
	assert.deepEqual(notified, []);
});

test("switching into a session recovers undelivered finished results that it owns", async (t) => {
	const { rt, job } = setup(t, NEW_SESSION);
	rt.sessionId = OLD_SESSION;
	const now = Date.now();
	job.sessionFile = writeTranscript(job.sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "u1",
			timestamp: new Date(now - 5_000).toISOString(),
			message: { role: "user", content: [{ type: "text", text: "Do the work." }] },
		},
		{
			type: "message",
			id: "a1",
			timestamp: new Date(now - 1_000).toISOString(),
			message: { role: "assistant", content: [{ type: "text", text: "Finished." }] },
		},
	]);
	job.status = "completed";
	job.result = "recovered after switch";
	job.finishedAt = now;
	job.paneId = null;

	const db = rt.openDb();
	db.setMeta("delivery_replay_since", String(now - 60_000));
	persistRuns(db, NEW_SESSION, [job]);

	const delivered: string[] = [];
	rt.sendToMainSession = (text) => {
		delivered.push(text);
		return "sendUserMessage";
	};

	await switchSession(rt, context(NEW_SESSION), createDeliver(rt));

	assert.equal(delivered.length, 1);
	assert.ok(delivered[0].includes("recovered after switch"));
	const rows = db.handle
		.prepare("SELECT state FROM deliveries WHERE event_id IN (?, ?)")
		.all(WORKER, `ev-${WORKER}-result`) as Array<{ state: string }>;
	assert.equal(rows.filter((row) => row.state === "sent").length, 1);
});

test("switching into another session does not recover finished results owned by the old session", async (t) => {
	const { rt, job } = setup(t, OLD_SESSION);
	rt.sessionId = OLD_SESSION;
	const now = Date.now();
	job.status = "completed";
	job.result = "old session result";
	job.finishedAt = now;
	job.paneId = null;

	const db = rt.openDb();
	db.setMeta("delivery_replay_since", String(now - 60_000));
	persistRuns(db, OLD_SESSION, [job]);

	const delivered: string[] = [];
	rt.sendToMainSession = (text) => {
		delivered.push(text);
		return "sendUserMessage";
	};

	await switchSession(rt, context(NEW_SESSION), createDeliver(rt));

	assert.deepEqual(delivered, []);
});

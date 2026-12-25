/**
 * Issue 334: a launch failure already reported in the tool reply must not
 * come back as a second delivery or remain as a pending result event.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";

import { databaseFile } from "../extensions/lib/db.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import {
	createEvent,
	eventKey,
	findEventByKey,
	pendingEvents,
	readHandling,
	resultEventKey,
} from "../extensions/lib/events.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { finalizeJob } from "../extensions/lib/lifecycle.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { recoverTask } from "../extensions/lib/recover-task.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";

interface ToolHandle {
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		update?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

const SESSION_ID = "session-main-334";
const TASK = "# Target\nFix bug.\n\n# Acceptance\nRun tests.";

function makeRuntime(stateDir: string): {
	rt: WorkerRuntime;
	tools: Map<string, ToolHandle>;
	sent: string[];
} {
	const rt = createRuntime(async () => ({ code: 1, stdout: "", stderr: "binary missing" }));
	rt.config.stateDir = stateDir;
	rt.config.commsStandard.mode = "off";
	rt.sessionId = SESSION_ID;
	const sent: string[] = [];
	rt.sendToMainSession = (text: string) => {
		sent.push(text);
		return "sendUserMessage";
	};
	const tools = new Map<string, ToolHandle>();
	const pi = {
		zod: {
			object: (shape: unknown) => shape,
			string: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			number: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			boolean: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			array: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
		},
		registerTool: (def: { name: string; execute: ToolHandle["execute"] }) => {
			tools.set(def.name, { execute: def.execute });
		},
	};
	const deliver = createDeliver(rt);
	registerSpawnTool({ pi: pi as never, rt, deliver });
	registerResumeTool({ pi: pi as never, rt, deliver });
	return { rt, tools, sent };
}

function makeCtx(cwd: string): unknown {
	return {
		cwd,
		sessionManager: { getSessionFile: () => null, getSessionId: () => SESSION_ID },
	};
}

function finishedSourceJob(stateDir: string, id: string, backend: "omp" | "claude" | "agy"): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return {
		id,
		label: `source-${backend}`,
		task: TASK,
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
		status: "completed",
		startedAt: 1000,
		finishedAt: 2000,
		paneClosed: true,
		runtime: "herdr",
		backend,
		nativeSessionId: backend === "omp" ? null : `native-${backend}-1`,
	};
}

for (const backend of ["omp", "claude", "agy"] as const) {
	test(`a failed ${backend} spawn leaves no pending result event and recoverTask sends nothing`, async () => {
		const stateDir = mkdtempSync(join(tmpdir(), `wz-334-spawn-${backend}-`));
		const { rt, tools, sent } = makeRuntime(stateDir);
		try {
			const db = rt.openDb();
			db.setMeta("delivery_replay_since", "1");
			const spawn = tools.get("wezterm_spawn_worker");
			assert.ok(spawn);
			const missingCwd = join(stateDir, "does-not-exist");
			const res = await spawn.execute(
				"call-1",
				{ task: TASK, cwd: missingCwd, backend },
				null,
				null,
				makeCtx(stateDir),
			);
			assert.equal(res.isError, true, "failed launch must return an error reply");
			const workerId = String(res.details.workerId);
			assert.ok(workerId, "reply must include workerId");

			const event = findEventByKey(db, resultEventKey(workerId));
			assert.ok(event, "result event must exist");
			const handling = readHandling(db, event.id);
			assert.equal(handling?.disposition, "accepted", "result event must be settled as accepted");
			assert.equal(
				pendingEvents(db).filter((e) => e.runId === workerId && e.condition === "result").length,
				0,
				"no pending result event may remain",
			);

			const replayed = recoverTask(rt, [...rt.jobs.values()], createDeliver(rt), Date.now());
			assert.equal(replayed.length, 0, "recoverTask must not replay a failed launch");
			assert.equal(sent.length, 0, "no second message may be sent");
		} finally {
			rt.closeDb();
			rmSync(stateDir, { recursive: true, force: true });
		}
	});
}

for (const backend of ["omp", "claude", "agy"] as const) {
	test(`a failed ${backend} resume leaves no pending result event and recoverTask sends nothing`, async () => {
		const stateDir = mkdtempSync(join(tmpdir(), `wz-334-resume-${backend}-`));
		const { rt, tools, sent } = makeRuntime(stateDir);
		try {
			const db = rt.openDb();
			db.setMeta("delivery_replay_since", "1");
			const source = finishedSourceJob(stateDir, `wz-src-${backend}`, backend);
			rt.jobs.set(source.id, source);
			acquireOwnership(db, taskKey(source.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);
			// Settle source so recoverTask only considers the resumed run.
			const srcEvent = createEvent(
				db,
				`ev-${source.id}-result`,
				resultEventKey(source.id),
				source.id,
				"result",
				"result",
				null,
				true,
				1500,
			).event;
			db.handle
				.prepare(
					"INSERT INTO event_handling (event_id, disposition, note, owner_id, owner_generation, created_at) VALUES (?, 'accepted', 'done', ?, 1, 1600)",
				)
				.run(srcEvent.id, SESSION_ID);

			const resume = tools.get("wezterm_worker_resume");
			assert.ok(resume);
			// OMP has no sessionFile -> failedResume; claude/agy have no resource group -> failed resume.
			const res = await resume.execute("call-1", { workerId: source.id }, null, null, makeCtx(stateDir));
			assert.equal(res.isError, true, "failed resume must return an error reply");
			const resumedId = String(res.details.workerId);
			assert.ok(resumedId, "reply must include resumed workerId");

			const event = findEventByKey(db, resultEventKey(resumedId));
			assert.ok(event, "result event must be created even when failedResume ended the run");
			const handling = readHandling(db, event.id);
			assert.equal(handling?.disposition, "accepted", "result event must be settled as accepted");
			assert.equal(
				pendingEvents(db).filter((e) => e.runId === resumedId && e.condition === "result").length,
				0,
			);

			const replayed = recoverTask(rt, [...rt.jobs.values()], createDeliver(rt), Date.now());
			assert.equal(replayed.length, 0, "recoverTask must not replay a failed resume");
			assert.equal(sent.length, 0);
		} finally {
			rt.closeDb();
			rmSync(stateDir, { recursive: true, force: true });
		}
	});
}

test("a run that failed after a successful launch still gets one delivery", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-334-after-launch-"));
	const { rt, sent } = makeRuntime(stateDir);
	try {
		const db = rt.openDb();
		db.setMeta("delivery_replay_since", "1");
		const job: Job = {
			...finishedSourceJob(stateDir, "wz-ran-1", "omp"),
			status: "running",
			finishedAt: null,
			paneId: "w1:p5",
			paneClosed: false,
		};
		rt.jobs.set(job.id, job);
		acquireOwnership(db, taskKey(job.id), SESSION_ID, 100, "2026-12-14T00:00:00.000Z", 1000);

		await finalizeJob(rt, job, "failed", "worker crashed", null);
		const replayed = recoverTask(rt, [...rt.jobs.values()], createDeliver(rt), Date.now());
		assert.equal(replayed.length, 1, "a post-launch failure must still be delivered");
		assert.equal(sent.length, 1);
		assert.match(sent[0] ?? "", /worker crashed/);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("an unresolved_launch event stays pending after a failed launch", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-334-unresolved-"));
	const { rt, tools } = makeRuntime(stateDir);
	try {
		const db = rt.openDb();
		const spawn = tools.get("wezterm_spawn_worker");
		assert.ok(spawn);
		const res = await spawn.execute(
			"call-1",
			{ task: TASK, cwd: join(stateDir, "missing"), backend: "omp" },
			null,
			null,
			makeCtx(stateDir),
		);
		const workerId = String(res.details.workerId);
		const unresolved = createEvent(
			db,
			`ev-${workerId}-unresolved`,
			eventKey(workerId, `att-${workerId}`, "unresolved_launch"),
			workerId,
			"unresolved_launch",
			"unresolved_launch",
			null,
			true,
			Date.now(),
		).event;

		const pending = pendingEvents(db).filter((e) => e.id === unresolved.id);
		assert.equal(pending.length, 1, "unresolved_launch must remain pending");
		assert.equal(readHandling(db, unresolved.id), null);
	} finally {
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

test("a locked database queues the reported-failure write without breaking the tool reply", async () => {
	const stateDir = mkdtempSync(join(tmpdir(), "wz-334-locked-"));
	let holder: DatabaseSync | null = null;
	const rt = createRuntime(async (_bin, args) => {
		if (args[0] === "--version") {
			holder = new DatabaseSync(databaseFile(stateDir));
			holder.exec("BEGIN IMMEDIATE;");
			return { code: 1, stdout: "", stderr: "omp missing" };
		}
		return { code: 0, stdout: JSON.stringify({ result: { panes: [] } }), stderr: "" };
	});
	rt.config.stateDir = stateDir;
	rt.config.commsStandard.mode = "off";
	rt.sessionId = SESSION_ID;
	const tools = new Map<string, ToolHandle>();
	const pi = {
		zod: {
			object: (shape: unknown) => shape,
			string: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			number: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			boolean: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
			array: () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) }),
		},
		registerTool: (def: { name: string; execute: ToolHandle["execute"] }) => {
			tools.set(def.name, { execute: def.execute });
		},
	};
	registerSpawnTool({ pi: pi as never, rt, deliver: createDeliver(rt) });
	try {
		const spawn = tools.get("wezterm_spawn_worker");
		assert.ok(spawn);
		const res = await spawn.execute(
			"call-1",
			{ task: TASK, cwd: stateDir, backend: "omp" },
			null,
			null,
			makeCtx(stateDir),
		);
		assert.equal(res.isError, true, "tool reply must still succeed with the error message");
		const workerId = String(res.details.workerId);
		assert.equal(
			rt.pendingWrites.has(`reported-failure:${workerId}`),
			true,
			"locked database must queue the reported-failure write step",
		);
	} finally {
		if (holder) {
			try {
				(holder as DatabaseSync).exec("ROLLBACK;");
			} catch {
				/* already rolled back */
			}
			(holder as DatabaseSync).close();
		}
		if (rt.writeRetryTimer) clearInterval(rt.writeRetryTimer);
		rt.closeDb();
		rmSync(stateDir, { recursive: true, force: true });
	}
});

/**
 * Issues 338 and 316: launch reservations and launch attempt states.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readAttempt } from "../extensions/lib/attempts.ts";
import { createDeliver } from "../extensions/lib/deliver.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { createGroup } from "../extensions/lib/groups.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { admitLaunch } from "../extensions/lib/limits.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { reconcileAttempts } from "../extensions/lib/recovery.ts";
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

const SESSION_A = "session-a-338";
const TASK = "# Target\nFix bug.\n\n# Acceptance\nRun tests.";
const T0 = "2026-12-25T00:00:00.000Z";

function makeToolHost(rt: WorkerRuntime): Map<string, ToolHandle> {
	const tools = new Map<string, ToolHandle>();
	const field = () => ({ optional: () => ({ describe: () => ({}) }), describe: () => ({}) });
	const pi = {
		zod: { object: (s: unknown) => s, string: field, number: field, boolean: field, array: field },
		registerTool: (def: { name: string; execute: ToolHandle["execute"] }) => {
			tools.set(def.name, { execute: def.execute });
		},
	};
	const deliver = createDeliver(rt);
	registerSpawnTool({ pi: pi as never, rt, deliver });
	registerResumeTool({ pi: pi as never, rt, deliver });
	return tools;
}

function makeCtx(cwd: string, sessionId = SESSION_A): unknown {
	return { cwd, sessionManager: { getSessionFile: () => null, getSessionId: () => sessionId } };
}

function runtimeWith(
	stateDir: string,
	opts: {
		maxActiveWorkers?: number;
		maxLaunchesPerRequest?: number;
		processId?: number;
		processStartedAt?: string | null;
		sessionId?: string;
		exec?: WorkerRuntime["exec"];
	} = {},
): WorkerRuntime {
	const rt = createRuntime(opts.exec ?? (async () => ({ code: 0, stdout: "", stderr: "" })));
	rt.config = {
		...rt.config,
		stateDir,
		maxActiveWorkers: opts.maxActiveWorkers ?? 1,
		maxLaunchesPerRequest: opts.maxLaunchesPerRequest ?? 0,
		commsStandard: { ...rt.config.commsStandard, mode: "off" },
	};
	rt.sessionId = opts.sessionId ?? SESSION_A;
	rt.paneRuntime = "herdr";
	if (opts.processId !== undefined) rt.processId = opts.processId;
	if (opts.processStartedAt !== undefined) rt.processStartedAt = opts.processStartedAt;
	return rt;
}

function completedJob(stateDir: string, id: string, overrides: Partial<Job> = {}): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return {
		...freshRunState(1000),
		id,
		label: id,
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
		status: "completed",
		startedAt: 1000,
		finishedAt: 2000,
		paneClosed: true,
		runtime: "herdr",
		backend: "omp",
		...overrides,
	};
}

function insertReservation(rt: WorkerRuntime, jobId: string, pid: number, startedAt: string | null): void {
	const db = rt.openDb();
	db.write(() => {
		db.handle
			.prepare(
				"INSERT INTO launch_reservations (job_id, process_id, process_started_at, created_at) VALUES (?, ?, ?, ?)",
			)
			.run(jobId, pid, startedAt, 1000);
	});
}

function reservationRows(rt: WorkerRuntime): Array<{ job_id: string; process_id: number }> {
	return rt
		.openDb()
		.handle.prepare("SELECT job_id, process_id FROM launch_reservations ORDER BY created_at")
		.all() as Array<{ job_id: string; process_id: number }>;
}

async function withDir(
	prefix: string,
	fn: (dir: string, cleanup: (rt: WorkerRuntime) => void) => Promise<void>,
) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const runtimes: WorkerRuntime[] = [];
	try {
		await fn(dir, (rt) => runtimes.push(rt));
	} finally {
		for (const rt of runtimes) {
			for (const id of [...rt.monitors.keys()]) rt.stopMonitor(id.replace(/:reports$/, ""));
			rt.closeDb();
		}
		rmSync(dir, { recursive: true, force: true });
	}
}

async function withHerdrEnv<T>(fn: () => Promise<T>): Promise<T> {
	const previous = process.env.HERDR_ENV;
	process.env.HERDR_ENV = "1";
	try {
		return await fn();
	} finally {
		if (previous === undefined) delete process.env.HERDR_ENV;
		else process.env.HERDR_ENV = previous;
	}
}

test("two runtimes on one state directory launch at the same time with one free slot", async () => {
	await withDir("wz-res-two-rt-", async (dir, track) => {
		const rtA = runtimeWith(dir, { processId: 41001, processStartedAt: T0, sessionId: "session-a" });
		const rtB = runtimeWith(dir, { processId: 41002, processStartedAt: T0, sessionId: "session-b" });
		track(rtA);
		track(rtB);
		const [a, b] = await Promise.all([admitLaunch(rtA, null), admitLaunch(rtB, null)]);
		const passed = [a, b].filter((r) => "jobId" in r);
		const refused = [a, b].filter((r) => "refusal" in r);
		assert.equal(passed.length, 1);
		assert.equal(refused.length, 1);
		assert.equal((refused[0] as { refusal: { rule: string } }).refusal.rule, "maxActiveWorkers");
	});
});

test("two parallel calls in one runtime with one free slot allow exactly one launch", async () => {
	await withDir("wz-res-one-rt-", async (dir, track) => {
		const rt = runtimeWith(dir, { processId: 41010, processStartedAt: T0 });
		track(rt);
		const [a, b] = await Promise.all([admitLaunch(rt, null), admitLaunch(rt, null)]);
		const passed = [a, b].filter((r) => "jobId" in r);
		const refused = [a, b].filter((r) => "refusal" in r);
		assert.equal(passed.length, 1);
		assert.equal(refused.length, 1);
		assert.equal((refused[0] as { refusal: { rule: string } }).refusal.rule, "maxActiveWorkers");
	});
});

test("a reservation of a dead process does not count and the row goes away", async () => {
	await withDir("wz-res-dead-", async (dir, track) => {
		const rt = runtimeWith(dir, {
			processId: 41020,
			processStartedAt: T0,
			exec: async () => ({ code: 0, stdout: "", stderr: "" }),
		});
		track(rt);
		insertReservation(rt, "wz-dead-1", 99999, "2026-12-24T00:00:00.000Z");
		const admitted = await admitLaunch(rt, null);
		assert.ok("jobId" in admitted);
		assert.equal(
			reservationRows(rt).some((r) => r.job_id === "wz-dead-1"),
			false,
		);
	});
});

test("a reservation of an unreadable process counts and blocks the launch", async () => {
	await withDir("wz-res-unknown-", async (dir, track) => {
		const rt = runtimeWith(dir, {
			processId: 41030,
			processStartedAt: T0,
			exec: async () => ({ code: 1, stdout: "", stderr: "access denied" }),
		});
		track(rt);
		insertReservation(rt, "wz-unknown-1", 88888, "2026-12-24T00:00:00.000Z");
		const admitted = await admitLaunch(rt, null);
		assert.ok("refusal" in admitted);
		assert.equal(admitted.refusal.rule, "maxActiveWorkers");
		assert.match(admitted.refusal.message, /wz-unknown-1/);
		assert.equal(reservationRows(rt).length, 1);
	});
});

test("a failed resume through the real tool leaves its attempt as unused", async () => {
	await withDir("wz-res-resume-unused-", async (dir, track) => {
		const rt = runtimeWith(dir, {
			processId: 41040,
			processStartedAt: T0,
			exec: async (_bin, args) =>
				args[0] === "--version"
					? { code: 0, stdout: "omp 1.0", stderr: "" }
					: { code: 1, stdout: "", stderr: "pane spawn failed" },
		});
		rt.herdr = async () => ({ code: 1, stdout: "", stderr: "herdr spawn failed" });
		track(rt);
		const source = completedJob(dir, "wz-src-omp");
		source.sessionFile = join(source.sessionDir, "2026.jsonl");
		writeFileSync(source.sessionFile, '{"type":"session"}\n', "utf8");
		rt.jobs.set(source.id, source);
		const db = rt.openDb();
		createGroup(db, `grp-${source.id}`, source.sessionDir, 1000);
		acquireOwnership(db, taskKey(source.id), SESSION_A, 41040, T0, 1000);

		const resume = makeToolHost(rt).get("wezterm_worker_resume");
		assert.ok(resume);
		const res = await withHerdrEnv(() =>
			resume.execute("call-1", { workerId: source.id }, null, null, makeCtx(dir)),
		);
		assert.equal(res.isError, true);
		assert.equal(readAttempt(db, `att-${String(res.details.workerId)}`)?.state, "unused");
	});
});

test("a resume that ends without a job does not count toward maxLaunchesPerRequest", async () => {
	await withDir("wz-res-no-job-", async (dir, track) => {
		const rt = runtimeWith(dir, {
			maxActiveWorkers: 2,
			maxLaunchesPerRequest: 1,
			processId: 41050,
			processStartedAt: T0,
		});
		track(rt);
		const source = completedJob(dir, "wz-no-native", { backend: "agy", nativeSessionId: null });
		rt.jobs.set(source.id, source);
		acquireOwnership(rt.openDb(), taskKey(source.id), SESSION_A, 41050, T0, 1000);

		const resume = makeToolHost(rt).get("wezterm_worker_resume");
		assert.ok(resume);
		const res = await resume.execute("call-1", { workerId: source.id }, null, null, makeCtx(dir));
		assert.equal(res.isError, true);
		assert.equal(rt.requestLaunches.length, 0);
		assert.ok("jobId" in (await admitLaunch(rt, null)));
	});
});

test("no reservation row stays after a spawn that fails and after a spawn that starts", async () => {
	await withDir("wz-res-cleanup-", async (dir, track) => {
		const rt = runtimeWith(dir, {
			maxActiveWorkers: 2,
			processId: 41060,
			processStartedAt: T0,
			exec: async (_bin, args) =>
				args[0] === "--version"
					? { code: 0, stdout: "omp 1.0", stderr: "" }
					: { code: 0, stdout: "", stderr: "" },
		});
		rt.herdr = async (args) => {
			if (args[0] === "pane" && args[1] === "create") {
				return { code: 0, stdout: JSON.stringify({ result: { pane_id: "w1:p99" } }), stderr: "" };
			}
			if (args[0] === "pane" && args[1] === "list") {
				return {
					code: 0,
					stdout: JSON.stringify({ result: { panes: [{ pane_id: "w1:p99" }] } }),
					stderr: "",
				};
			}
			return { code: 0, stdout: "{}", stderr: "" };
		};
		track(rt);
		const spawn = makeToolHost(rt).get("wezterm_spawn_worker");
		assert.ok(spawn);
		const failRes = await spawn.execute(
			"call-fail",
			{ task: TASK, cwd: join(dir, "missing-dir"), backend: "omp" },
			null,
			null,
			makeCtx(dir),
		);
		assert.equal(failRes.isError, true);
		assert.equal(reservationRows(rt).length, 0);

		rt.deliveryBound = { attempts: 1, intervalMs: 1 };
		rt.agentStartBound = { attempts: 1, intervalMs: 1 };
		const startRes = await withHerdrEnv(() =>
			spawn.execute("call-start", { task: TASK, cwd: dir, backend: "omp" }, null, null, makeCtx(dir)),
		);
		assert.notEqual(startRes.isError, true, `expected spawn to start, got: ${startRes.content[0]?.text}`);
		assert.equal(reservationRows(rt).length, 0);
	});
});

test("recovery in another runtime during a launch raises no unresolved_launch event", async () => {
	await withDir("wz-res-recovery-", async (dir, track) => {
		const rtA = runtimeWith(dir, { processId: 41070, processStartedAt: T0, sessionId: "session-a" });
		const rtB = runtimeWith(dir, { processId: 41071, processStartedAt: T0, sessionId: "session-b" });
		track(rtA);
		track(rtB);
		const admitted = await admitLaunch(rtA, null);
		assert.ok("jobId" in admitted);
		assert.equal(reservationRows(rtA).length, 1);

		const outcomes = reconcileAttempts(rtB, [], "session-b", Date.now());
		assert.equal(outcomes.length, 0);
		const unresolved = pendingEvents(rtB.openDb()).filter((e) => e.condition === "unresolved_launch");
		assert.equal(unresolved.length, 0);
	});
});

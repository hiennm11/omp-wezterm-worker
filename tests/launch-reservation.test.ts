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
import {
	classifyReservations,
	insertLaunchReservation,
	type LaunchReservation,
	loadLaunchReservations,
	type ProcessProbe,
} from "../extensions/lib/launch-reservations.ts";
import { admitLaunch } from "../extensions/lib/limits.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import { reconcileAttempts } from "../extensions/lib/recovery.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { AGY_TASK_FILE, spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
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

type RtOpts = {
	maxActiveWorkers?: number;
	maxLaunchesPerRequest?: number;
	processId?: number;
	processStartedAt?: string | null;
	sessionId?: string;
	exec?: WorkerRuntime["exec"];
};

function makeRuntime(stateDir: string, opts: RtOpts = {}): WorkerRuntime {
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
	rt.processStartedAt = opts.processStartedAt !== undefined ? opts.processStartedAt : T0;
	return rt;
}

const BASE_JOB = {
	task: TASK,
	model: null,
	tools: null,
	placement: "tab" as const,
	sessionFile: null,
	worktreePath: null,
	worktreeBranch: null,
	worktreeOrigin: null,
	timeoutMs: 0,
	idleTimeoutMs: 0,
	closePaneOnFinish: true,
	status: "completed" as const,
	startedAt: 1000,
	finishedAt: 2000,
	paneClosed: true,
	runtime: "herdr" as const,
	backend: "omp" as const,
};

function completedJob(stateDir: string, id: string, overrides: Partial<Job> = {}): Job {
	const sessionDir = join(stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	return { ...freshRunState(1000), ...BASE_JOB, id, label: id, cwd: stateDir, sessionDir, ...overrides };
}

function reservationRows(rt: WorkerRuntime): LaunchReservation[] {
	return loadLaunchReservations(rt.openDb());
}

async function withDir(
	prefix: string,
	fn: (dir: string, mkRt: (opts?: RtOpts) => WorkerRuntime) => Promise<void>,
) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	const runtimes: WorkerRuntime[] = [];
	const mkRt = (opts?: RtOpts) => {
		const rt = makeRuntime(dir, opts);
		runtimes.push(rt);
		return rt;
	};
	try {
		await fn(dir, mkRt);
	} finally {
		for (const rt of runtimes) {
			for (const id of [...rt.monitors.keys()]) rt.stopMonitor(id.replace(/:reports$/, ""));
			rt.closeDb();
		}
		rmSync(dir, { recursive: true, force: true });
	}
}

function assertOnePassed(results: Array<{ jobId: string } | { refusal: { rule: string } }>): void {
	const passed = results.filter((r) => "jobId" in r);
	const refused = results.filter((r) => "refusal" in r);
	assert.equal(passed.length, 1);
	assert.equal(refused.length, 1);
	assert.equal((refused[0] as { refusal: { rule: string } }).refusal.rule, "maxActiveWorkers");
}

async function withEnv<T>(key: "HERDR_ENV" | "WEZTERM_PANE", fn: () => Promise<T>): Promise<T> {
	const previous = process.env[key];
	process.env[key] = "1";
	try {
		return await fn();
	} finally {
		if (previous === undefined) delete process.env[key];
		else process.env[key] = previous;
	}
}

test("two runtimes on one state directory launch at the same time with one free slot", async () => {
	await withDir("wz-res-two-rt-", async (_dir, mkRt) => {
		const alive: WorkerRuntime["exec"] = async () => ({ code: 0, stdout: `${T0}\n`, stderr: "" });
		const rtA = mkRt({ processId: 41001, sessionId: "a", exec: alive });
		const rtB = mkRt({ processId: 41002, sessionId: "b", exec: alive });
		assertOnePassed(await Promise.all([admitLaunch(rtA, null), admitLaunch(rtB, null)]));
	});
});

test("two parallel calls in one runtime with one free slot allow exactly one launch", async () => {
	await withDir("wz-res-one-rt-", async (_dir, mkRt) => {
		const rt = mkRt({ processId: 41010 });
		assertOnePassed(await Promise.all([admitLaunch(rt, null), admitLaunch(rt, null)]));
	});
});

test("a reservation of a dead process does not count and the row goes away", async () => {
	await withDir("wz-res-dead-", async (_dir, mkRt) => {
		const rt = mkRt({ processId: 41020 });
		insertLaunchReservation(rt.openDb(), {
			jobId: "wz-dead-1",
			processId: 99999,
			processStartedAt: "2026-12-24T00:00:00.000Z",
			createdAt: 1000,
		});
		assert.ok("jobId" in (await admitLaunch(rt, null)));
		assert.equal(
			reservationRows(rt).some((r) => r.jobId === "wz-dead-1"),
			false,
		);
	});
});

test("a reservation of an unreadable process counts and blocks the launch", async () => {
	await withDir("wz-res-unknown-", async (_dir, mkRt) => {
		const rt = mkRt({ processId: 41030, exec: async () => ({ code: 1, stdout: "", stderr: "denied" }) });
		insertLaunchReservation(rt.openDb(), {
			jobId: "wz-unknown-1",
			processId: 88888,
			processStartedAt: "2026-12-24T00:00:00.000Z",
			createdAt: 1000,
		});
		const admitted = await admitLaunch(rt, null);
		assert.ok("refusal" in admitted);
		assert.equal(admitted.refusal.rule, "maxActiveWorkers");
		assert.match(admitted.refusal.message, /wz-unknown-1/);
		assert.equal(reservationRows(rt).length, 1);
	});
});

test("a failed resume through the real tool leaves its attempt as unused", async () => {
	await withDir("wz-res-resume-unused-", async (dir, mkRt) => {
		const rt = mkRt({
			processId: 41040,
			exec: async (_b, a) =>
				a[0] === "--version"
					? { code: 0, stdout: "omp 1", stderr: "" }
					: { code: 1, stdout: "", stderr: "fail" },
		});
		rt.herdr = async () => ({ code: 1, stdout: "", stderr: "herdr spawn failed" });
		const source = completedJob(dir, "wz-src-omp");
		source.sessionFile = join(source.sessionDir, "2026.jsonl");
		writeFileSync(source.sessionFile, '{"type":"session"}\n', "utf8");
		rt.jobs.set(source.id, source);
		const db = rt.openDb();
		createGroup(db, `grp-${source.id}`, source.sessionDir, 1000);
		acquireOwnership(db, taskKey(source.id), SESSION_A, 41040, T0, 1000);

		const resume = makeToolHost(rt).get("wezterm_worker_resume");
		assert.ok(resume);
		const res = await withEnv("HERDR_ENV", () =>
			resume.execute("call-1", { workerId: source.id }, null, null, makeCtx(dir)),
		);
		assert.equal(res.isError, true);
		assert.equal(readAttempt(db, `att-${String(res.details.workerId)}`)?.state, "unused");
	});
});

test("a resume that ends without a job does not count toward maxLaunchesPerRequest", async () => {
	await withDir("wz-res-no-job-", async (dir, mkRt) => {
		const rt = mkRt({ maxActiveWorkers: 2, maxLaunchesPerRequest: 1, processId: 41050 });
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
	await withDir("wz-res-cleanup-", async (dir, mkRt) => {
		const rt = mkRt({
			maxActiveWorkers: 2,
			processId: 41060,
			exec: async (_b, a) =>
				a[0] === "--version" ? { code: 0, stdout: "omp 1", stderr: "" } : { code: 0, stdout: "", stderr: "" },
		});
		rt.config.runtime = "wezterm";
		rt.paneRuntime = "wezterm";
		rt.wezterm = async (a) =>
			a[0] === "spawn" ? { code: 0, stdout: "42\n", stderr: "" } : { code: 0, stdout: "[]", stderr: "" };
		const spawn = makeToolHost(rt).get("wezterm_spawn_worker");
		assert.ok(spawn);
		await withEnv("WEZTERM_PANE", async () => {
			const failRes = await spawn.execute(
				"c1",
				{ task: TASK, cwd: join(dir, "missing"), backend: "omp" },
				null,
				null,
				makeCtx(dir),
			);
			assert.equal(failRes.isError, true);
			assert.equal(reservationRows(rt).length, 0);
			const startRes = await spawn.execute(
				"c2",
				{ task: TASK, cwd: dir, backend: "omp" },
				null,
				null,
				makeCtx(dir),
			);
			assert.notEqual(startRes.isError, true, startRes.content[0]?.text);
			assert.equal(reservationRows(rt).length, 0);
		});
	});
});

test("classifyReservations decides active and stale rows purely without a pane", () => {
	const rows: LaunchReservation[] = [
		{ jobId: "own", processId: 10, processStartedAt: T0, createdAt: 1 },
		{ jobId: "own-old", processId: 10, processStartedAt: "2026-12-20T00:00:00.000Z", createdAt: 2 },
		{ jobId: "alive", processId: 20, processStartedAt: T0, createdAt: 3 },
		{ jobId: "dead", processId: 30, processStartedAt: T0, createdAt: 4 },
		{ jobId: "reused", processId: 40, processStartedAt: T0, createdAt: 5 },
		{ jobId: "unknown", processId: 50, processStartedAt: T0, createdAt: 6 },
		{ jobId: "unprobed", processId: 60, processStartedAt: T0, createdAt: 7 },
	];
	const probes = new Map<number, ProcessProbe>([
		[20, { ok: true, startedAt: T0 }],
		[30, { ok: true, startedAt: null }],
		[40, { ok: true, startedAt: "2026-12-26T00:00:00.000Z" }],
		[50, { ok: false }],
	]);
	const res = classifyReservations(rows, { processId: 10, processStartedAt: T0 }, probes);
	assert.deepEqual(res.activeIds, ["own", "alive", "unknown", "unprobed"]);
	assert.deepEqual(res.staleIds, ["own-old", "dead", "reused"]);
});

test("spawnAgyWorker marks attempt unused when writing the task file fails", async () => {
	await withDir("wz-res-agy-unused-", async (dir, mkRt) => {
		const rt = mkRt({ processId: 41080, exec: async () => ({ code: 0, stdout: "agy 1", stderr: "" }) });
		const jobId = "wz-agy-fail";
		mkdirSync(join(dir, "sessions", jobId, AGY_TASK_FILE), { recursive: true });
		const job = await withEnv("HERDR_ENV", () =>
			spawnAgyWorker(rt, { jobId, task: TASK, cwd: dir, isolated: false }),
		);
		assert.equal(job.status, "failed");
		assert.equal(readAttempt(rt.openDb(), `att-${jobId}`)?.state, "unused");
	});
});

test("recovery in another runtime during a launch raises no unresolved_launch event", async () => {
	await withDir("wz-res-recovery-", async (_dir, mkRt) => {
		const rtA = mkRt({ processId: 41070, sessionId: "session-a" });
		const rtB = mkRt({ processId: 41071, sessionId: "session-b" });
		assert.ok("jobId" in (await admitLaunch(rtA, null)));
		assert.equal(reservationRows(rtA).length, 1);
		assert.equal(reconcileAttempts(rtB, [], "session-b", Date.now()).length, 0);
		assert.equal(pendingEvents(rtB.openDb()).filter((e) => e.condition === "unresolved_launch").length, 0);
	});
});

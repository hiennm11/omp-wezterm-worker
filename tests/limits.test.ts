import assert from "node:assert/strict";
import { test } from "node:test";

import { DEFAULT_CONFIG } from "../extensions/lib/config.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import {
	admitLaunch,
	countActiveWorkers,
	isWorkerSession,
	launchRefusal,
	startRequest,
} from "../extensions/lib/limits.ts";
import { createRuntime } from "../extensions/lib/runtime.ts";

const START = 1_000_000;

/** A running job that started at START. */
function job(overrides: Partial<Job> = {}): Job {
	return {
		id: "wz-test",
		label: "test",
		task: "task",
		cwd: "/work",
		model: null,
		tools: null,
		placement: "split",
		sessionDir: "/state/sessions/wz-test",
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(START),
		status: "running",
		startedAt: START,
		...overrides,
	};
}

function jobMap(...jobs: Job[]): Map<string, Job> {
	return new Map(jobs.map((j) => [j.id, j]));
}

const LIMITS = { maxActiveWorkers: 1, maxLaunchesPerRequest: 3 };

test("a worker transcript path is recognised on both path styles", () => {
	assert.equal(isWorkerSession("C:\\x\\sessions\\wz-mh2k1-3\\2026.jsonl"), true);
	assert.equal(isWorkerSession("/x/sessions/wz-a-b/s.jsonl"), true);
	assert.equal(isWorkerSession("C:\\Users\\u\\.omp\\agent\\sessions\\--D--repo--\\s.jsonl"), false);
	assert.equal(isWorkerSession(null), false);
	assert.equal(isWorkerSession(undefined), false);
});

test("the active worker limit of the default config is three", () => {
	const activeIds = (count: number) => Array.from({ length: count }, (_, n) => `wz-a-${n}`);
	assert.equal(launchRefusal(new Map(), [], DEFAULT_CONFIG, null, activeIds(2)), null);
	const refusal = launchRefusal(new Map(), [], DEFAULT_CONFIG, null, activeIds(3));
	assert.equal(refusal?.rule, "maxActiveWorkers");
	assert.match(refusal?.message ?? "", /maxActiveWorkers/);
	assert.match(refusal?.message ?? "", /wz-a-0, wz-a-1, wz-a-2/);
});

test("a worker with an unconfirmed stop still counts as active", () => {
	const stopping = job({
		pendingStop: { status: "cancelled", error: "cancelled", failure: "pane still listed" },
	});
	const jobs = jobMap(stopping);
	const activeIds = countActiveWorkers(jobs, [], new Map());
	assert.equal(launchRefusal(jobs, [], LIMITS, null, activeIds)?.rule, "maxActiveWorkers");
});

test("finished workers do not block a launch", () => {
	const done = jobMap(job({ id: "wz-a-1", status: "completed" }), job({ id: "wz-a-2", status: "failed" }));
	const activeIds = countActiveWorkers(done, [], new Map());
	assert.equal(launchRefusal(done, [], LIMITS, null, activeIds), null);
});

test("a limit of 0 disables the active worker limit", () => {
	const many = [1, 2, 3, 4, 5].map((n) => `wz-a-${n}`);
	assert.equal(launchRefusal(new Map(), [], { ...LIMITS, maxActiveWorkers: 0 }, null, many), null);
});

test("the request limit counts launches that reached a pane", () => {
	const limits = { maxActiveWorkers: 0, maxLaunchesPerRequest: 2 };
	const jobs = jobMap(job({ id: "wz-a-1", status: "completed" }), job({ id: "wz-a-2", status: "completed" }));
	assert.equal(launchRefusal(jobs, ["wz-a-1", "wz-a-2"], limits, null, [])?.rule, "maxLaunchesPerRequest");
});

test("a launch that failed before its pane existed does not count", () => {
	const limits = { maxActiveWorkers: 0, maxLaunchesPerRequest: 2 };
	const jobs = jobMap(
		job({ id: "wz-a-1", status: "completed" }),
		job({ id: "wz-a-2", status: "failed", startedAt: null }),
	);
	assert.equal(launchRefusal(jobs, ["wz-a-1", "wz-a-2"], limits, null, []), null);
});

test("a reserved id with no job yet counts", () => {
	const limits = { maxActiveWorkers: 0, maxLaunchesPerRequest: 2 };
	const jobs = jobMap(job({ id: "wz-a-1", status: "completed" }));
	assert.equal(launchRefusal(jobs, ["wz-a-1", "wz-a-2"], limits, null, [])?.rule, "maxLaunchesPerRequest");
});

test("the nested worker rule wins over the other rules", () => {
	const refusal = launchRefusal(jobMap(job()), [], LIMITS, "/x/sessions/wz-a-b/s.jsonl", ["wz-test"]);
	assert.equal(refusal?.rule, "nestedWorker");
	assert.match(refusal?.message ?? "", /cannot launch another worker/);
});

test("admitLaunch reserves ids and a refusal changes nothing", async () => {
	const rt = createRuntime();
	rt.config = { ...DEFAULT_CONFIG, maxActiveWorkers: 0, maxLaunchesPerRequest: 2 };

	const first = await admitLaunch(rt, null);
	const second = await admitLaunch(rt, null);
	assert.ok("jobId" in first && "jobId" in second);
	assert.deepEqual(rt.requestLaunches, [
		(first as { jobId: string }).jobId,
		(second as { jobId: string }).jobId,
	]);

	const third = await admitLaunch(rt, null);
	assert.ok("refusal" in third);
	assert.equal(rt.requestLaunches.length, 2);
});

test("a user prompt starts a new request", async () => {
	const rt = createRuntime();
	rt.config = { ...DEFAULT_CONFIG, maxActiveWorkers: 0, maxLaunchesPerRequest: 1 };
	assert.ok("jobId" in (await admitLaunch(rt, null)));
	assert.ok("refusal" in (await admitLaunch(rt, null)));

	startRequest(rt);
	assert.deepEqual(rt.requestLaunches, []);
	assert.ok("jobId" in (await admitLaunch(rt, null)));
});

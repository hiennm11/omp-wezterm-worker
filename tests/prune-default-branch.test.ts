/**
 * The default target branch of the prune.
 *
 * The tests use a real git repository, a real worktree and the real git
 * commands. They start no pane. A test sees what a user sees: the worktree
 * of the worker is gone or it is still there, and the branch of the worker
 * is gone or it is still there.
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { run } from "../extensions/lib/process.ts";
import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerPruneTool } from "../extensions/worker-tools/prune.ts";
import {
	addWorker,
	applyWorkerCommits,
	branchExists,
	finish,
	git,
	itemsOf,
	pruneFixture,
	toolOf,
} from "./prune-helpers.ts";

/** The prune tool of the extension, with the given runtime. */
function pruneTool(rt: WorkerRuntime) {
	return toolOf(rt, registerPruneTool, "wezterm_worker_prune");
}

/** The worker of a list of the report. */
function workerOf(list: unknown, workerId: string): { workerId: string; reason: string } {
	const item = itemsOf(list).find((entry) => entry.workerId === workerId);
	assert.ok(item, `the report has no worker ${workerId}`);
	return item;
}

/** The text of the report of a worker that the prune keeps. */
const REFUSAL_TEXT =
	"the repository has no default branch. Pass into to name the branch that must hold the work.";

test("the prune removes a worker when the remote names the default branch and the repository has no origin/HEAD", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		const head = await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], fixture.repo);
		assert.notEqual(head.code, 0, "the repository holds an origin/HEAD ref");
		const branches = await git(fixture.repo, ["branch", "-r"]);
		assert.match(branches, /origin\/main/, "the remote holds no branch main");

		const job = await addWorker(fixture, { id: "wz-1", commits: ["feature"] });
		await applyWorkerCommits(fixture, "wz-1");

		const result = await pruneTool(fixture.rt).execute("t1", { dryRun: false });
		const details = result.details;

		assert.equal(itemsOf(details.removed).length, 1);
		assert.equal(itemsOf(details.removed)[0]?.workerId, "wz-1");
		assert.equal(itemsOf(details.kept).length, 0);
		assert.equal(existsSync(job.worktreePath ?? ""), false, "the worktree is still there");
		assert.equal(await branchExists(fixture.repo, "omp/worker/wz-1"), false, "the branch is still there");
	} finally {
		finish(fixture);
	}
});

test("two workers of the same repository cause one call of the remote", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		const original = fixture.rt.git;
		let calls = 0;
		fixture.rt.git = async (cwd, args) => {
			if (args[0] === "ls-remote") calls += 1;
			return original(cwd, args);
		};

		await addWorker(fixture, { id: "wz-1", commits: ["feature"] });
		await addWorker(fixture, { id: "wz-2", commits: ["feature"] });

		await pruneTool(fixture.rt).execute("t1", { dryRun: false });

		assert.equal(calls, 1, "the prune asked the remote more than once");
	} finally {
		finish(fixture);
	}
});

test("two workers of a repository without a default branch cause one call of the remote", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		const empty = join(fixture.dir, "empty.git");
		await git(fixture.dir, ["init", "--bare", "-b", "main", empty]);
		await git(fixture.repo, ["remote", "set-url", "origin", empty]);
		const original = fixture.rt.git;
		let calls = 0;
		fixture.rt.git = async (cwd, args) => {
			if (args[0] === "ls-remote") calls += 1;
			return original(cwd, args);
		};

		await addWorker(fixture, { id: "wz-1", commits: ["feature"] });
		await addWorker(fixture, { id: "wz-2", commits: ["feature"] });

		await pruneTool(fixture.rt).execute("t1", { dryRun: false });

		assert.equal(calls, 1, "the prune asked the remote more than once");
	} finally {
		finish(fixture);
	}
});

test("the prune keeps a worker and the refusal text when the remote gives no answer", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		await git(fixture.repo, ["remote", "remove", "origin"]);
		const job = await addWorker(fixture, { id: "wz-1", commits: ["feature"] });

		const result = await pruneTool(fixture.rt).execute("t1", { dryRun: false });
		const details = result.details;

		assert.equal(itemsOf(details.removed).length, 0);
		const kept = workerOf(details.kept, "wz-1");
		assert.equal(kept.reason, REFUSAL_TEXT);
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the worktree was removed");
		assert.equal(await branchExists(fixture.repo, "omp/worker/wz-1"), true, "the branch was removed");
	} finally {
		finish(fixture);
	}
});

test("the prune keeps a worker when the remote answers without a branch name", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		const empty = join(fixture.dir, "empty.git");
		await git(fixture.dir, ["init", "--bare", "-b", "main", empty]);
		await git(fixture.repo, ["remote", "set-url", "origin", empty]);
		const job = await addWorker(fixture, { id: "wz-1", commits: ["feature"] });

		const result = await pruneTool(fixture.rt).execute("t1", { dryRun: false });
		const details = result.details;

		assert.equal(itemsOf(details.removed).length, 0);
		const kept = workerOf(details.kept, "wz-1");
		assert.equal(kept.reason, REFUSAL_TEXT);
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the worktree was removed");
		assert.equal(await branchExists(fixture.repo, "omp/worker/wz-1"), true, "the branch was removed");
	} finally {
		finish(fixture);
	}
});

test("the prune keeps a worker whose branch holds a patch that the target lacks", async () => {
	const fixture = await pruneFixture({ defaultBranch: false });
	try {
		const job = await addWorker(fixture, { id: "wz-1", commits: ["feature"] });

		const result = await pruneTool(fixture.rt).execute("t1", { dryRun: false });
		const details = result.details;

		assert.equal(itemsOf(details.removed).length, 0);
		const kept = workerOf(details.kept, "wz-1");
		assert.match(kept.reason, /not in origin\/main/);
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the worktree was removed");
		assert.equal(await branchExists(fixture.repo, "omp/worker/wz-1"), true, "the branch was removed");
	} finally {
		finish(fixture);
	}
});

/**
 * Cleanup and prune when the start folder of a worktree is gone.
 *
 * A worker can spawn from the worktree of another worker. When that first
 * worktree is removed, `worktreeOrigin` points at a missing or empty folder.
 * Cleanup and prune still resolve the main repository from the live worktree.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { type RunFn, run } from "../extensions/lib/process.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerCleanupTool } from "../extensions/worker-tools/cleanup.ts";
import type { ToolDeps } from "../extensions/worker-tools/kit.ts";
import { registerPruneTool } from "../extensions/worker-tools/prune.ts";

const DAY = 24 * 60 * 60 * 1000;

interface Fixture {
	rt: WorkerRuntime;
	dir: string;
	stateDir: string;
	repo: string;
	now: number;
}

interface FakeTool {
	execute: (
		id: string,
		params: Record<string, unknown>,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

function fakeZod(): never {
	const chain = {
		optional: () => chain,
		describe: () => chain,
	};
	return { string: () => chain, number: () => chain, boolean: () => chain, object: () => chain } as never;
}

function toolOf(rt: WorkerRuntime, register: (deps: ToolDeps) => void, name: string): FakeTool {
	const tools = new Map<string, FakeTool>();
	register({
		pi: {
			zod: fakeZod(),
			registerTool: (tool: FakeTool) => tools.set(name, tool),
		} as never,
		rt,
		deliver: () => undefined,
	});
	const tool = tools.get(name);
	assert.ok(tool, `the ${name} tool was not registered`);
	return tool;
}

async function git(cwd: string, args: string[]): Promise<string> {
	const result = await run("git", args, cwd);
	if (result.code !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
	}
	return result.stdout;
}

async function repoFixture(): Promise<Fixture> {
	const dir = mkdtempSync(join(tmpdir(), "wt-origin-gone-"));
	const stateDir = join(dir, "state");
	const origin = join(dir, "origin.git");
	const repo = join(dir, "repo");
	mkdirSync(stateDir, { recursive: true });
	await git(dir, ["init", "--bare", "-b", "main", origin]);
	await git(dir, ["init", "-b", "main", repo]);
	await git(repo, ["config", "user.name", "Test"]);
	await git(repo, ["config", "user.email", "test@example.com"]);
	writeFileSync(join(repo, "README.md"), "# repo\n", "utf8");
	await git(repo, ["add", "-A"]);
	await git(repo, ["commit", "-m", "init"]);
	await git(repo, ["remote", "add", "origin", origin]);
	await git(repo, ["push", "-u", "origin", "main"]);
	await git(repo, ["remote", "set-head", "origin", "main"]);

	const exec: RunFn = async (bin, args, cwd, env) => {
		if (bin === "herdr") {
			return { code: 0, stdout: JSON.stringify({ result: { panes: [] } }), stderr: "" };
		}
		return run(bin, args, cwd, env);
	};
	const rt = createRuntime(exec);
	rt.config.stateDir = stateDir;
	return { rt, dir, stateDir, repo, now: Date.now() };
}

interface NestedWorkerOptions {
	dirty?: boolean;
	commits?: string[];
	recreateEmptyOrigin?: boolean;
}

async function addWorkerFromRemovedWorktree(
	fixture: Fixture,
	options: NestedWorkerOptions = {},
): Promise<{ job: Job; worktreeA: string; worktreeB: string; branchB: string }> {
	const worktreesDir = join(fixture.stateDir, "worktrees");
	mkdirSync(worktreesDir, { recursive: true });

	const worktreeA = join(worktreesDir, "wz-a");
	await git(fixture.repo, ["worktree", "add", "-b", "omp/worker/wz-a", worktreeA, "HEAD"]);

	const id = "wz-b";
	const worktreeB = join(worktreesDir, id);
	const branchB = `omp/worker/${id}`;
	await git(worktreeA, ["worktree", "add", "-b", branchB, worktreeB, "HEAD"]);

	for (const message of options.commits ?? []) {
		writeFileSync(join(worktreeB, `${id}-${message}.txt`), `${id} ${message}\n`, "utf8");
		await git(worktreeB, ["add", "-A"]);
		await git(worktreeB, ["commit", "-m", message]);
	}
	if (options.dirty === true) {
		writeFileSync(join(worktreeB, "uncommitted.txt"), "uncommitted\n", "utf8");
	}

	await git(fixture.repo, ["worktree", "remove", "--force", worktreeA]);
	if (options.recreateEmptyOrigin === true) {
		mkdirSync(worktreeA, { recursive: true });
	}

	const sessionDir = join(fixture.stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "a.jsonl"), "", "utf8");

	const ended = fixture.now - 30 * DAY;
	const job: Job = {
		id,
		label: id,
		task: "task",
		cwd: worktreeA,
		model: null,
		tools: null,
		placement: "split",
		sessionDir,
		sessionFile: join(sessionDir, "a.jsonl"),
		worktreePath: worktreeB,
		worktreeBranch: branchB,
		worktreeOrigin: worktreeA,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(ended),
		status: "completed",
		paneId: "w1:p7",
		runtime: "herdr",
		createdAt: ended,
		finishedAt: ended,
	};
	fixture.rt.jobs.set(id, job);
	return { job, worktreeA, worktreeB, branchB };
}

async function branchListed(repo: string, branch: string): Promise<boolean> {
	const out = await git(repo, ["branch", "--list", branch]);
	return out.trim().length > 0;
}

test("the cleanup removes the worktree and transcript when the origin worktree is gone", async () => {
	const fixture = await repoFixture();
	try {
		const { job, worktreeA, worktreeB, branchB } = await addWorkerFromRemovedWorktree(fixture);
		assert.equal(existsSync(worktreeA), false, "worktree A must be gone before cleanup");

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: job.id,
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(worktreeB), false, "worktree B must be removed");
		assert.equal(existsSync(job.sessionDir), false, "the transcript directory must be removed");
		assert.equal(await branchListed(fixture.repo, branchB), true, "the branch of B must stay");
	} finally {
		fixture.rt.closeDb();
	}
});

test("the cleanup removes the worktree and transcript when the origin folder is empty", async () => {
	const fixture = await repoFixture();
	try {
		const { job, worktreeA, worktreeB, branchB } = await addWorkerFromRemovedWorktree(fixture, {
			recreateEmptyOrigin: true,
		});
		assert.equal(existsSync(worktreeA), true, "the empty origin folder must exist");

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: job.id,
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(worktreeB), false, "worktree B must be removed");
		assert.equal(existsSync(job.sessionDir), false, "the transcript directory must be removed");
		assert.equal(await branchListed(fixture.repo, branchB), true, "the branch of B must stay");
	} finally {
		fixture.rt.closeDb();
	}
});

test("the prune removes the worktree and branch when the origin worktree is gone", async () => {
	const fixture = await repoFixture();
	try {
		const { job, worktreeA, worktreeB, branchB } = await addWorkerFromRemovedWorktree(fixture, {
			commits: ["feature"],
		});
		assert.equal(existsSync(worktreeA), false, "worktree A must be gone before prune");

		const sha = (await git(fixture.repo, ["rev-parse", branchB])).trim();
		await git(fixture.repo, ["cherry-pick", sha]);
		await git(fixture.repo, ["push", "origin", "main"]);

		const result = await toolOf(fixture.rt, registerPruneTool, "wezterm_worker_prune").execute("t1", {
			dryRun: false,
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the prune failed");
		const removed = (result.details.removed ?? []) as { workerId: string }[];
		assert.ok(
			removed.some((entry) => entry.workerId === job.id),
			`the prune did not remove ${job.id}: ${JSON.stringify(result.details)}`,
		);
		assert.equal(existsSync(worktreeB), false, "worktree B must be removed");
		assert.equal(existsSync(job.sessionDir), false, "the transcript directory must be removed");
		assert.equal(await branchListed(fixture.repo, branchB), false, "the branch of B must be deleted");
	} finally {
		fixture.rt.closeDb();
	}
});

test("the cleanup keeps a dirty worktree when the origin worktree is gone", async () => {
	const fixture = await repoFixture();
	try {
		const { job, worktreeA, worktreeB, branchB } = await addWorkerFromRemovedWorktree(fixture, {
			dirty: true,
		});
		assert.equal(existsSync(worktreeA), false, "worktree A must be gone before cleanup");

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: job.id,
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(worktreeB), true, "dirty worktree B must stay");
		assert.equal(existsSync(job.sessionDir), true, "the transcript of a kept worktree must stay");
		assert.equal(await branchListed(fixture.repo, branchB), true, "the branch of B must stay");
	} finally {
		fixture.rt.closeDb();
	}
});

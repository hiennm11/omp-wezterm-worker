/**
 * The transcript of a cleanup.
 *
 * The cleanup removes the worktree of a worker and then its transcript
 * directory. The transcript goes only when no worktree of that worker
 * remains. A cleanup that keeps the worktree keeps the transcript too.
 *
 * The tests use a real repository, a real worktree and a real transcript
 * directory. The pane list of the tests answers, so the cleanup knows the
 * state of the pane of the worker.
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

/** The number of milliseconds of one day. */
const DAY = 24 * 60 * 60 * 1000;

/** The way that the pane list of the tests answers. */
type PaneList = "unreadable" | "empty";

/** The repository, the state directory and the runtime of a test. */
interface Fixture {
	rt: WorkerRuntime;
	dir: string;
	stateDir: string;
	repo: string;
	now: number;
}

/** A tool that the fake host records. */
interface FakeTool {
	execute: (
		id: string,
		params: Record<string, unknown>,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

/** A zod stub that accepts every parameter object. */
function fakeZod(): never {
	const chain = {
		optional: () => chain,
		describe: () => chain,
	};
	return { string: () => chain, number: () => chain, boolean: () => chain, object: () => chain } as never;
}

/** The tool that the extension registers. */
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

/** Run a git command and fail the test when the command fails. */
async function git(cwd: string, args: string[]): Promise<string> {
	const result = await run("git", args, cwd);
	if (result.code !== 0) {
		throw new Error(`git ${args.join(" ")} failed: ${result.stderr || result.stdout}`);
	}
	return result.stdout;
}

/**
 * Build a repository with a bare origin and a clone.
 *
 * The clone holds the ref `refs/remotes/origin/HEAD`, so the prune finds
 * the target branch of the repository. The pane list of the runtime answers
 * in the given way.
 */
async function repoFixture(panes: PaneList): Promise<Fixture> {
	const dir = mkdtempSync(join(tmpdir(), "wt-cleanup-transcript-"));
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
			if (panes === "unreadable") {
				return { code: 1, stdout: "", stderr: "the pane list cannot be read" };
			}
			return { code: 0, stdout: JSON.stringify({ result: { panes: [] } }), stderr: "" };
		}
		return run(bin, args, cwd, env);
	};
	const rt = createRuntime(exec);
	rt.config.stateDir = stateDir;
	return { rt, dir, stateDir, repo, now: Date.now() };
}

/** The values of a worker of the tests. */
interface WorkerOptions {
	/** The id of the worker. */
	id: string;
	/** The pane of the worker. */
	paneId?: string | null;
	/** True when the worker holds no worktree. */
	noWorktree?: boolean;
	/** True when the worktree holds an uncommitted file. */
	dirty?: boolean;
	/** The messages of the commits of the worker. */
	commits?: string[];
}

/** Add a finished worker with a real worktree and a real transcript directory. */
async function addWorker(fixture: Fixture, options: WorkerOptions): Promise<Job> {
	const id = options.id;
	const sessionDir = join(fixture.stateDir, "sessions", id);
	mkdirSync(sessionDir, { recursive: true });
	writeFileSync(join(sessionDir, "a.jsonl"), "", "utf8");

	let worktreePath: string | null = null;
	let worktreeBranch: string | null = null;
	if (options.noWorktree !== true) {
		worktreePath = join(fixture.stateDir, "worktrees", id);
		mkdirSync(join(fixture.stateDir, "worktrees"), { recursive: true });
		await git(fixture.repo, ["worktree", "add", "-b", `omp/worker/${id}`, worktreePath, "HEAD"]);
		for (const message of options.commits ?? []) {
			writeFileSync(join(worktreePath, `${id}-${message}.txt`), `${id} ${message}\n`, "utf8");
			await git(worktreePath, ["add", "-A"]);
			await git(worktreePath, ["commit", "-m", message]);
		}
		if (options.dirty === true) {
			writeFileSync(join(worktreePath, "uncommitted.txt"), "uncommitted\n", "utf8");
		}
		worktreeBranch = `omp/worker/${id}`;
	}

	const ended = fixture.now - 30 * DAY;
	const job: Job = {
		id,
		label: id,
		task: "task",
		cwd: fixture.repo,
		model: null,
		tools: null,
		placement: "split",
		sessionDir,
		sessionFile: join(sessionDir, "a.jsonl"),
		worktreePath,
		worktreeBranch,
		worktreeOrigin: worktreePath === null ? null : fixture.repo,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(ended),
		status: "completed",
		paneId: options.paneId === undefined ? "w1:p7" : options.paneId,
		runtime: "herdr",
		createdAt: ended,
		finishedAt: ended,
	};
	fixture.rt.jobs.set(id, job);
	return job;
}

/** Put the commits of the worker into the target branch. */
async function applyCommits(fixture: Fixture, id: string): Promise<void> {
	const sha = (await git(fixture.repo, ["rev-parse", `omp/worker/${id}`])).trim();
	await git(fixture.repo, ["cherry-pick", sha]);
	await git(fixture.repo, ["push", "origin", "main"]);
}

/** Close the runtime and remove the files of the test. */
function finish(fixture: Fixture): void {
	fixture.rt.closeDb();
}

test("the cleanup keeps the worktree and the transcript when the pane list cannot be read", async () => {
	const fixture = await repoFixture("unreadable");
	try {
		const job = await addWorker(fixture, { id: "wz-1" });

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: "wz-1",
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the cleanup removed the worktree");
		assert.equal(existsSync(job.sessionDir), true, "the cleanup removed the transcript of a kept worktree");
		const notes = result.details.notes as string[];
		assert.ok(
			notes.some((note) => note.startsWith("transcript directory kept")),
			`the notes do not name the kept transcript: ${JSON.stringify(notes)}`,
		);
	} finally {
		finish(fixture);
	}
});

test("the cleanup keeps the transcript when the worktree holds uncommitted changes", async () => {
	const fixture = await repoFixture("empty");
	try {
		const job = await addWorker(fixture, { id: "wz-1", dirty: true });

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: "wz-1",
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the cleanup removed the worktree");
		assert.equal(existsSync(job.sessionDir), true, "the cleanup removed the transcript of a kept worktree");
	} finally {
		finish(fixture);
	}
});

test("the cleanup removes the transcript when the worktree is gone", async () => {
	const fixture = await repoFixture("empty");
	try {
		const job = await addWorker(fixture, { id: "wz-1" });

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: "wz-1",
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(job.worktreePath ?? ""), false, "the worktree is still there");
		assert.equal(existsSync(job.sessionDir), false, "the transcript directory is still there");
	} finally {
		finish(fixture);
	}
});

test("the cleanup removes the transcript of a worker without a worktree", async () => {
	const fixture = await repoFixture("empty");
	try {
		const job = await addWorker(fixture, { id: "wz-1", noWorktree: true });

		const result = await toolOf(fixture.rt, registerCleanupTool, "wezterm_worker_cleanup").execute("t1", {
			workerId: "wz-1",
		});

		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the cleanup failed");
		assert.equal(existsSync(job.sessionDir), false, "the transcript directory is still there");
	} finally {
		finish(fixture);
	}
});

test("the dry run and the real run of the prune agree on a worker with an unreadable pane", async () => {
	const fixture = await repoFixture("unreadable");
	try {
		const job = await addWorker(fixture, { id: "wz-1", commits: ["feature"] });
		await applyCommits(fixture, "wz-1");
		const tool = toolOf(fixture.rt, registerPruneTool, "wezterm_worker_prune");

		const dry = await tool.execute("t1", {});
		const real = await tool.execute("t2", { dryRun: false });

		const dryKept = (dry.details.kept ?? []) as { workerId: string; reason: string }[];
		const realKept = (real.details.kept ?? []) as { workerId: string; reason: string }[];
		assert.equal(
			dryKept.find((entry) => entry.workerId === "wz-1") !== undefined,
			true,
			`the dry run did not keep the worker: ${JSON.stringify(dry.details)}`,
		);
		assert.match(
			dryKept.find((entry) => entry.workerId === "wz-1")?.reason ?? "",
			/pane list cannot be read/,
		);
		assert.equal(
			realKept.find((entry) => entry.workerId === "wz-1") !== undefined,
			true,
			`the real run did not keep the worker: ${JSON.stringify(real.details)}`,
		);
		assert.match(
			realKept.find((entry) => entry.workerId === "wz-1")?.reason ?? "",
			/pane list cannot be read/,
		);
		assert.equal(
			((dry.details.wouldRemove ?? []) as unknown[]).length,
			0,
			"the dry run would remove the worker",
		);
		assert.equal(((real.details.removed ?? []) as unknown[]).length, 0, "the real run removed the worker");
		assert.equal(existsSync(job.worktreePath ?? ""), true, "the real run removed the worktree");
	} finally {
		finish(fixture);
	}
});

/**
 * Keeping the last screen of a pane when a launch fails delivery proof.
 *
 * When the proof of delivery stays absent, the launch reads the last 200 lines
 * of the pane before closing it, writes them to `launch-screen.txt` in the
 * session directory, and names the file in the error without putting screen
 * text in the error.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { isAgyStartupBlock } from "../extensions/lib/agy-startup.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { launchProgram } from "../extensions/lib/pane-launch.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { isClaudeStartupBlock } from "../extensions/lib/spawn-claude.ts";
import { type HerdrFake, herdrFake } from "./herdr-fake.ts";
import { type WeztermFake, weztermFake } from "./wezterm-fake.ts";

const FAST = { intervalMs: 1, attempts: 2 };
const SCREEN_FILE = "launch-screen.txt";

function freshSession(): { dir: string; sessionDir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wt-launch-screen-"));
	const session = join(dir, "session");
	mkdirSync(session, { recursive: true });
	return { dir, sessionDir: session };
}

function herdrJob(sessionDir: string): Job {
	return {
		id: "wz-1",
		label: "test",
		task: "do the work",
		cwd: "/repo",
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
		...freshRunState(0),
		status: "queued",
		paneId: null,
		runtime: "herdr",
	};
}

function weztermJob(sessionDir: string): Job {
	return {
		...herdrJob(sessionDir),
		runtime: "wezterm",
		weztermInstance: { socket: null, processId: null, processStartedAt: null },
	};
}

function herdrRuntime(fake: HerdrFake): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => fake.answer(args);
	rt.paneRuntime = "herdr";
	rt.deliveryBound = FAST;
	return rt;
}

function weztermRuntime(fake: WeztermFake, paneText?: string): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.wezterm = async (args, env) => {
		const res = fake.answer(args, env);
		if (args[0] === "get-text" && res.code === 0 && paneText !== undefined) {
			return { code: 0, stdout: paneText, stderr: "" };
		}
		return res;
	};
	rt.paneRuntime = "wezterm";
	rt.deliveryBound = FAST;
	return rt;
}

test("Herdr saves the last 200 lines before closing the pane and names the file in the error", async () => {
	const { dir, sessionDir } = freshSession();
	const screen = "Error: rate limit exceeded\nWaiting for input";
	const fake = herdrFake({ delivery: "never", sessionDir, paneText: screen });
	const rt = herdrRuntime(fake);
	try {
		const job = herdrJob(sessionDir);
		const failure = await launchProgram(rt, job, "omp", ["--no-title"], undefined, "do the work");
		const expectedFile = join(sessionDir, SCREEN_FILE);
		assert.ok(failure, "expected launch failure");
		assert.ok(existsSync(expectedFile), "expected launch-screen.txt to exist");
		assert.equal(readFileSync(expectedFile, "utf8"), screen);
		assert.ok(failure.includes(expectedFile), `expected error to name ${expectedFile}, got: ${failure}`);
		assert.ok(!failure.includes("rate limit exceeded"), "screen text must not enter the error text");
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);

		const readIdx = fake.calls.findIndex((c) => c[0] === "pane" && c[1] === "read");
		const closeIdx = fake.calls.findIndex((c) => c[0] === "pane" && c[1] === "close");
		assert.ok(readIdx !== -1, "expected a pane read call");
		assert.ok(closeIdx !== -1, "expected a pane close call");
		assert.ok(readIdx < closeIdx, "pane read must run before pane close");
		assert.deepEqual(fake.calls[readIdx].slice(-2), ["--lines", "200"]);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("WezTerm saves the last screen before closing the pane and names the file in the error", async () => {
	const { dir, sessionDir } = freshSession();
	const screen = "Boot failed: missing binary\nPress any key";
	const fake = weztermFake();
	const rt = weztermRuntime(fake, screen);
	try {
		const job = weztermJob(sessionDir);
		const failure = await launchProgram(
			rt,
			job,
			"omp",
			["--no-title"],
			undefined,
			"do the work",
			undefined,
			() => false,
		);
		const expectedFile = join(sessionDir, SCREEN_FILE);
		assert.ok(failure, "expected launch failure");
		assert.ok(existsSync(expectedFile), "expected launch-screen.txt to exist");
		assert.equal(readFileSync(expectedFile, "utf8"), screen);
		assert.ok(failure.includes(expectedFile), `expected error to name ${expectedFile}, got: ${failure}`);
		assert.ok(!failure.includes("Boot failed"), "screen text must not enter the error text");
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);

		const readIdx = fake.calls.findIndex((c) => c[0] === "get-text");
		const closeIdx = fake.calls.findIndex((c) => c[0] === "kill-pane");
		assert.ok(readIdx !== -1, "expected a get-text call");
		assert.ok(closeIdx !== -1, "expected a kill-pane call");
		assert.ok(readIdx < closeIdx, "pane read must run before pane close");
		/* Without a start line, WezTerm returns the visible screen only. */
		assert.deepEqual(fake.calls[readIdx].slice(-2), ["--start-line", "-200"]);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a screen containing agent_not_ready does not make the launch a startup block", async () => {
	const { dir, sessionDir } = freshSession();
	const screen = "previous log: agent_not_ready\ndoes not accept an instruction yet";
	const fake = herdrFake({ delivery: "never", sessionDir, paneText: screen });
	const rt = herdrRuntime(fake);
	try {
		const job = herdrJob(sessionDir);
		const failure = await launchProgram(rt, job, "omp", ["--no-title"], undefined, "do the work");
		assert.ok(failure, "expected launch failure");
		assert.equal(isAgyStartupBlock(failure), false, `must not match agy startup block: ${failure}`);
		assert.equal(isClaudeStartupBlock(failure), false, `must not match claude startup block: ${failure}`);
		const expectedFile = join(sessionDir, SCREEN_FILE);
		assert.equal(readFileSync(expectedFile, "utf8"), screen);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a failed pane read keeps the original error and still closes the pane on Herdr", async () => {
	const { dir, sessionDir } = freshSession();
	const fake = herdrFake({ delivery: "never", sessionDir, failPaneRead: true });
	const rt = herdrRuntime(fake);
	try {
		const job = herdrJob(sessionDir);
		const failure = await launchProgram(rt, job, "omp", ["--no-title"], undefined, "do the work");
		assert.equal(failure, "The task was not delivered to the worker in pane w1:p100.");
		assert.equal(existsSync(join(sessionDir, SCREEN_FILE)), false);
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a failed pane read keeps the original error and still closes the pane on WezTerm", async () => {
	const { dir, sessionDir } = freshSession();
	const fake = weztermFake({ failGetText: true });
	const rt = weztermRuntime(fake);
	/* A failed read can still print text. That text is not the screen. */
	const wezterm = rt.wezterm;
	rt.wezterm = async (args, env) => {
		const res = await wezterm(args, env);
		return args[0] === "get-text" ? { ...res, stdout: "half a screen" } : res;
	};
	try {
		const job = weztermJob(sessionDir);
		const failure = await launchProgram(
			rt,
			job,
			"omp",
			["--no-title"],
			undefined,
			"do the work",
			undefined,
			() => false,
		);
		assert.equal(failure, "The task was not delivered to the worker in pane 100.");
		assert.equal(existsSync(join(sessionDir, SCREEN_FILE)), false);
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an empty screen leaves no file and keeps the original error", async () => {
	const { dir, sessionDir } = freshSession();
	const fake = herdrFake({ delivery: "never", sessionDir, paneText: "   \n  \n" });
	const rt = herdrRuntime(fake);
	try {
		const job = herdrJob(sessionDir);
		const failure = await launchProgram(rt, job, "omp", ["--no-title"], undefined, "do the work");
		assert.equal(failure, "The task was not delivered to the worker in pane w1:p100.");
		assert.equal(existsSync(join(sessionDir, SCREEN_FILE)), false);
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a failed write keeps the original error and still closes the pane", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-launch-screen-bad-"));
	const notADir = join(dir, "blocker");
	writeFileSync(notADir, "occupied", "utf8");
	const fake = herdrFake({ delivery: "never", sessionDir: notADir, paneText: "some screen output" });
	const rt = herdrRuntime(fake);
	try {
		const job = herdrJob(notADir);
		const failure = await launchProgram(
			rt,
			job,
			"omp",
			["--no-title"],
			undefined,
			"do the work",
			() => false,
		);
		assert.equal(failure, "The task was not delivered to the worker in pane w1:p100.");
		assert.equal(job.paneId, null);
		assert.equal(fake.closed.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

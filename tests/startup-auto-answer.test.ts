/**
 * Automatic startup dialog handling for Claude Code and Antigravity CLI workers.
 *
 * Verifies that launch and resume answer allowed trust and add-directory dialogs,
 * wait for the program to be ready, send the task, bound key attempts, refuse
 * unsafe folders or unallowed dialogs, deliver pending tasks for agy after an
 * unblock, and report the correct backend name on `startup_blocked`.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { createGroup } from "../extensions/lib/groups.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { resumeAgyWorker } from "../extensions/lib/resume-agy.ts";
import { resumeClaudeWorker } from "../extensions/lib/resume-claude.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { spawnClaudeWorker } from "../extensions/lib/spawn-claude.ts";
import { registerStatusTool } from "../extensions/worker-tools/status.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";
import { reportPromptSubmit } from "./delivery-helpers.ts";
import { type HerdrFake, herdrFake } from "./herdr-fake.ts";

const CLAUDE_TRUST_NO =
	"Accessing workspace:\nD:\\repos\\demo\nQuick safety check: Is this a project you created or one you trust?\n" +
	"❯ No, exit\n  Yes, I trust this folder and its repository\nenter to confirm · esc to cancel";
const CLAUDE_TRUST_YES = CLAUDE_TRUST_NO.replace(
	"❯ No, exit\n  Yes, I trust this folder and its repository",
	"  No, exit\n❯ Yes, I trust this folder and its repository",
);
const CLAUDE_ADD_NO =
	"Adding a new directory:\nC:\\Users\\Admin\\.omp\\agent\\wezterm-workers\\sessions\\wz-1\n" +
	"❯ No, start without it\n  Yes, add it";
const CLAUDE_ADD_YES = CLAUDE_ADD_NO.replace(
	"❯ No, start without it\n  Yes, add it",
	"  No, start without it\n❯ Yes, add it",
);
const CLAUDE_HOME_ROW =
	"Accessing workspace:\nC:\\Users\\Admin\\sub\nQuick safety check: Is this a project you created or one you trust?\n" +
	"❯ No, exit\n  Yes, I trust this repository and my home folder";
const AGY_TRUST =
	"Accessing workspace:\nC:\\temp\\repo\nDo you trust the contents of this project?\n" +
	"> Yes, I trust this folder\n  No, exit\n↑/↓ Navigate · enter Confirm";
const AGY_COMPOSER = "> Accept-edits mode: file edits auto-approved (shift+tab to cycle)\n? for shortcuts";

function claudeRuntime(dir: string, fake: HerdrFake, onKey?: (key: string) => void): WorkerRuntime {
	const rt = createRuntime(async (_bin, args) => {
		if (args.join(" ").includes("Win32_Process")) return { code: 0, stdout: "0", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.herdr = async (args) => {
		const res = fake.answer(args);
		if (args[0] === "pane" && args[1] === "send-keys") onKey?.(args[3] ?? "");
		if (args[0] === "agent" && args[1] === "prompt" && res.code === 0) {
			reportPromptSubmit(rt, args[3] ?? "");
		}
		return res;
	};
	rt.paneRuntime = "herdr";
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 20 };
	return rt;
}

test("Claude spawn answers trust and add-directory dialogs after agent_not_ready and sends the task", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-auto-"));
	let stage = 0;
	const screens = [CLAUDE_TRUST_NO, CLAUDE_TRUST_YES, CLAUDE_ADD_NO, CLAUDE_ADD_YES, "bypass permissions on"];
	const fake = herdrFake({ agentNotReady: true, paneText: screens[0] });
	const keys: string[] = [];
	const rt = claudeRuntime(dir, fake, (key) => {
		keys.push(key);
		if (stage === 0 && key === "down") stage = 1;
		else if (stage === 1 && key === "enter") stage = 2;
		else if (stage === 2 && key === "down") stage = 3;
		else if (stage === 3 && key === "enter") stage = 4;
		fake.setPaneText(screens[stage]);
	});
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-auto-1",
			task: "Reply OK.",
			cwd: dir,
			sessionId: "11111111-1111-4111-8111-111111111111",
		});
		assert.equal(job.status, "running", job.error ?? "spawn failed");
		assert.equal(job.error, null, `expected clean start, got: ${job.error}`);
		assert.deepEqual(keys, ["down", "enter", "down", "enter"]);
		assert.equal(fake.prompts.length, 1, "task prompt was not sent after answering dialogs");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Claude spawn refuses to answer in home folder or on a home-folder trust row", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-refuse-"));
	const fakeHome = herdrFake({ agentNotReady: true, paneText: CLAUDE_TRUST_NO });
	const rtHome = claudeRuntime(dir, fakeHome);
	rtHome.deliveryBound = { intervalMs: 5, attempts: 3 };
	const fakeRow = herdrFake({ agentNotReady: true, paneText: CLAUDE_HOME_ROW });
	const rtRow = claudeRuntime(dir, fakeRow);
	rtRow.deliveryBound = { intervalMs: 5, attempts: 3 };
	try {
		const homeJob = await spawnClaudeWorker(rtHome, {
			jobId: "wz-claude-home",
			task: "Reply OK.",
			cwd: homedir(),
			sessionId: "22222222-2222-4222-8222-222222222222",
		});
		assert.equal(homeJob.status, "running");
		assert.notEqual(homeJob.error, null);
		assert.equal(
			fakeHome.calls.filter((c) => c[0] === "pane" && c[1] === "send-keys").length,
			0,
			"extension sent a key for the home folder",
		);
		assert.equal(fakeHome.prompts.length, 0);

		const rowJob = await spawnClaudeWorker(rtRow, {
			jobId: "wz-claude-homerow",
			task: "Reply OK.",
			cwd: dir,
			sessionId: "33333333-3333-4333-8333-333333333333",
		});
		assert.equal(rowJob.status, "running");
		assert.notEqual(rowJob.error, null);
		assert.equal(
			fakeRow.calls.filter((c) => c[0] === "pane" && c[1] === "send-keys").length,
			0,
			"extension sent a key for a home-folder trust row",
		);
	} finally {
		for (const bridge of rtHome.bridges.values()) await bridge.close();
		for (const bridge of rtRow.bridges.values()) await bridge.close();
		rtHome.closeDb();
		rtRow.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Claude spawn bounds the number of startup dialog key attempts", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-bound-"));
	const fake = herdrFake({ paneText: CLAUDE_TRUST_NO });
	const keys: string[] = [];
	const rt = claudeRuntime(dir, fake, (key) => keys.push(key));
	rt.deliveryBound = { intervalMs: 2, attempts: 30 };
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-bounded",
			task: "Reply OK.",
			cwd: dir,
			sessionId: "44444444-4444-4444-8444-444444444444",
		});
		assert.equal(job.status, "running");
		assert.notEqual(job.error, null);
		assert.ok(keys.length > 0 && keys.length <= 12, `expected bounded attempts (1..12), got ${keys.length}`);
		assert.equal(fake.prompts.length, 0);
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("Claude resume answers the trust dialog before sending the follow-up message", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-resume-trust-"));
	let stage = 0;
	const screens = [CLAUDE_TRUST_NO, CLAUDE_TRUST_YES, "bypass permissions on"];
	const fake = herdrFake({ agentNotReady: true, paneText: screens[0] });
	const keys: string[] = [];
	const rt = claudeRuntime(dir, fake, (key) => {
		keys.push(key);
		if (stage === 0 && key === "down") stage = 1;
		else if (stage === 1 && key === "enter") stage = 2;
		fake.setPaneText(screens[stage]);
	});
	try {
		const sessionDir = join(dir, "sessions", "wz-src");
		mkdirSync(sessionDir, { recursive: true });
		createGroup(rt.openDb(), "grp-wz-src", sessionDir, Date.now());
		const source: Job = {
			id: "wz-src",
			label: "src",
			task: "old task",
			cwd: dir,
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
			backend: "claude",
			nativeSessionId: "55555555-5555-4555-8555-555555555555",
			runtime: "herdr",
			...freshRunState(Date.now()),
			status: "completed",
			paneId: null,
		};
		const resumed = await resumeClaudeWorker(rt, {
			jobId: "wz-resumed",
			source,
			sessionId: "55555555-5555-4555-8555-555555555555",
			message: "Continue the task.",
		});
		assert.equal(resumed.status, "running", resumed.error ?? "resume failed");
		assert.equal(resumed.error, null, `expected clean resume, got: ${resumed.error}`);
		assert.deepEqual(keys.slice(0, 2), ["down", "enter"]);
		assert.equal(fake.prompts.length, 1, "follow-up message was not sent after answering dialog");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("agy monitor delivers pending task when the composer appears after a manual trust answer", async () => {
	const fixture = agyFixture(undefined, { agentNotReady: true, paneText: AGY_TRUST });
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-manual-answer",
			task: TASK,
			cwd: homedir(),
		});
		assert.equal(job.status, "running");
		assert.equal(fixture.prompts.length, 0, "task was sent while agy trust dialog was open");

		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		assert.equal(pendingEvents(fixture.rt.openDb()).length, 1);

		/* Status names Antigravity CLI, not Claude Code. */
		const tools = new Map<
			string,
			{ execute: (id: string, p: Record<string, unknown>) => Promise<{ content: { text: string }[] }> }
		>();
		const chain = { optional: () => chain, describe: () => chain };
		registerStatusTool({
			pi: {
				zod: { string: () => chain, number: () => chain, object: () => chain },
				registerTool: (t: {
					execute: (id: string, p: Record<string, unknown>) => Promise<{ content: { text: string }[] }>;
				}) => tools.set("status", t),
			} as never,
			rt: fixture.rt,
			deliver: () => undefined,
		});
		const statusOut = await tools.get("status")?.execute("s1", {});
		const statusText = statusOut?.content[0]?.text ?? "";
		assert.match(statusText, /Antigravity CLI/);
		assert.doesNotMatch(statusText, /Claude Code/);

		/* Person presses Enter in the pane; composer becomes ready. */
		fixture.setPaneText(AGY_COMPOSER);
		const origHerdr = fixture.rt.herdr;
		fixture.rt.herdr = async (args, env) => {
			const res = await origHerdr(args, env);
			if (args[0] === "agent" && args[1] === "prompt" && res.code === 0) {
				const bridge = fixture.rt.bridges.get(job.id);
				bridge?.observations.push({
					backend: "agy",
					runId: job.id,
					sessionId: null,
					source: "agy.sessionstart",
					payload: { event: "SessionStart", lastUserInput: args[3] ?? "" },
				});
				const state = fixture.rt.agyStates.get(job.id);
				if (state) state.sessionStarted = true;
			}
			return res;
		};
		fixture.tick();
		await new Promise((r) => setTimeout(r, 50));
		assert.equal(fixture.prompts.length, 1, "pending task was not sent once agy composer became ready");
		assert.equal(job.error, null, "startup block error did not clear after task delivery");

		fixture.tick();
		await flush();
		assert.equal(pendingEvents(fixture.rt.openDb()).length, 0, "startup_blocked did not resolve");
	} finally {
		await fixture.cleanup();
	}
});

test("agy resume in a normal folder trusts cwd in settings", async () => {
	const fixture = agyFixture();
	try {
		const source = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-res-src",
			task: TASK,
			cwd: fixture.dir,
			isolated: false,
		});
		assert.equal(source.status, "running", source.error ?? "spawn failed");
		source.status = "completed";
		source.paneId = null;
		const resumed = await resumeAgyWorker(fixture.rt, {
			jobId: "wz-agy-res-2",
			source,
			conversationId: "fake-conversation",
			message: "Continue now.",
		});
		assert.equal(resumed.status, "running", resumed.error ?? "resume failed");
		const argv = fixture.argvs()[1];
		const settingsIdx = argv.indexOf("--settings");
		assert.ok(settingsIdx >= 0);
		const parsed = JSON.parse(readFileSync(argv[settingsIdx + 1], "utf8")) as {
			trustedWorkspaces?: string[];
		};
		assert.deepEqual(parsed.trustedWorkspaces, [fixture.dir]);
	} finally {
		await fixture.cleanup();
	}
});

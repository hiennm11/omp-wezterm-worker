/**
 * The startup block of a Claude Code worker during spawn.
 *
 * A Claude Code session in an untrusted folder shows its trust dialog. The
 * dialog blocks the composer, so `awaitReady` stops with "does not accept an
 * instruction yet" or `herdr agent start` refuses with `agent_not_ready`.
 * The spawn keeps the pane and keeps the job running, so the person can
 * answer the dialog and the monitor can raise the `startup_blocked` event.
 *
 * A start that fails for another reason still closes the pane and fails.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { promptSubmitted } from "../extensions/lib/claude-bridge.ts";
import { claudeTaskPrompt } from "../extensions/lib/claude-session.ts";
import { pendingEvents } from "../extensions/lib/events.ts";
import { monitorNativeJob } from "../extensions/lib/monitor.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnClaudeWorker } from "../extensions/lib/spawn-claude.ts";
import { STARTUP_BLOCK_MS } from "../extensions/lib/startup-block.ts";
import { reportPromptSubmit } from "./delivery-helpers.ts";
import { type HerdrFake, herdrFake } from "./herdr-fake.ts";

const TRUST_DIALOG =
	"Is this a directory you created or one you trust?\n1. No, exit\n2. Yes, I trust this folder";

/** A runtime whose Herdr answers with the fake and whose polls run on demand. */
function claudeRuntime(dir: string, fake: HerdrFake): { rt: WorkerRuntime; tick: () => void } {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => {
		const res = fake.answer(args);
		if (args[0] === "agent" && args[1] === "prompt" && res.code === 0) {
			reportPromptSubmit(rt, args[3] ?? "");
		}
		return res;
	};
	rt.paneRuntime = "herdr";
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 2 };
	let tick: () => void = () => {};
	rt.timers = {
		setInterval: (fn) => {
			tick = fn;
			return { fake: true } as unknown as NodeJS.Timeout;
		},
	};
	return { rt, tick: () => tick() };
}

/** Advance `Date.now` by a fixed offset until restored. */
function fakeClock(): { advance: (ms: number) => void; restore: () => void } {
	const realNow = Date.now;
	let offset = 0;
	Date.now = () => realNow() + offset;
	return {
		advance: (ms: number) => {
			offset += ms;
		},
		restore: () => {
			Date.now = realNow;
		},
	};
}

/** Let the async monitor work settle across several turns. */
async function settle(): Promise<void> {
	for (let i = 0; i < 10; i += 1) {
		const { promise, resolve } = Promise.withResolvers<void>();
		setImmediate(resolve);
		await promise;
	}
}

test("a Claude spawn blocked at the trust question keeps the pane and raises startup_blocked", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-startup-block-"));
	const fake = herdrFake({ paneText: TRUST_DIALOG });
	const { rt, tick } = claudeRuntime(dir, fake);
	const clock = fakeClock();
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-trust-block",
			task: "Reply with the single word OK.",
			cwd: dir,
			sessionId: "11111111-1111-4111-8111-111111111111",
		});
		assert.equal(job.status, "running", job.error ?? "the blocked spawn did not stay running");
		assert.notEqual(job.paneId, null, "the blocked spawn cleared the pane id");
		assert.equal(fake.closed.length, 0, "the blocked spawn closed the pane");
		assert.ok(
			job.paneId !== null && fake.panes.has(job.paneId),
			"the pane of the blocked spawn is no longer open",
		);
		assert.equal(fake.prompts.length, 0, "the blocked spawn sent a prompt to the trust dialog");
		assert.equal(
			fake.calls.some((args) => args[0] === "pane" && args[1] === "send-keys"),
			false,
			"the extension sent keys to the trust dialog",
		);
		assert.match(job.error ?? "", /does not accept an instruction yet/);
		assert.ok(rt.bridges.has(job.id), "the bridge of the blocked spawn was closed");
		assert.ok(rt.claudeStates.has(job.id), "the state of the blocked spawn was removed");

		clock.advance(STARTUP_BLOCK_MS + 1000);
		monitorNativeJob(rt, job, () => undefined);
		tick();
		await settle();

		const events = pendingEvents(rt.openDb());
		assert.equal(events.length, 1, "the monitor raised no startup_blocked event");
		assert.equal(events[0]?.condition, "startup_blocked");
		assert.equal(events[0]?.runId, job.id);
		assert.equal(JSON.parse(events[0]?.payload ?? "{}").reason, "trust_dialog");
	} finally {
		clock.restore();
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a Claude spawn refused with agent_not_ready keeps the pane and raises startup_blocked", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-agent-not-ready-"));
	const fake = herdrFake({ agentNotReady: true, paneText: TRUST_DIALOG });
	const { rt, tick } = claudeRuntime(dir, fake);
	const clock = fakeClock();
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-not-ready",
			task: "Reply with the single word OK.",
			cwd: dir,
			sessionId: "22222222-2222-4222-8222-222222222222",
		});
		assert.equal(job.status, "running", job.error ?? "the blocked spawn did not stay running");
		assert.notEqual(job.paneId, null, "the blocked spawn cleared the pane id");
		assert.equal(fake.closed.length, 0, "the blocked spawn closed the pane");
		assert.match(job.error ?? "", /agent_not_ready/);

		clock.advance(STARTUP_BLOCK_MS + 1000);
		monitorNativeJob(rt, job, () => undefined);
		tick();
		await settle();

		const events = pendingEvents(rt.openDb());
		assert.equal(events.length, 1, "the monitor raised no startup_blocked event");
		assert.equal(events[0]?.condition, "startup_blocked");
		assert.equal(events[0]?.runId, job.id);
	} finally {
		clock.restore();
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a Claude spawn that fails for another reason closes the pane and fails", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-other-fail-"));
	const fake = herdrFake({ failAgentStart: true });
	const { rt } = claudeRuntime(dir, fake);
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-other-fail",
			task: "Reply with the single word OK.",
			cwd: dir,
			sessionId: "33333333-3333-4333-8333-333333333333",
		});
		assert.equal(job.status, "failed", "a non-block start failure did not fail the job");
		assert.equal(job.paneId, null, "a non-block start failure kept the pane id");
		assert.equal(fake.closed.length, 1, "a non-block start failure did not close the pane");
		assert.equal(rt.bridges.size, 0, "a non-block start failure left the bridge open");
		assert.equal(rt.claudeStates.size, 0, "a non-block start failure left the state behind");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a blocked Claude spawn delivers the task prompt once after the composer becomes ready", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-claude-delayed-delivery-"));
	const fake = herdrFake({ paneText: TRUST_DIALOG });
	const { rt, tick } = claudeRuntime(dir, fake);
	try {
		const job = await spawnClaudeWorker(rt, {
			jobId: "wz-claude-delayed-delivery",
			task: "Reply with the single word OK.",
			cwd: dir,
			sessionId: "44444444-4444-4444-8444-444444444444",
		});
		assert.equal(job.status, "running", job.error ?? "the blocked spawn did not stay running");
		assert.notEqual(job.paneId, null, "the blocked spawn cleared the pane id");
		assert.equal(fake.prompts.length, 0, "the blocked spawn sent a prompt before the composer was ready");

		monitorNativeJob(rt, job, () => undefined);

		/* While the trust dialog is still up, polling sends nothing. */
		tick();
		await settle();
		assert.equal(fake.prompts.length, 0, "a poll sent the prompt while the trust dialog was still up");

		/* The person answers the trust question and the composer becomes ready. */
		fake.setPaneText("bypass permissions on");
		tick();
		await settle();

		const expectedPrompt = claudeTaskPrompt(join(job.sessionDir, ".claude-task.md"));
		const bridge = rt.bridges.get(job.id);
		assert.ok(bridge, "the bridge of the worker is missing");
		assert.equal(fake.prompts.length, 1, "the task prompt was not delivered after the composer became ready");
		assert.equal(
			promptSubmitted(bridge.observations, expectedPrompt),
			true,
			"the bridge did not observe the task prompt as submitted",
		);
		assert.equal(job.error, null, "the startup block error was not cleared after delivery");
		assert.equal(
			fake.calls.some((args) => args[0] === "pane" && args[1] === "send-keys"),
			false,
			"the extension sent keys to the pane",
		);

		/* A second poll must not send a second copy of the prompt. */
		tick();
		await settle();
		assert.equal(fake.prompts.length, 1, "a second poll sent a second copy of the task prompt");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

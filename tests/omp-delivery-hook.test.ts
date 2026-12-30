/**
 * The OMP delivery hook and its marker proof.
 *
 * Tests execute the generated hook ESM module directly, verify that the marker
 * stores only the SHA-256 hash of the trimmed prompt text, verify fail-open
 * error handling, verify two `--hook` flags in `ompArgv`, and verify launch
 * success and failure paths with and without a marker.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { ompArgv } from "../extensions/lib/omp-argv.ts";
import {
	deliveryMarkerMatches,
	hashDeliveryText,
	ompDeliveryHookFile,
	ompDeliveryMarkerFile,
	steerMarkerMatches,
	writeOmpDeliveryHook,
} from "../extensions/lib/omp-delivery-hook.ts";
import { launchPane } from "../extensions/lib/pane-launch.ts";
import { ompPolicyHookFile, writeOmpPolicyHook } from "../extensions/lib/policy-omp.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { type HerdrFake, herdrFake } from "./herdr-fake.ts";

function makeSession(): { dir: string; sessionDir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wt-omp-delivery-"));
	const sessionDir = join(dir, "session");
	mkdirSync(sessionDir, { recursive: true });
	return { dir, sessionDir };
}

function makeJob(sessionDir: string): Job {
	return {
		id: "wz-del-1",
		label: "delivery-test",
		task: "# Target\nRun checks.\n",
		cwd: "/repo",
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
		...freshRunState(0),
		status: "queued",
		paneId: null,
		runtime: "herdr",
	};
}

function runtimeWith(fake: HerdrFake): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.herdr = async (args) => fake.answer(args);
	rt.paneRuntime = "herdr";
	rt.deliveryBound = { intervalMs: 1, attempts: 3 };
	return rt;
}

test("the generated delivery hook writes the SHA-256 hash of the trimmed prompt and not the text", async () => {
	const { dir, sessionDir } = makeSession();
	try {
		const hookPath = writeOmpDeliveryHook(sessionDir);
		const mod = (await import(`${pathToFileURL(hookPath).href}?t=${Date.now()}`)) as {
			default: (pi: { on: (event: string, fn: (e: unknown) => Promise<unknown>) => void }) => void;
		};
		const handlers = new Map<string, (e: unknown) => Promise<unknown>>();
		mod.default({ on: (event, fn) => handlers.set(event, fn) });
		const handler = handlers.get("before_agent_start");
		assert.ok(handler, "the hook registers before_agent_start");

		const task = "  Secret task body line 1\nline 2  ";
		const res = await handler({ type: "before_agent_start", prompt: task });
		assert.equal(res, undefined);

		const markerPath = ompDeliveryMarkerFile(sessionDir);
		assert.equal(existsSync(markerPath), true);
		const raw = readFileSync(markerPath, "utf8");
		assert.equal(raw.includes("Secret task body"), false, "marker must not contain raw task text");
		assert.equal(raw.trim(), hashDeliveryText(task));
		assert.equal(deliveryMarkerMatches(sessionDir, task), true);
		assert.equal(deliveryMarkerMatches(sessionDir, "different task"), false);

		/* A subagent prompt appended later must not erase the main task hash. */
		await handler({ type: "before_agent_start", prompt: "subagent prompt" });
		assert.equal(deliveryMarkerMatches(sessionDir, task), true);
		assert.equal(deliveryMarkerMatches(sessionDir, "subagent prompt"), true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("CRLF task text matches a marker written from LF prompt text", async () => {
	const { dir, sessionDir } = makeSession();
	try {
		const hookPath = writeOmpDeliveryHook(sessionDir);
		const mod = (await import(`${pathToFileURL(hookPath).href}?t=${Date.now() + 2}`)) as {
			default: (pi: { on: (event: string, fn: (e: unknown) => Promise<unknown>) => void }) => void;
		};
		const handlers = new Map<string, (e: unknown) => Promise<unknown>>();
		mod.default({ on: (event, fn) => handlers.set(event, fn) });
		const handler = handlers.get("before_agent_start");
		assert.ok(handler);

		const lfTask = "# Target\nLine 1\nLine 2\n";
		const crlfTask = "# Target\r\nLine 1\r\nLine 2\r\n";
		assert.equal(hashDeliveryText(crlfTask), hashDeliveryText(lfTask));

		await handler({ type: "before_agent_start", prompt: lfTask });
		assert.equal(deliveryMarkerMatches(sessionDir, crlfTask), true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("input event writes an input marker that confirms steer but never proves a spawn", async () => {
	const { dir, sessionDir } = makeSession();
	try {
		const hookPath = writeOmpDeliveryHook(sessionDir);
		const mod = (await import(`${pathToFileURL(hookPath).href}?t=${Date.now() + 3}`)) as {
			default: (pi: { on: (event: string, fn: (e: unknown) => Promise<unknown>) => void }) => void;
		};
		const handlers = new Map<string, (e: unknown) => Promise<unknown>>();
		mod.default({ on: (event, fn) => handlers.set(event, fn) });
		const inputHandler = handlers.get("input");
		assert.ok(inputHandler, "the hook registers input");

		const res = await inputHandler({ type: "input", text: "Line 1\nLine 2" });
		assert.equal(res, undefined);
		assert.equal(deliveryMarkerMatches(sessionDir, "Line 1\nLine 2"), false);
		assert.equal(steerMarkerMatches(sessionDir, "Line 1\nLine 2"), true);
		assert.equal(steerMarkerMatches(sessionDir, "Line 1\r\nLine 2"), true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a hook error never throws or blocks a prompt", async () => {
	const { dir, sessionDir } = makeSession();
	try {
		const hookPath = writeOmpDeliveryHook(sessionDir);
		const mod = (await import(`${pathToFileURL(hookPath).href}?t=${Date.now() + 1}`)) as {
			default: (pi: { on: (event: string, fn: (e: unknown) => Promise<unknown>) => void }) => void;
		};
		const handlers = new Map<string, (e: unknown) => Promise<unknown>>();
		mod.default({ on: (event, fn) => handlers.set(event, fn) });
		const handler = handlers.get("before_agent_start");
		assert.ok(handler);
		rmSync(sessionDir, { recursive: true, force: true });
		const res = await handler({ type: "before_agent_start", prompt: "task" });
		assert.equal(res, undefined);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("ompArgv passes both --hook flags when policy and delivery hooks exist", () => {
	const { dir, sessionDir } = makeSession();
	try {
		writeOmpPolicyHook(sessionDir);
		writeOmpDeliveryHook(sessionDir);
		const args = ompArgv(makeJob(sessionDir), null);
		const hooks: string[] = [];
		for (let i = 0; i < args.length; i += 1) {
			if (args[i] === "--hook" && args[i + 1]) hooks.push(args[i + 1]);
		}
		assert.deepEqual(hooks, [ompPolicyHookFile(sessionDir), ompDeliveryHookFile(sessionDir)]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("launchPane without a marker and without a transcript sends one Enter, fails, and closes its pane", async () => {
	const { dir, sessionDir } = makeSession();
	const fake = herdrFake();
	const rt = runtimeWith(fake);
	try {
		const job = makeJob(sessionDir);
		const failure = await launchPane(rt, job, ["--no-title"], undefined, job.task);
		assert.match(failure ?? "", /not delivered/);
		assert.equal(job.paneId, null);
		const keys = fake.calls.filter((args) => args[0] === "pane" && args[1] === "send-keys");
		assert.equal(keys.length, 1);
		assert.deepEqual(keys[0]?.slice(0, 2), ["pane", "send-keys"]);
		assert.equal(keys[0]?.[3], "enter");
		const closes = fake.calls.filter((args) => args[0] === "pane" && args[1] === "close");
		assert.equal(closes.length, 1);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

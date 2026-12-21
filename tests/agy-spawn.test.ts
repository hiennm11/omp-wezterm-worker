/**
 * The launch of an Antigravity CLI worker.
 *
 * A spawn that names the backend `agy` starts a real Antigravity CLI
 * session in a pane. The session loads the hooks and the MCP server of the
 * session directory. The worker holds the contract and takes its task.
 *
 * The tests use a fake of the program. The fake runs the real hook script of
 * the session, so the proof of the delivery goes through the real code path.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import {
	type AgyFakeProcess,
	agyFake,
	envOfHerdrArgs,
	programArgvOf,
	startAgyFake,
	stopAgyFakes,
} from "./agy-fake.ts";
import { herdrFake } from "./herdr-fake.ts";

/* The fake of the program stays alive until the test stops it. */
afterEach(() => {
	stopAgyFakes();
});

import { weztermFake } from "./wezterm-fake.ts";

/** A task that passes the shape check of the extension. */
const TASK = "Read the file baseline.txt.\n\n# Acceptance\n\nThe file holds the text BASELINE.\n";

/**
 * A runtime whose Herdr starts the fake of the program.
 *
 * The fake of the program runs the hook of the session, so the bridge of the
 * extension receives the payload of the hook.
 */
function herdrRuntime(dir: string, bin: string): { rt: WorkerRuntime; started: string[][] } {
	const started: string[][] = [];
	const rt = createRuntime(async (_program, args) => {
		/* The check of the binary runs the program with the flag
		   `--version`. The fake answers that flag with a version. */
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.config.agyBin = bin;
	rt.paneRuntime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 400 };
	const fake = herdrFake();
	/* The fake of the program waits for the text of the task, the way the
	   real program waits for the agent prompt of Herdr. */
	let program: AgyFakeProcess | null = null;
	let paneEnv: Record<string, string> = {};
	rt.herdr = async (args) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
			/* The launch sets the environment of the pane with the flags
			   `--env` of the split. The program of the pane inherits it. */
			paneEnv = envOfHerdrArgs(args);
		}
		if (args[0] === "agent" && args[1] === "start") {
			const argv = programArgvOf(args);
			started.push(argv);
			const fakeProgram = agyFake({ dir: join(dir, "fake") });
			program = startAgyFake(fakeProgram, argv, paneEnv);
			void program.done;
		}
		if (args[0] === "agent" && args[1] === "prompt" && program) {
			/* The agent prompt of Herdr sends the text into the composer
			   of the program. The fake reads it from its input. */
			program.send(args[3] ?? "");
		}
		return fake.answer(args);
	};
	return { rt, started };
}

/** A runtime whose WezTerm answers with the fake. */
function weztermRuntime(dir: string, bin: string): { rt: WorkerRuntime; started: string[][] } {
	const started: string[][] = [];
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = dir;
	rt.config.runtime = "wezterm";
	rt.config.agyBin = bin;
	rt.paneRuntime = "wezterm";
	rt.deliveryBound = { intervalMs: 5, attempts: 400 };
	const fake = weztermFake();
	rt.wezterm = async (args, env) => {
		const dash = args.indexOf("--");
		if (dash >= 0) {
			const argv = args.slice(dash + 1);
			started.push(argv);
			/* WezTerm has no agent prompt, so the task travels in the
			   argv of the program. The fake reads it from the flag
			   `--prompt-interactive`. */
			const program = agyFake({ dir: join(dir, "fake") });
			const running = startAgyFake(program, argv, env ?? {});
			void running.done;
		}
		return fake.answer(args);
	};
	return { rt, started };
}

test("a spawn with the backend agy starts a worker on Herdr", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-herdr-"));
	const { rt, started } = herdrRuntime(dir, "agy");
	try {
		const job = await spawnAgyWorker(rt, {
			jobId: "wz-agy-herdr",
			task: TASK,
			cwd: dir,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.notEqual(job.paneId, null, "the spawn opened no pane");
		assert.equal(job.backend, "agy");
		assert.equal(started.length, 1, "the program did not start");
		assert.ok(started[0].includes("--add-dir"), "the argv holds no --add-dir");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn with the backend agy waits for the hook that proves the delivery", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-proof-"));
	const { rt } = herdrRuntime(dir, "agy");
	try {
		const job = await spawnAgyWorker(rt, {
			jobId: "wz-agy-proof",
			task: TASK,
			cwd: dir,
		});
		const bridge = rt.bridges.get("wz-agy-proof");
		assert.ok(bridge, "the run holds no bridge");
		/* The proof of the delivery is the text of the task in the field
		   `lastUserInput` of a hook that the bridge received. */
		const observed = bridge.observations.filter((observation) => observation.source.startsWith("agy."));
		assert.ok(observed.length > 0, "the bridge received no hook of the session");
		const payload = observed[0].payload as { lastUserInput?: string };
		assert.match(payload.lastUserInput ?? "", /Read the file/);
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn whose hook never arrives fails and closes its pane", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-nohook-"));
	const { rt } = herdrRuntime(dir, "agy");
	/* The program of the pane never runs the hook of the session, so the
	   bridge receives no text of the task. The launch has no proof. */
	rt.herdr = async (args) => {
		if (args[0] === "tab" && args[1] === "create") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { root_pane: { pane_id: "w1:p9", tab_id: "w1:t1" } } }),
				stderr: "",
			};
		}
		if (args[0] === "pane" && args[1] === "close") return { code: 0, stdout: "", stderr: "" };
		if (args[0] === "pane" && args[1] === "list") {
			return {
				code: 0,
				stdout: JSON.stringify({ result: { panes: [{ pane_id: "w1:p9", tab_id: "w1:t1" }] } }),
				stderr: "",
			};
		}
		if (args[0] === "agent" && args[1] === "start") return { code: 0, stdout: "{}", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};
	try {
		const job = await spawnAgyWorker(rt, { jobId: "wz-agy-nohook", task: TASK, cwd: dir });
		assert.equal(job.status, "failed");
		assert.match(job.error ?? "", /was not delivered/);
		assert.equal(job.paneId, null, "the failed launch kept its pane");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn with the backend agy starts a worker on WezTerm", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-wezterm-"));
	const { rt, started } = weztermRuntime(dir, "agy");
	try {
		const job = await spawnAgyWorker(rt, {
			jobId: "wz-agy-wezterm",
			task: TASK,
			cwd: dir,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.notEqual(job.paneId, null, "the spawn opened no pane");
		assert.equal(started.length, 1, "the program did not start");
		assert.ok(started[0].includes("--add-dir"), "the argv holds no --add-dir");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

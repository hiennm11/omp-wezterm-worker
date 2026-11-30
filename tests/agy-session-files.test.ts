/**
 * The files of the session of an Antigravity CLI worker.
 *
 * The session directory of a worker holds the file `.agents/hooks.json`,
 * the file `.agents/mcp_config.json` and the file of the settings of the
 * session. The flag `--add-dir` of the program loads the first two files,
 * and the flag `--settings` loads the third one.
 */

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";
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

/** A task that passes the shape check of the extension. */
const TASK = "Read the file baseline.txt.\n\n# Acceptance\n\nThe file holds the text BASELINE.\n";

/** The spawn tool of a runtime. */
function spawnToolOf(rt: WorkerRuntime): {
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		update?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
} {
	const tools = new Map<string, never>();
	const chain = { optional: () => chain, describe: () => chain };
	registerSpawnTool({
		pi: {
			zod: {
				string: () => chain,
				number: () => chain,
				boolean: () => chain,
				array: () => chain,
				object: () => chain,
			},
			registerTool: (tool: { name: string; execute: unknown }) => tools.set(tool.name, tool as never),
		} as never,
		rt,
		deliver: () => undefined,
	});
	const tool = tools.get("wezterm_spawn_worker");
	assert.ok(tool, "the spawn tool was not registered");
	return tool as never;
}

/** The context of a call of the spawn tool. */
const CONTEXT = {
	cwd: process.cwd(),
	sessionManager: { getSessionFile: () => null, getSessionId: () => null },
};

/** A runtime whose Herdr starts the fake of the program. */
function herdrRuntime(dir: string): { rt: WorkerRuntime; started: string[][] } {
	const started: string[][] = [];
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.config.agyBin = "agy";
	rt.paneRuntime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 40 };
	const fake = herdrFake();
	let program: AgyFakeProcess | null = null;
	let paneEnv: Record<string, string> = {};
	rt.herdr = async (args) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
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
			program.send(args[3] ?? "");
		}
		return fake.answer(args);
	};
	return { rt, started };
}

test("the session of the worker holds the hooks and the MCP server", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-files-"));
	const { rt } = herdrRuntime(dir);
	try {
		const job = await spawnAgyWorker(rt, { jobId: "wz-agy-files", task: TASK, cwd: dir });
		const custom = join(job.sessionDir, ".agents");
		assert.ok(existsSync(join(custom, "hooks.json")), "the session holds no hooks file");
		assert.ok(existsSync(join(custom, "mcp_config.json")), "the session holds no MCP file");
		const hooks = JSON.parse(readFileSync(join(custom, "hooks.json"), "utf8"));
		assert.ok(hooks["wezterm-worker"], "the file of the hooks holds no named hook");
		const mcp = JSON.parse(readFileSync(join(custom, "mcp_config.json"), "utf8"));
		assert.ok(mcp.mcpServers.weztermworker, "the file of the MCP servers holds no server");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn with the tools parameter is refused for the backend agy", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-tools-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	try {
		const tool = spawnToolOf(rt);
		const result = await tool.execute(
			"t1",
			{ task: TASK, cwd: dir, backend: "agy", tools: ["read"] },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		const text = result.content[0]?.text ?? "";
		assert.match(text, /tools parameter applies to an OMP worker only/);
		assert.equal(rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn with the advisor parameter is refused for the backend agy", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-advisor-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	try {
		const tool = spawnToolOf(rt);
		const result = await tool.execute(
			"t1",
			{ task: TASK, cwd: dir, backend: "agy", advisor: true },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		const text = result.content[0]?.text ?? "";
		assert.match(text, /advisor parameter applies to an OMP worker only/);
		assert.equal(rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn with the model and the thinking parameter is refused for the backend agy", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-both-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	try {
		const tool = spawnToolOf(rt);
		const result = await tool.execute(
			"t1",
			{ task: TASK, cwd: dir, backend: "agy", model: "gemini-4-neon-high", thinking: "low" },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		const text = result.content[0]?.text ?? "";
		assert.match(text, /--model and --effort/);
		assert.equal(rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the thinking parameter maps to the flag --effort of the program", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-effort-"));
	const { rt, started } = herdrRuntime(dir);
	try {
		const job = await spawnAgyWorker(rt, {
			jobId: "wz-agy-effort",
			task: TASK,
			cwd: dir,
			effort: "low",
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.ok(started[0].includes("--effort"), "the argv holds no --effort");
		assert.equal(started[0][started[0].indexOf("--effort") + 1], "low");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the model parameter maps to the flag --model of the program", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-model-"));
	const { rt, started } = herdrRuntime(dir);
	try {
		const job = await spawnAgyWorker(rt, {
			jobId: "wz-agy-model",
			task: TASK,
			cwd: dir,
			model: "gemini-4-neon-high",
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.ok(started[0].includes("--model"), "the argv holds no --model");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a launch that fails closes the pane that it opened", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-fail-"));
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = dir;
	rt.config.agyBin = "agy";
	rt.paneRuntime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 2 };
	const fake = herdrFake({ failAgentStart: true });
	rt.herdr = async (args) => fake.answer(args);
	try {
		const job = await spawnAgyWorker(rt, { jobId: "wz-agy-fail", task: TASK, cwd: dir });
		assert.equal(job.status, "failed");
		assert.equal(job.paneId, null, "the failed launch kept its pane");
		assert.ok(fake.closed.length > 0, "the failed launch closed no pane");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

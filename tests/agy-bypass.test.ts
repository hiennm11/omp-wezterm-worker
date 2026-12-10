/**
 * The permission bypass of a worker of the Antigravity CLI.
 *
 * A worker can run with the flag `--dangerously-skip-permissions`. The flag
 * removes the box of every tool call of the worker. The worker must be
 * isolated, because the flag removes the guard of the person.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { agyArgv } from "../extensions/lib/agy-session.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";
import { type AgyFixture, agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, OWN, seedOwner } from "./worker-channel-helpers.ts";

/** The flag that removes the box of every tool call. */
const FLAG = "--dangerously-skip-permissions";

/** The context of a call of the spawn tool. */
const CONTEXT = {
	cwd: process.cwd(),
	sessionManager: { getSessionFile: () => null, getSessionId: () => null },
};

/** The reply of a call of a tool of the extension. */
interface ToolReply {
	content: { text: string }[];
	details: Record<string, unknown>;
	isError?: boolean;
}

/** The spawn tool of a fixture. */
function spawnTool(fixture: AgyFixture): {
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<ToolReply>;
} {
	const tools = new Map<string, { execute: unknown }>();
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
			registerTool: (tool: { name: string; execute: unknown }) => tools.set(tool.name, tool),
		} as never,
		rt: fixture.rt,
		deliver: () => undefined,
	});
	const tool = tools.get("wezterm_spawn_worker");
	assert.ok(tool, "the spawn tool was not registered");
	return tool as never;
}

/** The resume tool of a fixture. */
function resumeTool(fixture: AgyFixture) {
	return mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume");
}

/** A runtime whose git answers every call, so a worktree can be created. */
function stubGit(fixture: AgyFixture): void {
	fixture.rt.git = async (_cwd, args) => {
		if (args[0] === "rev-parse") return { code: 0, stdout: "true", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};
}

/**
 * A source run that ended.
 *
 * The run holds the bypass, so a resume of it must pass the flag again.
 */
async function sourceRun(fixture: AgyFixture, jobId: string) {
	const source = await spawnAgyWorker(fixture.rt, {
		jobId,
		task: TASK,
		cwd: fixture.dir,
		bypassPermissions: true,
	});
	assert.equal(source.status, "running", source.error ?? "the spawn was refused");
	source.status = "completed";
	source.paneId = null;
	fixture.rt.jobs.set(source.id, source);
	fixture.rt.sessionId = OWN;
	seedOwner(fixture.rt, source.id, OWN);
	return source;
}

test("the argv of a session with the bypass holds the flag", () => {
	const argv = agyArgv({
		sessionDir: "C:\\session",
		settingsFile: "C:\\session\\settings.json",
		model: null,
		effort: null,
		bypassPermissions: true,
	});
	assert.equal(argv.includes(FLAG), true, argv.join(" "));
});

test("the argv of a session without the bypass holds no flag", () => {
	const argv = agyArgv({
		sessionDir: "C:\\session",
		settingsFile: "C:\\session\\settings.json",
		model: null,
		effort: null,
	});
	assert.equal(argv.includes(FLAG), false, argv.join(" "));
});

test("a spawn with the bypass and the backend omp is refused", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "omp", bypassPermissions: true },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		assert.match(result.content[0]?.text ?? "", /bypassPermissions/);
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with the bypass and the backend agy without isolation is refused", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "agy", bypassPermissions: true, isolated: false },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		assert.match(result.content[0]?.text ?? "", /bypassPermissions/);
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with the bypass and the backend agy starts in isolation with the flag", async () => {
	const fixture = agyFixture();
	try {
		stubGit(fixture);
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "agy", bypassPermissions: true, isolated: true },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const argv = fixture.argvs()[0];
		assert.ok(argv, "the program did not start");
		assert.equal(argv.includes(FLAG), true, argv.join(" "));
		assert.match(result.content[0]?.text ?? "", /bypassPermissions: on/);
	} finally {
		await fixture.cleanup();
	}
});

test("a preset with the bypass turns the bypass on", async () => {
	const fixture = agyFixture();
	try {
		stubGit(fixture);
		fixture.rt.config.presets = {
			bypass: { backend: "agy", bypassPermissions: true, isolated: true },
		};
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, preset: "bypass" },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const argv = fixture.argvs()[0];
		assert.ok(argv, "the program did not start");
		assert.equal(argv.includes(FLAG), true, argv.join(" "));
	} finally {
		await fixture.cleanup();
	}
});

test("a call that turns the bypass off wins over the preset", async () => {
	const fixture = agyFixture();
	try {
		stubGit(fixture);
		fixture.rt.config.presets = {
			bypass: { backend: "agy", bypassPermissions: true, isolated: true },
		};
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, preset: "bypass", bypassPermissions: false },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const argv = fixture.argvs()[0];
		assert.ok(argv, "the program did not start");
		assert.equal(argv.includes(FLAG), false, argv.join(" "));
	} finally {
		await fixture.cleanup();
	}
});

test("a resume of a worker with the bypass passes the flag again", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-bypass-resume-src");
		const result = await resumeTool(fixture).execute(
			"t1",
			{ workerId: source.id, message: "Read the second file and report the result." },
			undefined,
			undefined,
			{ sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } },
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();
		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.equal(argv.includes(FLAG), true, argv.join(" "));
	} finally {
		await fixture.cleanup();
	}
});

test("the monitor reads no pane of a worker with the bypass", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-bypass-monitor",
			task: TASK,
			cwd: fixture.dir,
			bypassPermissions: true,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();
		const reads = fixture.herdrCalls().filter((call) => call[0] === "pane" && call[1] === "read");
		assert.deepEqual(reads, [], "the monitor read the pane of the worker");
	} finally {
		await fixture.cleanup();
	}
});

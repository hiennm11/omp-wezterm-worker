/**
 * The ask rule of a worker of the Antigravity CLI.
 *
 * A worker in the mode `auto` shows no permission box. A worker with the
 * parameter `askBeforeCommands` gets the rule `ask` for every shell command,
 * so the program shows the box.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { agySettings, agySettingsFile, writeAgySettings } from "../extensions/lib/agy-session.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";
import { type AgyFixture, agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, OWN, seedOwner } from "./worker-channel-helpers.ts";

const CONTEXT = {
	cwd: process.cwd(),
	sessionManager: { getSessionFile: () => null, getSessionId: () => null },
};

interface ToolReply {
	content: { text: string }[];
	details: Record<string, unknown>;
	isError?: boolean;
}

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

function stubGit(fixture: AgyFixture): void {
	fixture.rt.git = async (_cwd, args) => {
		if (args[0] === "rev-parse") return { code: 0, stdout: "true", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	};
}

/** The settings that the session of a job holds on the disk. */
function settingsOf(sessionDir: string): {
	permissions: { allow?: string[]; ask?: string[] };
	trustedWorkspaces?: string[];
} {
	return JSON.parse(readFileSync(agySettingsFile(sessionDir), "utf8"));
}

test("the settings with the ask rule hold the rule ask and keep the rule allow", () => {
	const settings = agySettings(null, true);
	assert.deepEqual(settings.permissions.ask, ["command(*)"]);
	assert.deepEqual(settings.permissions.allow, ["mcp(weztermworker/*)"]);
});

test("the ask rule does not match the report tools of the MCP server", () => {
	const settings = agySettings(null, true);
	const rule = settings.permissions.ask?.[0] ?? "";
	assert.match(rule, /^command\(/, "the ask rule must name the kind command");
	assert.doesNotMatch(rule, /^mcp\(/);
	assert.equal(settings.permissions.allow.includes("mcp(weztermworker/*)"), true);
});

test("the settings without the ask rule are the same JSON as before", () => {
	const legacy = { permissions: { allow: ["mcp(weztermworker/*)"] } };
	assert.equal(JSON.stringify(agySettings(null)), JSON.stringify(legacy));
	assert.equal(JSON.stringify(agySettings(null, false)), JSON.stringify(legacy));
	const trusted = { permissions: { allow: ["mcp(weztermworker/*)"] }, trustedWorkspaces: ["C:/work"] };
	assert.equal(JSON.stringify(agySettings("C:/work")), JSON.stringify(trusted));
	assert.equal(JSON.stringify(agySettings("C:/work", false)), JSON.stringify(trusted));
});

test("the file of the settings holds the ask rule when the caller asks", async () => {
	const fixture = agyFixture();
	try {
		const file = writeAgySettings(fixture.dir, null, true);
		assert.deepEqual(settingsOf(fixture.dir).permissions.ask, ["command(*)"]);
		assert.ok(file.endsWith("settings.json"));
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with the parameter writes the ask rule into the settings", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "agy", askBeforeCommands: true, isolated: false },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const job = [...fixture.rt.jobs.values()][0];
		assert.ok(job, "no job");
		assert.deepEqual(settingsOf(job.sessionDir).permissions.ask, ["command(*)"]);
		assert.match(result.content[0]?.text ?? "", /askBeforeCommands: on/);
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn without the parameter writes no ask rule", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "agy", isolated: false },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const job = [...fixture.rt.jobs.values()][0];
		assert.ok(job, "no job");
		assert.equal(settingsOf(job.sessionDir).permissions.ask, undefined);
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with the parameter and the backend omp is refused", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "omp", askBeforeCommands: true },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		assert.match(result.content[0]?.text ?? "", /askBeforeCommands/);
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with the parameter and the backend claude is refused", async () => {
	const fixture = agyFixture();
	try {
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, backend: "claude", askBeforeCommands: true },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		assert.match(result.content[0]?.text ?? "", /askBeforeCommands/);
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a spawn with askBeforeCommands and bypassPermissions is refused", async () => {
	const fixture = agyFixture();
	try {
		stubGit(fixture);
		const result = await spawnTool(fixture).execute(
			"t1",
			{
				task: TASK,
				cwd: fixture.dir,
				backend: "agy",
				askBeforeCommands: true,
				bypassPermissions: true,
				isolated: true,
			},
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		const text = result.content[0]?.text ?? "";
		assert.match(text, /askBeforeCommands/);
		assert.match(text, /bypassPermissions/);
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a preset with both parameters is refused", async () => {
	const fixture = agyFixture();
	try {
		stubGit(fixture);
		fixture.rt.config.presets = {
			both: { backend: "agy", askBeforeCommands: true, bypassPermissions: true, isolated: true },
		};
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, preset: "both" },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true, "the spawn was not refused");
		assert.equal(fixture.rt.jobs.size, 0, "the refusal opened a pane");
	} finally {
		await fixture.cleanup();
	}
});

test("a preset with the parameter turns the rule on", async () => {
	const fixture = agyFixture();
	try {
		fixture.rt.config.presets = { ask: { backend: "agy", askBeforeCommands: true, isolated: false } };
		const result = await spawnTool(fixture).execute(
			"t1",
			{ task: TASK, cwd: fixture.dir, preset: "ask" },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the spawn was refused");
		const job = [...fixture.rt.jobs.values()][0];
		assert.ok(job, "no job");
		assert.deepEqual(settingsOf(job.sessionDir).permissions.ask, ["command(*)"]);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume of a worker with the parameter writes the ask rule again", async () => {
	const fixture = agyFixture();
	try {
		const source = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-ask-resume-src",
			task: TASK,
			cwd: fixture.dir,
			askBeforeCommands: true,
		});
		assert.equal(source.status, "running", source.error ?? "the spawn was refused");
		source.status = "completed";
		source.paneId = null;
		fixture.rt.jobs.set(source.id, source);
		fixture.rt.sessionId = OWN;
		seedOwner(fixture.rt, source.id, OWN);
		const result = await mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume").execute(
			"t1",
			{ workerId: source.id, message: "Read the second file and report the result." },
			undefined,
			undefined,
			{ sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } },
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();
		const resumed = [...fixture.rt.jobs.values()].find((job) => job.id !== source.id);
		assert.ok(resumed, "no resumed job");
		assert.equal(resumed.askBeforeCommands, true);
		assert.deepEqual(settingsOf(resumed.sessionDir).permissions.ask, ["command(*)"]);
	} finally {
		await fixture.cleanup();
	}
});

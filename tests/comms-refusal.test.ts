/**
 * The backtick rule in a communication check refusal.
 *
 * When the communication check refuses a task, a steer message or a resume
 * message, the refusal tells the writer to put each command, path, branch
 * and identifier in backticks without changing its text. The rule comes
 * after the score and minimum score and before any findings.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { CommsSettings } from "../extensions/lib/comms-check.ts";
import type { RunFn, RunResult } from "../extensions/lib/process.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import type { ToolDeps } from "../extensions/worker-tools/kit.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";
import { registerSteerTool } from "../extensions/worker-tools/steer.ts";

const ENFORCE: CommsSettings = { mode: "enforce", minScore: 80 };
const SKILL = join(tmpdir(), "an-ste100-skill-folder");
const LOW_SCORE = 44;
const TEXT = "Run npm test and verify the delivered parser output now.";
const FINDINGS = ['Use "supply" instead of "delivered".', "Keep sentences at 20 words or fewer."];
const BACKTICK_RULE =
	"Put each command, path, branch and identifier in backticks, and do not change its text.";

interface FakeTool {
	name: string;
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		onUpdate?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

/** A zod stub that accepts every parameter schema of spawn, steer and resume. */
function fakeZod(): never {
	const chain = {
		optional: () => chain,
		describe: () => chain,
	};
	return {
		string: () => chain,
		number: () => chain,
		boolean: () => chain,
		array: () => chain,
		object: () => chain,
	} as never;
}

/** The JSON that the skill checker prints for one document. */
function skillJson(score: number, messages: string[]): string {
	return JSON.stringify({
		minScore: 80,
		documents: [
			{
				path: "x.md",
				score,
				totalSentences: 1,
				skippedSentences: 0,
				pass: score >= 80,
				findings: messages.map((message, index) => ({
					rule: "UNAPPROVED_WORD",
					message,
					line: index + 1,
					sentence: "s",
				})),
			},
		],
	});
}

/** A runtime with a fake checker and all three tools registered. */
function setupTools(
	score: number,
	messages: string[],
): {
	rt: WorkerRuntime;
	dir: string;
	tools: Map<string, FakeTool>;
} {
	const dir = mkdtempSync(join(tmpdir(), "wt-comms-refusal-"));
	const exec: RunFn = async (_bin, args) => {
		if (args[0]?.endsWith("cli.js")) {
			const answer: RunResult = {
				code: score >= 80 ? 0 : 1,
				stdout: skillJson(score, messages),
				stderr: "",
			};
			return answer;
		}
		return { code: 0, stdout: "", stderr: "" };
	};
	const rt = createRuntime(exec);
	rt.config.stateDir = dir;
	rt.config.commsStandard = ENFORCE;
	rt.config.ste100Skill = SKILL;

	const tools = new Map<string, FakeTool>();
	const deps: ToolDeps = {
		pi: {
			zod: fakeZod(),
			registerTool: (tool: FakeTool) => tools.set(tool.name, tool),
		} as never,
		rt,
		deliver: () => undefined,
	};
	registerSpawnTool(deps);
	registerSteerTool(deps);
	registerResumeTool(deps);
	return { rt, dir, tools };
}

const CONTEXT = {
	cwd: tmpdir(),
	sessionManager: { getSessionFile: () => null, getSessionId: () => null },
};

function assertRuleBeforeFinding(text: string, firstFinding: string): void {
	const scoreLine = `The communication check refused this text. The score is ${LOW_SCORE}. The minimum score is 80.`;
	const lines = text.split("\n");
	assert.equal(lines[0], scoreLine);
	assert.equal(lines[1], BACKTICK_RULE);
	assert.equal(lines[2], `- ${firstFinding}`);
}

test("a spawn refusal holds the backtick rule before the first finding", async () => {
	const { rt, dir, tools } = setupTools(LOW_SCORE, FINDINGS);
	try {
		const spawn = tools.get("wezterm_spawn_worker");
		assert.ok(spawn);
		const result = await spawn.execute("t1", { task: TEXT }, undefined, undefined, CONTEXT);
		assert.equal(result.isError, true);
		assert.equal(result.details.refused, "commsStandard");
		assertRuleBeforeFinding(result.content[0]?.text ?? "", FINDINGS[0]);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a steer refusal holds the backtick rule before the first finding", async () => {
	const { rt, dir, tools } = setupTools(LOW_SCORE, FINDINGS);
	try {
		const steer = tools.get("wezterm_worker_steer");
		assert.ok(steer);
		const result = await steer.execute(
			"t1",
			{ workerId: "wz-1", message: TEXT },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		assert.equal(result.details.refused, "commsStandard");
		assertRuleBeforeFinding(result.content[0]?.text ?? "", FINDINGS[0]);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a resume refusal holds the backtick rule before the first finding", async () => {
	const { rt, dir, tools } = setupTools(LOW_SCORE, FINDINGS);
	try {
		const resume = tools.get("wezterm_worker_resume");
		assert.ok(resume);
		const result = await resume.execute(
			"t1",
			{ workerId: "wz-1", message: TEXT },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		assert.equal(result.details.refused, "commsStandard");
		assertRuleBeforeFinding(result.content[0]?.text ?? "", FINDINGS[0]);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a refusal without findings also holds the backtick rule", async () => {
	const { rt, dir, tools } = setupTools(LOW_SCORE, []);
	try {
		const calls = [
			tools.get("wezterm_spawn_worker")?.execute("t1", { task: TEXT }, undefined, undefined, CONTEXT),
			tools
				.get("wezterm_worker_steer")
				?.execute("t2", { workerId: "wz-1", message: TEXT }, undefined, undefined, CONTEXT),
			tools
				.get("wezterm_worker_resume")
				?.execute("t3", { workerId: "wz-1", message: TEXT }, undefined, undefined, CONTEXT),
		];
		const scoreLine = `The communication check refused this text. The score is ${LOW_SCORE}. The minimum score is 80.`;
		for (const call of calls) {
			assert.ok(call);
			const result = await call;
			assert.equal(result.isError, true);
			assert.equal(result.details.refused, "commsStandard");
			assert.deepEqual((result.content[0]?.text ?? "").split("\n"), [scoreLine, BACKTICK_RULE]);
		}
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

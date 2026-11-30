/**
 * The shape check of the task text of a spawn.
 *
 * A task needs the sections Target and Acceptance. The enforce mode refuses a
 * task without them before any pane opens.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createRuntime } from "../extensions/lib/runtime.ts";
import { checkTaskShape, missingSections } from "../extensions/lib/task-shape.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";

const FULL = "# Target\nEdit only a.ts.\n\n# Change\nRename x.\n\n# Acceptance\nRun `npm test`.\n";

test("a task with both sections has nothing missing", () => {
	assert.deepEqual(missingSections(FULL), []);
});

test("a heading of any level and any case counts", () => {
	assert.deepEqual(missingSections("### target:\nx\n## ACCEPTANCE\ny"), []);
});

test("a section that is only mentioned in a sentence does not count", () => {
	const task = "Read the Target file. The Acceptance is a green test.";
	assert.deepEqual(missingSections(task), ["Target", "Acceptance"]);
});

test("the enforce mode fails a task and the warn mode only warns", () => {
	assert.equal(checkTaskShape("Fix it.", "enforce").verdict, "fail");
	assert.equal(checkTaskShape("Fix it.", "warn").verdict, "warn");
	assert.equal(checkTaskShape("Fix it.", "off").verdict, "off");
	assert.equal(checkTaskShape(FULL, "enforce").verdict, "pass");
});

test("a spawn in the enforce mode refuses a task without Acceptance before any pane opens", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-task-shape-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "enforce", minScore: 0 };
	rt.config.ste100Skill = join(dir, "no-skill");
	const tools = new Map<
		string,
		{
			execute: (
				...args: unknown[]
			) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
		}
	>();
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
	try {
		const context = { cwd: dir, sessionManager: { getSessionFile: () => null, getSessionId: () => null } };
		const result = await tools
			.get("wezterm_spawn_worker")
			?.execute("t1", { task: "# Target\nEdit only a.ts.\n", cwd: dir }, undefined, undefined, context);
		assert.equal(result?.isError, true);
		assert.equal(result?.details.refused, "taskShape");
		assert.deepEqual(result?.details.missing, ["Acceptance"]);
		assert.match(result?.content[0]?.text ?? "", /task-template\.md/);
		assert.equal(rt.jobs.size, 0);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

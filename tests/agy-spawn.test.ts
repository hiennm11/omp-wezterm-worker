/**
 * The launch of an Antigravity CLI worker.
 *
 * A spawn that names the backend `agy` starts a real Antigravity CLI
 * session in a pane. The session loads the hooks and the MCP server of the
 * session directory. The worker holds the contract and takes its task.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";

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

/** A runtime that opens no pane. */
function closedRuntime(dir: string): WorkerRuntime {
	const rt = createRuntime(async () => ({ code: 1, stdout: "", stderr: "the program is missing" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	rt.config.agyBin = "agy-that-does-not-exist";
	return rt;
}

test("a spawn with the backend agy is not refused as an unknown backend", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-launch-"));
	const rt = closedRuntime(dir);
	try {
		const tool = spawnToolOf(rt);
		const result = await tool.execute(
			"t1",
			{ task: "Read baseline.txt.\n\n# Acceptance\n\nThe file holds the text.\n", cwd: dir, backend: "agy" },
			undefined,
			undefined,
			CONTEXT,
		);
		const text = result.content[0]?.text ?? "";
		assert.doesNotMatch(text, /is not implemented/, "the backend agy must have a launch");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

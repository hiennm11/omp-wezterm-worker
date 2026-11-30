/**
 * The backend `agy`.
 *
 * The Antigravity CLI backend is known but not implemented. A spawn that
 * names it is refused, and a stored run of it keeps its value.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { backendLabel, backendRefusal, readBackend } from "../extensions/lib/backend.ts";
import { DEFAULT_CONFIG, loadConfig } from "../extensions/lib/config.ts";
import { type LifecycleDb, openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { loadRuns, persistRuns } from "../extensions/lib/runs.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerSpawnTool } from "../extensions/worker-tools/spawn.ts";

/** A database in a fresh directory. */
function freshDb(): { db: LifecycleDb; dir: string } {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-runs-"));
	return { db: openDatabase(join(dir, "lifecycle.db")), dir };
}

/** A finished run of the backend `agy`. */
function agyJob(overrides: Partial<Job> = {}): Job {
	return {
		...freshRunState(1000),
		id: "wz-agy-1",
		label: "agy",
		task: "task",
		cwd: "/repo",
		model: null,
		tools: null,
		status: "completed",
		paneId: null,
		tabId: null,
		windowId: null,
		placement: "split",
		sessionDir: "/state/sessions/wz-agy-1",
		sessionFile: null,
		createdAt: 1000,
		startedAt: 1001,
		finishedAt: 1002,
		result: "the answer",
		error: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		worktreeDirty: null,
		pendingStop: null,
		lastActivityAt: 1003,
		currentTool: null,
		turns: 2,
		baselineTurns: 0,
		usageBaseline: null,
		steers: 0,
		lastTranscriptSize: 10,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		paneClosed: false,
		backend: "agy",
		...overrides,
	};
}

/**
 * The spawn tool of a runtime.
 *
 * The tool registers itself with the host. The test calls it the way the
 * agent calls it.
 */
function spawnToolOf(rt: WorkerRuntime): {
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		update?: unknown,
		ctx?: unknown,
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
} {
	const tools = new Map<
		string,
		{
			execute: (
				id: string,
				params: Record<string, unknown>,
				signal?: unknown,
				update?: unknown,
				ctx?: unknown,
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
	const tool = tools.get("wezterm_spawn_worker");
	assert.ok(tool, "the spawn tool was not registered");
	return tool;
}

/** The context of a call of the spawn tool. */
const CONTEXT = {
	cwd: process.cwd(),
	sessionManager: { getSessionFile: () => null, getSessionId: () => null },
};

test("a stored run of the backend agy loads and reads as agy", () => {
	const { db, dir } = freshDb();
	try {
		persistRuns(db, null, [agyJob()]);
		const { finished } = loadRuns(db);
		const loaded = finished.find((job) => job.id === "wz-agy-1");
		assert.ok(loaded, "the run of agy did not load");
		assert.equal(readBackend(loaded), "agy");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a run without a backend field still reads as OMP", () => {
	const { db, dir } = freshDb();
	try {
		persistRuns(db, null, [agyJob({ id: "wz-no-backend", backend: undefined })]);
		const { finished } = loadRuns(db);
		const loaded = finished.find((job) => job.id === "wz-no-backend");
		assert.ok(loaded, "the run without a backend did not load");
		assert.equal(readBackend(loaded), "omp");
	} finally {
		db.close();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the label of the backend agy names the Antigravity CLI", () => {
	assert.equal(backendLabel("agy"), "Antigravity CLI");
});

test("a spawn with the backend agy is refused and never falls back to OMP", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-spawn-"));
	const rt = createRuntime(async () => ({ code: 0, stdout: "", stderr: "" }));
	rt.config.stateDir = dir;
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	try {
		const tool = spawnToolOf(rt);
		const result = await tool.execute(
			"t1",
			{ task: "Read baseline.txt.", cwd: dir, backend: "agy" },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.equal(result.isError, true);
		const text = result.content[0]?.text ?? "";
		assert.equal(text, backendRefusal("agy"));
		assert.match(text, /agy/);
		assert.doesNotMatch(text, /OMP worker/, "the reply must not fall back to OMP");
		/* The refusal comes before the launch, so no pane exists. */
		assert.equal(rt.jobs.size, 0);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the config loader reads the key agyBin", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-config-"));
	const file = join(dir, "wezterm-worker.json");
	try {
		writeFileSync(file, JSON.stringify({ agyBin: "/opt/agy" }), "utf8");
		const cfg = loadConfig(file, {});
		assert.equal(cfg.agyBin, "/opt/agy");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the config loader keeps the default agy when the key is missing", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-config-default-"));
	const file = join(dir, "wezterm-worker.json");
	try {
		writeFileSync(file, JSON.stringify({ ompBin: "omp" }), "utf8");
		const cfg = loadConfig(file, {});
		assert.equal(cfg.agyBin, "agy");
		assert.equal(DEFAULT_CONFIG.agyBin, "agy");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

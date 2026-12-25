/**
 * Backend dispatch for worker spawns.
 *
 * Routes a validated spawn request to the module of the chosen backend.
 */

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { AgyEffort } from "./agy-session.ts";
import type { WorkerBackend } from "./backend.ts";
import type { Placement } from "./config.ts";
import type { Job } from "./job.ts";
import type { SpawnPresetValues } from "./preset.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { spawnWorker } from "./spawn.ts";
import { spawnAgyWorker } from "./spawn-agy.ts";
import { spawnClaudeWorker } from "./spawn-claude.ts";
import type { ThinkingLevel } from "./thinking.ts";

export interface BackendSpawnInput {
	backend: WorkerBackend;
	jobId: string;
	task: string;
	cwd: string;
	label?: string;
	placement: Placement;
	thinking: ThinkingLevel | null;
	agyEffort: AgyEffort | null;
	timeoutMs?: number;
	closePaneOnFinish?: boolean;
	facts: Map<string, string> | null;
	params: SpawnPresetValues;
}

/** Start a worker using the module for its backend. */
export function spawnByBackend(rt: WorkerRuntime, input: BackendSpawnInput): Promise<Job> {
	const { backend, jobId, task, cwd, label, placement, thinking, agyEffort, facts, params } = input;
	if (backend === "agy") {
		return spawnAgyWorker(rt, {
			jobId,
			task,
			cwd: resolve(cwd),
			label,
			model: params.model ?? null,
			effort: agyEffort,
			isolated: params.isolated,
			bypassPermissions: params.bypassPermissions,
			askBeforeCommands: params.askBeforeCommands,
			timeoutMs: input.timeoutMs,
			closePaneOnFinish: input.closePaneOnFinish,
			facts,
		});
	}
	if (backend === "claude") {
		return spawnClaudeWorker(rt, {
			jobId,
			task,
			cwd: resolve(cwd),
			label,
			model: params.model ?? null,
			sessionId: randomUUID(),
			isolated: params.isolated,
			timeoutMs: input.timeoutMs,
			closePaneOnFinish: input.closePaneOnFinish,
			facts,
		});
	}
	return spawnWorker(rt, {
		jobId,
		task,
		cwd,
		label,
		model: params.model,
		tools: params.tools,
		thinking,
		advisor: params.advisor,
		placement,
		isolated: params.isolated,
		timeoutMs: input.timeoutMs,
		closePaneOnFinish: input.closePaneOnFinish,
		facts,
	});
}

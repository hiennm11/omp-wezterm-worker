/**
 * Shared helpers for running OMP integration tests against the local stub model.
 *
 * Wraps `RUNTIME.herdr` so worker panes receive an isolated
 * `PI_CODING_AGENT_DIR`, verifies transcripts used only the stub model, and
 * provides reusable message-driven stub rule scripts.
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { RUNTIME } from "./harness.ts";
import type { StubRule } from "./stub-model.ts";

/**
 * Inject `PI_CODING_AGENT_DIR` into every Herdr pane/tab creation call.
 *
 * Returns a restore function that must be called in `finally`.
 */
export function attachStubAgentDir(agentDir: string): () => void {
	const original = RUNTIME.herdr;
	RUNTIME.herdr = async (args, env) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
			return original([...args, "--env", `PI_CODING_AGENT_DIR=${agentDir}`], env);
		}
		return original(args, env);
	};
	return () => {
		RUNTIME.herdr = original;
	};
}

/**
 * Assert that every assistant message recorded in an OMP session directory came
 * from `stub-model` and never from a real model.
 */
export function assertStubOnlyTranscript(sessionDir: string): void {
	const files = readdirSync(sessionDir).filter((f) => f.endsWith(".jsonl"));
	const models: string[] = [];
	for (const file of files) {
		const lines = readFileSync(join(sessionDir, file), "utf8").split(/\r?\n/);
		for (const line of lines) {
			if (!line.trim()) continue;
			let entry: Record<string, unknown>;
			try {
				entry = JSON.parse(line) as Record<string, unknown>;
			} catch {
				continue;
			}
			const msg =
				typeof entry.message === "object" && entry.message !== null
					? (entry.message as Record<string, unknown>)
					: null;
			if (msg?.role === "assistant" && typeof msg.model === "string") {
				models.push(msg.model);
				assert.equal(
					msg.model,
					"stub-model",
					`OMP worker called a real model instead of stub-model: ${msg.model}`,
				);
			}
		}
	}
	assert.ok(models.length > 0, `No assistant model entries found in ${sessionDir}`);
}

/** Rules for a worker running `BUSY_TASK` that stays busy until released or cancelled. */
export function busyRules(): StubRule[] {
	return [{ includes: "sleep 600", holdUntilRelease: true, reply: { type: "text", text: "DONE" } }];
}

/** Rules for a worker that reports `PONG` via `wezterm_worker_report` and replies `PONG`. */
export function pongReportRules(): StubRule[] {
	return [
		{ includes: "PONG", toolResultCount: 1, reply: { type: "text", text: "PONG" } },
		{
			includes: "PONG",
			toolResultCount: 0,
			reply: {
				type: "tool_call",
				name: "wezterm_worker_report",
				arguments: { state: "completed", result: "PONG" },
			},
		},
	];
}

/** Rules for a gated worker that waits for `releaseFile`, writes `worker-output.txt`, and reports `DONE`. */
export function gatedWorktreeReportRules(releaseFile: string): StubRule[] {
	return [
		{ includes: releaseFile, toolResultCount: 3, reply: { type: "text", text: "DONE" } },
		{
			includes: releaseFile,
			toolResultCount: 2,
			reply: {
				type: "tool_call",
				name: "wezterm_worker_report",
				arguments: { state: "completed", result: "DONE" },
			},
		},
		{
			includes: releaseFile,
			toolResultCount: 1,
			reply: {
				type: "tool_call",
				name: "write",
				arguments: { path: "worker-output.txt", content: "DONE\n" },
			},
		},
		{
			includes: releaseFile,
			toolResultCount: 0,
			reply: {
				type: "tool_call",
				name: "bash",
				arguments: { command: `while [ ! -f ${releaseFile} ]; do sleep 1; done` },
			},
		},
	];
}

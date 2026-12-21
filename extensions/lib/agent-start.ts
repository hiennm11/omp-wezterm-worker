/**
 * The start of a worker program in a pane of Herdr.
 *
 * Herdr starts a program only in a pane that holds an available shell. A
 * pane that just opened holds its shell a moment later, so the first start
 * of a worker can fail with the error `agent_pane_busy`.
 *
 * Herdr refuses a busy pane before it sends any byte to that pane. The
 * refusal starts no program, so a retry starts no second program. The retry
 * waits for the shell of the pane.
 *
 * The bound of the retry is a parameter of the runtime, so a test needs no
 * long wait.
 */

import type { Job } from "./job.ts";
import { delay, describeFailure } from "./process.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The wait between two starts of a worker program, in ms. */
export const AGENT_START_RETRY_INTERVAL_MS = 250;

/** The total time that the retry of a start may take, in ms. */
export const AGENT_START_RETRY_BOUND_MS = 10_000;

/** The number of starts that the bound of the retry allows. */
export const AGENT_START_RETRY_ATTEMPTS = Math.ceil(
	AGENT_START_RETRY_BOUND_MS / AGENT_START_RETRY_INTERVAL_MS,
);

/** The error code of a pane that holds no available shell. */
export const AGENT_PANE_BUSY = "agent_pane_busy";

/** The bound of the retry of a start. */
export interface AgentStartBound {
	/** The wait between two starts, in ms. */
	intervalMs: number;
	/** The number of starts that the bound allows. */
	attempts: number;
}

/** The default bound of the retry of a start. */
export const DEFAULT_AGENT_START_BOUND: AgentStartBound = {
	intervalMs: AGENT_START_RETRY_INTERVAL_MS,
	attempts: AGENT_START_RETRY_ATTEMPTS,
};

/** The action that a retry takes after a start that Herdr refused. */
export type AgentStartAction = "retry" | "fail";

/**
 * The action that a retry takes after the given number of starts.
 *
 * The function is a pure function of the count of the starts and of the
 * bound. A test needs no pane and no clock.
 */
export function agentStartAction(attempts: number, bound: AgentStartBound): AgentStartAction {
	return attempts >= bound.attempts ? "fail" : "retry";
}

/** The error code of a refusal of Herdr, or null when the text holds none. */
export function errorCodeOf(failure: string): string | null {
	let parsed: unknown;
	try {
		parsed = JSON.parse(failure);
	} catch {
		return null;
	}
	if (typeof parsed !== "object" || parsed === null) return null;
	const error = (parsed as Record<string, unknown>).error;
	if (typeof error !== "object" || error === null) return null;
	const code = (error as Record<string, unknown>).code;
	return typeof code === "string" ? code : null;
}

/**
 * True when Herdr refused a start because the pane holds no available shell.
 *
 * The command `herdr agent start` answers with the error `agent_pane_busy`
 * when the shell of the pane is not ready. Herdr sends no byte to the pane
 * then, so a retry starts no second program.
 */
export function isBusyFailure(failure: string): boolean {
	const code = errorCodeOf(failure);
	if (code !== null) return code === AGENT_PANE_BUSY;
	return failure.includes(AGENT_PANE_BUSY);
}

/**
 * Start the worker program in a pane that Herdr opened.
 *
 * Herdr starts the program of the kind and passes the arguments after `--`
 * to it. Every argument stays one argv element, so a task with spaces,
 * quotes and `$(...)` keeps its shape.
 *
 * A start that Herdr refuses with the error `agent_pane_busy` is retried,
 * because the shell of the pane can need a moment. Any other refusal ends
 * the start at once, because that refusal names a real problem.
 *
 * The function returns the refusal of Herdr unchanged, or null when the
 * program started.
 */
export async function startAgentProgram(
	rt: WorkerRuntime,
	paneId: string,
	job: Job,
	kind: "omp" | "claude" | "agy",
	args: string[],
	bound: AgentStartBound = DEFAULT_AGENT_START_BOUND,
): Promise<string | null> {
	let attempts = 0;
	let first: string | null = null;
	for (;;) {
		const res = await rt.herdr(["agent", "start", job.id, "--kind", kind, "--pane", paneId, "--", ...args]);
		attempts += 1;
		if (res.code === 0) return null;
		const failure = describeFailure(res);
		first ??= failure;
		if (!isBusyFailure(failure)) return failure;
		/* The bound of the retry ends the wait. The text of the first
		   refusal is the text of the failure, because every refusal of a
		   busy pane names the same cause. */
		if (agentStartAction(attempts, bound) === "fail") return first;
		await delay(bound.intervalMs);
	}
}

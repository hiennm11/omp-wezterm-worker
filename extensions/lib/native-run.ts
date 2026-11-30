/**
 * The state of a run that talks to a native backend.
 *
 * Two native backends exist today: Claude Code CLI and the Antigravity CLI.
 * Both report through their own bridge, and both keep their state in the
 * runtime. The state has different fields, so the module gives each caller
 * the one value that it needs.
 *
 * The usage of the Antigravity CLI is missing, because the program reports no
 * token count. The status shows the value `unknown` for that run. The
 * extension never writes a zero.
 */

import { readAgyCycle } from "./agy-cycle.ts";
import { readBackend } from "./backend.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The usage of a native run. A run of the Antigravity CLI has none. */
export interface NativeRunUsage {
	/** True when the run reported the counts of its tokens. */
	measured: boolean;
}

/**
 * The usage of a native run.
 *
 * A run of the Antigravity CLI reports no token count, so its usage stays
 * missing. A run of Claude Code reports the counts of its turns.
 */
export function nativeRunUsage(rt: WorkerRuntime, jobId: string): NativeRunUsage {
	if (rt.agyStates.has(jobId)) return { measured: false };
	return { measured: rt.claudeStates.has(jobId) };
}

/**
 * The number of the instruction cycles of a native run.
 *
 * A run of the Antigravity CLI counts the cycles that the hooks of its
 * session opened. A run of Claude Code counts the turns that its mod
 * reported. A finished run holds its count on the job.
 */
export function nativeRunCycles(
	rt: WorkerRuntime,
	job: { id: string; sessionDir: string; nativeCycles?: number },
): number {
	const agy = rt.agyStates.get(job.id);
	if (agy) {
		const cycle = readAgyCycle(job.sessionDir);
		return cycle === null ? 0 : 1;
	}
	return rt.claudeStates.get(job.id)?.cycles.length ?? job.nativeCycles ?? 0;
}

/**
 * The summary of the native state of a run, or null when the run has none.
 *
 * A run of the Antigravity CLI names its cycle and its open calls. A run of
 * Claude Code names its cycle, its open calls and its open permission
 * requests.
 */
export function nativeRunSummary(rt: WorkerRuntime, job: { id: string; sessionDir: string }): string | null {
	const agy = rt.agyStates.get(job.id);
	if (agy) {
		const cycle = readAgyCycle(job.sessionDir);
		return (
			`cycle ${cycle?.cycleId ?? "-"}, ${agy.openCalls.size} open call(s)` +
			(cycle !== null && cycle.closedAt !== null ? ", cycle closed" : "")
		);
	}
	const state = rt.claudeStates.get(job.id);
	if (!state) return null;
	return (
		`cycle ${state.currentCycleId ?? "-"}, ${state.openCalls.size} open call(s), ` +
		`${state.openApprovals.size} open approval(s), ${state.reports.length} report(s)`
	);
}

/**
 * True when the run talks to a native backend.
 *
 * The extension reads the native state of such a run instead of a
 * transcript.
 */
export function isNativeRun(job: { backend?: unknown }): boolean {
	return readBackend(job) !== "omp";
}

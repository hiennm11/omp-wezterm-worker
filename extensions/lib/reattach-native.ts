/**
 * The re-attachment of a native worker after a restart.
 *
 * A restart loses the memory of a native run. The new owner must give the
 * worker a bridge again. The worker finds the new bridge through the handover
 * file of its session directory, and it follows it on its next poll.
 *
 * The worker sends a run snapshot to the new owner. The snapshot names the
 * cycle of the run, the instruction that waits, the calls that run and the
 * permission requests that wait.
 *
 * The new owner loads open rows and then replays saved background observations.
 * These observations settle only rows with matching run and call evidence.
 *
 * The counts of the usage start at the restart. The usage of a restored run
 * is partial, because the turns before the restart stay unmeasured.
 */

import { writeHandover } from "./bridge-handover.ts";
import { startBridge } from "./claude-bridge.ts";
import { type ClaudeRunState, createClaudeRunState } from "./claude-run-state.ts";
import { outstandingExecutions } from "./executions.ts";
import type { Job } from "./job.ts";
import { observeNative } from "./native-ledger.ts";
import { readObservations } from "./observation-store.ts";
import { readReports } from "./report-store.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * Give a native worker a bridge, a run state and a handover again.
 *
 * The function throws when the bridge cannot start or when the handover file
 * cannot be written. It then leaves the runtime without an entry for the run,
 * so the caller can fail the worker.
 */
export async function reattachNative(rt: WorkerRuntime, job: Job): Promise<void> {
	const state = restoreRunState(rt, job);
	const bridge = await startBridge(
		job.id,
		(observation) => {
			observeNative(rt, state, job.id, observation);
		},
		job.sessionDir,
	);
	rt.claudeStates.set(job.id, state);
	rt.bridges.set(job.id, bridge);
	try {
		/* The worker reads the handover file on every poll. A new owner
		   writes it again, so the worker follows the new bridge. */
		writeHandover(job.sessionDir, { url: bridge.baseUrl, token: bridge.token });
	} catch (error) {
		rt.bridges.delete(job.id);
		rt.claudeStates.delete(job.id);
		await bridge.close();
		throw error;
	}
}

/**
 * Build the run state of a restored run.
 *
 * The rows of the run survive the restart. An open row names a call that
 * still runs, so the new state must hold it as an open call. Saved observations
 * then settle the state and ledger from durable evidence.
 */
export function restoreRunState(rt: WorkerRuntime, job: Job): ClaudeRunState {
	const state = createClaudeRunState(job.id);
	state.sessionId = job.nativeSessionId ?? null;
	state.usage.restoredAt = Date.now();
	for (const row of outstandingExecutions(rt.openDb(), job.id)) {
		if (row.state !== "open") continue;
		if (row.callId === null || row.toolName === null) continue;
		state.openCalls.set(row.callId, row.toolName);
	}
	for (const observation of readObservations(job.sessionDir, job.id)) {
		observeNative(rt, state, job.id, observation, true);
	}
	/* A report that arrived while no owner held the task is in the report
	   file. The new owner reads it, so the report of the worker is not
	   lost. */
	for (const report of readReports(job.sessionDir, job.id)) {
		state.reports.push({
			cycleId: report.cycleId ?? null,
			state: report.state,
			result: report.result,
			needs: report.needs ?? null,
		});
	}
	return state;
}

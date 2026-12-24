/**
 * The re-attachment of an Antigravity CLI worker after a restart.
 *
 * A restart loses the memory of a native run. The new owner must give the
 * worker a bridge again. The worker finds the new bridge through the handover
 * file of its session directory, and it follows it on its next poll.
 *
 * The report file of the session directory holds the reports of the run. The
 * new owner reads them, so the report of the worker is not lost.
 */

import { agyLedgerWriter, blockingExecutions } from "./agy-ledger.ts";
import { applyAgyObservation, createAgyRunState, trackAgyOpenCall } from "./agy-run-state.ts";
import { writeHandover } from "./bridge-handover.ts";
import { startBridge } from "./claude-bridge.ts";
import { executionsOfRun } from "./executions.ts";
import type { Job } from "./job.ts";
import { readObservations } from "./observation-store.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * Give an Antigravity CLI worker a bridge, a run state and a handover again.
 *
 * The function throws when the bridge cannot start or when the handover file
 * cannot be written. It then leaves the runtime without an entry for the run,
 * so the caller can fail the worker.
 */
export async function reattachAgy(rt: WorkerRuntime, job: Job): Promise<void> {
	const state = restoreAgyRunState(rt, job);
	const bridge = await startBridge(
		job.id,
		(observation) => {
			applyAgyObservation(state, observation);
		},
		job.sessionDir,
	);
	rt.agyStates.set(job.id, state);
	rt.bridges.set(job.id, bridge);
	try {
		/* The worker reads the handover file on every poll. A new owner
		   writes it again, so the worker follows the new bridge. */
		writeHandover(job.sessionDir, { url: bridge.baseUrl, token: bridge.token });
	} catch (error) {
		rt.bridges.delete(job.id);
		rt.agyStates.delete(job.id);
		await bridge.close();
		throw error;
	}
}

/**
 * Build the run state of a restored run.
 *
 * The rows of the run survive the restart. An open row names a call that
 * still runs, so the new state must hold it as an open call. The saved
 * observations then settle the state and the ledger from durable evidence.
 *
 * The state carries the writer of the ledger, so the replayed observations
 * write their rows and every later observation of the worker does the same.
 */
export function restoreAgyRunState(rt: WorkerRuntime, job: Job) {
	let replaying = true;
	const state = createAgyRunState(
		job.id,
		agyLedgerWriter(rt, job.id, () => replaying),
	);
	try {
		for (const row of blockingExecutions(executionsOfRun(rt.openDb(), job.id))) {
			if (row.state !== "open") continue;
			if (row.callId === null || row.toolName === null) continue;
			trackAgyOpenCall(state, row.callId, row.toolName);
		}
		for (const observation of readObservations(job.sessionDir, job.id)) {
			applyAgyObservation(state, observation);
		}
	} finally {
		replaying = false;
	}
	return state;
}

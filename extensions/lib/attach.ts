/**
 * The supervision of a worker that this session takes over.
 *
 * A session that owns a worker must watch it. The startup handler and the
 * takeover tool both attach to a worker, so the code of the attachment lives
 * here and both callers use it.
 */

import { monitorAgyJob } from "./agy-monitor.ts";
import { isUnimplementedBackend, readBackend, unimplementedRunRefusal } from "./backend.ts";
import { isDatabaseLockedError } from "./db.ts";
import type { Job } from "./job.ts";
import { settleDetachedAgyJob, settleDetachedJob, stopJob } from "./lifecycle.ts";
import { monitorJob, monitorNativeJob } from "./monitor.ts";
import { paneState } from "./pane.ts";
import { reattachAgy } from "./reattach-agy.ts";
import { reattachNative } from "./reattach-native.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * Watch a worker that this session owns.
 *
 * A monitor only makes sense while the pane still exists. A pane that was
 * closed by the user ends the worker instead of hanging forever. An
 * unreadable pane list keeps the monitor, which retries any pending stop.
 *
 * A native worker needs a bridge of its own. A new owner starts one and
 * writes the handover file again, so the worker follows it. A worker that
 * cannot be attached again is stopped, because a worker without a supervisor
 * keeps running.
 */
export async function attachWorker(rt: WorkerRuntime, job: Job, notify: (job: Job) => void): Promise<void> {
	const pane = job.paneId === null ? "gone" : await paneState(rt, job);
	if (pane === "gone") {
		/* A worker of the Antigravity CLI writes no OMP transcript, so its
		   evidence lives in its own files. */
		if (readBackend(job) === "agy") await settleDetachedAgyJob(rt, job);
		else await settleDetachedJob(rt, job);
		/* The worker ended and the main session must learn it. The recovery
		   of a later start cannot deliver it, because the recovery of the
		   start that attached the worker already ran. */
		notify(job);
		return;
	}
	const backend = readBackend(job);
	if (backend === "omp") {
		monitorJob(rt, job, notify);
		return;
	}
	/* A worker of the Antigravity CLI reports through its own bridge and
	   through the report file of its session directory. The bridge of the run
	   is new, so the worker finds it through the handover file. */
	if (backend === "agy") {
		try {
			await reattachAgy(rt, job);
		} catch (error) {
			if (isDatabaseLockedError(error)) throw error;
			const message = error instanceof Error ? error.message : String(error);
			const outcome = await stopJob(
				rt,
				job,
				"failed",
				`The Antigravity CLI worker could not be attached again: ${message}`,
			);
			if (!outcome.stopped) monitorAgyJob(rt, job, notify);
			return;
		}
		monitorAgyJob(rt, job, notify);
		return;
	}
	/* A run of a backend that is not implemented has no bridge and no
	   launch. The extension never runs it as another backend. */
	if (isUnimplementedBackend(job)) {
		await stopJob(
			rt,
			job,
			"failed",
			unimplementedRunRefusal(job) ?? "The backend of this worker is not implemented.",
		);
		notify(job);
		return;
	}
	try {
		await reattachNative(rt, job);
	} catch (error) {
		if (isDatabaseLockedError(error)) throw error;
		const message = error instanceof Error ? error.message : String(error);
		/* A worker without a supervisor keeps running. A failed
		   re-attachment therefore stops the worker. The stop waits for the
		   pane to close, so the ledger closes only after the worker died. */
		const outcome = await stopJob(
			rt,
			job,
			"failed",
			`The native worker could not be attached again: ${message}`,
		);
		if (!outcome.stopped) monitorNativeJob(rt, job, notify);
		return;
	}
	monitorNativeJob(rt, job, notify);
}

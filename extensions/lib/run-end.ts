/**
 * Transactional end of a worker run.
 *
 * The database comes first: the final fields, the result event and the run row
 * commit together in one `db.write` transaction before any `await`. On failure
 * of a monitored run, memory rolls back so a later poll can try again. For an
 * unmonitored run (such as a failed launch), a lock error keeps the final state
 * in memory and queues the database write for retry so the run does not hold a
 * capacity slot forever.
 */

import { isDatabaseLockedError } from "./db.ts";
import { recordResultEvent } from "./events.ts";
import type { Job, JobStatus } from "./job.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { confirmStopIntent } from "./stop-intent.ts";
import { isPollPaused, scheduleWriteStep } from "./write-retry.ts";

export interface CommitRunEndOptions {
	/** Stop intent id to confirm inside the same end-of-run transaction. */
	stopIntentId?: string;
}

/** True when `rt.monitors` holds an active poll timer for `jobId`. */
function hasMonitor(rt: WorkerRuntime, jobId: string): boolean {
	return rt.monitors.has(jobId) || rt.monitors.has(`${jobId}:reports`);
}

/**
 * Commit the end of a run in one database transaction before the first `await`.
 *
 * Sets `status`, `error`, `result`, `finishedAt` and `pendingStop = null` on
 * `job`, creates the result event for `completed` and `failed`, confirms any
 * stop intent, and writes the run row.
 */
export function commitRunEnd(
	rt: WorkerRuntime,
	job: Job,
	status: JobStatus,
	error: string | null,
	result: string | null,
	options?: CommitRunEndOptions,
): void {
	const previous = {
		status: job.status,
		error: job.error,
		result: job.result,
		finishedAt: job.finishedAt,
		pendingStop: job.pendingStop,
	};
	const finishedAt = Date.now();

	job.status = status;
	job.error = error;
	job.result = result;
	job.finishedAt = finishedAt;
	job.pendingStop = null;

	const writeDb = () => {
		const db = rt.openDb();
		db.write(() => {
			if (options?.stopIntentId) {
				confirmStopIntent(db, options.stopIntentId, finishedAt);
			}
			if (status === "completed" || status === "failed") {
				recordResultEvent(db, job.id, finishedAt);
			}
			rt.persist();
		});
	};

	if (!hasMonitor(rt, job.id) && isPollPaused(rt)) {
		scheduleWriteStep(rt, `run-end:${job.id}`, () => {
			writeDb();
		});
		return;
	}

	try {
		writeDb();
	} catch (e) {
		if (hasMonitor(rt, job.id)) {
			job.status = previous.status;
			job.error = previous.error;
			job.result = previous.result;
			job.finishedAt = previous.finishedAt;
			job.pendingStop = previous.pendingStop;
			throw e;
		}
		if (isDatabaseLockedError(e)) {
			rt.pausePolls();
			scheduleWriteStep(rt, `run-end:${job.id}`, () => {
				writeDb();
			});
			return;
		}
		throw e;
	}
}

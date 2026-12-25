/**
 * Settling the result event of a launch that failed before it started.
 *
 * The spawn and resume tools return a launch failure in their tool reply.
 * Settling the result event stops recovery from delivering that failure a
 * second time.
 */

import { recordHandling, recordResultEvent } from "./events.ts";
import { generationOf } from "./owner.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { runWriteStep } from "./write-retry.ts";

const REPORTED_FAILURE_NOTE = "Launch failure reported in the tool reply.";

/**
 * Settle the result event of a failed launch as accepted.
 *
 * Creates the result event when none exists and records its handling in one
 * transaction. Runs through `runWriteStep` so a locked database does not
 * break the tool reply.
 */
export function settleReportedFailure(rt: WorkerRuntime, jobId: string): void {
	runWriteStep(rt, `reported-failure:${jobId}`, () => {
		const db = rt.openDb();
		const now = Date.now();
		db.write(() => {
			const event = recordResultEvent(db, jobId, now);
			recordHandling(
				db,
				event.id,
				"accepted",
				REPORTED_FAILURE_NOTE,
				rt.sessionId,
				generationOf(rt, jobId),
				now,
			);
		});
	});
}

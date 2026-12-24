/**
 * The report of a native run.
 *
 * A native worker writes no OMP transcript. Its report lands in the same
 * file that an OMP worker writes, so a later reader finds both in one place.
 */

import type { Job } from "./job.ts";
import { appendReport, readReports } from "./report-store.ts";

/**
 * Save the report of a native run beside the run.
 *
 * The report is the evidence of the completion. A report that cannot be
 * written does not stop the run, because the file is a convenience. A retry
 * after a database lock must not append a second identical report.
 */
export function persistNativeReport(
	job: Job,
	report: { cycleId: string | null; state: string; result: string | null; needs: string | null },
): void {
	if (report.state !== "completed") return;
	try {
		const existing = readReports(job.sessionDir, job.id);
		if (
			existing.some(
				(entry) =>
					entry.state === "completed" &&
					(entry.cycleId ?? null) === report.cycleId &&
					entry.result === report.result,
			)
		) {
			return;
		}
		appendReport(job.sessionDir, {
			runId: job.id,
			cycleId: report.cycleId,
			state: "completed",
			result: report.result,
			dependency: null,
			resumeCondition: null,
			needs: null,
			detail: null,
		});
	} catch {
		/* the completion still holds; the file is a convenience */
	}
}

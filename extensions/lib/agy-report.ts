/**
 * The report of an Antigravity CLI worker.
 *
 * A report binds to its run and to its instruction cycle. A report of an
 * older cycle never finishes newer work. The rule reuses the model of the
 * report and the decision of the reports, so the main session reads the
 * same replies as for the other backends.
 */

import type { WorkerReport } from "./report-model.ts";

/**
 * The reports of a run that belong to the current instruction cycle.
 *
 * A report names the cycle that produced it. A report of another cycle stays
 * in the file as evidence, and it never decides the state of the run.
 *
 * A run without a cycle accepts the report that names no cycle. A run with a
 * cycle accepts no report without one, because such a report cannot prove
 * that it belongs to the work that runs now.
 */
export function agyReportsOfCycle(reports: WorkerReport[], cycleId: string | null): WorkerReport[] {
	if (cycleId === null) {
		return reports.filter((report) => report.cycleId === null || report.cycleId === undefined);
	}
	return reports.filter((report) => report.cycleId === cycleId);
}

/**
 * The report that the run may act on, or null when it has none.
 *
 * The report of the current cycle wins. A report of an older cycle never
 * finishes newer work. A run without a cycle accepts the last report.
 */
export function agyBoundReport(reports: WorkerReport[], cycleId: string | null): WorkerReport | null {
	const ofCycle = agyReportsOfCycle(reports, cycleId);
	return ofCycle.at(-1) ?? null;
}

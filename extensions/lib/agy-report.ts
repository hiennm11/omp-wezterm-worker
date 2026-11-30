/**
 * The report of an Antigravity CLI worker.
 *
 * A report binds to its run and to its instruction cycle. A report of an
 * older cycle never finishes newer work. The rule reuses the model of the
 * report and the decision of the reports, so the main session reads the
 * same replies as for the other backends.
 */

import { reportState, type TaskState } from "./report-decision.ts";
import type { WorkerReport } from "./report-model.ts";

/** The state of the reports of the current cycle of a run. */
export interface AgyReportDecision {
	/** The state that the reports of the cycle prove. */
	state: TaskState;
	/** The result of the last completed report, when there is one. */
	result: string | null;
	/** The number of the reports of the cycle. */
	count: number;
}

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

/**
 * The state that the reports of the current cycle prove.
 *
 * The function reuses the decision of the report store, so the state of a
 * worker of this backend reads like the state of a worker of OMP.
 */
export function agyReportDecision(reports: WorkerReport[], cycleId: string | null): AgyReportDecision {
	const ofCycle = agyReportsOfCycle(reports, cycleId);
	const { state, result } = reportState(ofCycle);
	return { state, result, count: ofCycle.length };
}

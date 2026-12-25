/**
 * The decision that the reports of a worker produce.
 *
 * A report is the only evidence that proves a task state. The decision is a
 * pure function of the reports and the call ledger, so a test can check it
 * without a pane.
 */

import type { CallLedger } from "./calls.ts";
import { cycleEnd, cycleEvidenceId } from "./cycle.ts";
import type { WorkerReport } from "./report-model.ts";

/** The task state that the reports prove. */
export type TaskState = "working" | "waiting" | "needs_input" | "completed" | "unknown";

/** The decision that the reports produce. */
export interface ReportDecision {
	/** The state that the last valid report proves. */
	state: TaskState;
	/** The result of the last completed report, when there is one. */
	result: string | null;
	/** The decision or information that the worker needs, for a needs_input report. */
	needs: string | null;
	/** The condition that needs an intervention, or null. */
	condition: "missing_report" | "idle_after_working" | "needs_input" | null;
	/** The evidence id of the cycle that the decision looks at. */
	evidenceId: string;
}

/**
 * The state of the reports.
 *
 * A report of an unknown state does not prove anything. The last valid report
 * wins.
 */
export function reportState(reports: WorkerReport[]): {
	state: TaskState;
	result: string | null;
	needs: string | null;
} {
	let state: TaskState = "unknown";
	let result: string | null = null;
	let needs: string | null = null;
	for (const report of reports) {
		if (report.state === "completed") {
			state = "completed";
			result = report.result;
			needs = null;
			continue;
		}
		if (report.state === "needs_input") {
			state = "needs_input";
			result = null;
			needs = report.needs;
			continue;
		}
		if (report.state === "working" || report.state === "waiting") {
			state = report.state;
			result = null;
			needs = null;
		}
	}
	return { state, result, needs };
}

/**
 * Decide the state of a run from its reports and its transcript.
 *
 * A cycle that holds a report needs no intervention. A cycle that holds no
 * report needs one. Ordinary text after a report does not remove it.
 */
export function decideFromReports(ledger: CallLedger, reports: WorkerReport[]): ReportDecision {
	const evidenceId = cycleEvidenceId(ledger);
	const { state, result, needs } = reportState(reports);
	const hasReport = state !== "unknown";

	// A worker that reports needs_input needs an owner decision at once,
	// regardless of whether the cycle has ended.
	if (state === "needs_input") {
		return { state, result, needs, condition: "needs_input", evidenceId };
	}

	// A cycle with an open call has not ended. The worker is still working.
	const end = cycleEnd(ledger);
	if (end.kind === "open") {
		return { state, result, needs, condition: null, evidenceId };
	}

	// A cycle with a thinking model has not ended. The worker is still working.
	if (end.kind === "thinking") {
		return { state, result, needs, condition: null, evidenceId };
	}

	// A report inside the cycle satisfies the report rule.
	if (hasReport) {
		// A working report followed by a verified idle execution is a
		// separate condition. It creates its own event.
		if (state === "working" && end.kind === "terminal") {
			return { state, result, needs, condition: "idle_after_working", evidenceId };
		}
		return { state, result, needs, condition: null, evidenceId };
	}

	return { state, result, needs, condition: "missing_report", evidenceId };
}

/**
 * The reason a completion report cannot be accepted, or null.
 *
 * Known outstanding execution blocks completion. An unknown execution
 * blocks it too, because the supervisor cannot prove that the work finished.
 * The named rows tell the owner which job to act on.
 */
export function completionBlocker(outstanding: number, unknown: number, named: string[] = []): string | null {
	if (unknown > 0) {
		return `${unknown} execution(s) have no settlement evidence. The owner must resolve them.${namedText(named)}`;
	}
	if (outstanding > 0) {
		return `${outstanding} execution(s) are still outstanding.${namedText(named)}`;
	}
	return null;
}

/**
 * The text that names the rows that the owner must act on.
 *
 * The text is empty when no row names a job.
 */
function namedText(named: string[]): string {
	if (named.length === 0) return "";
	return ` The owner must act on: ${named.join(" ")}`;
}

/** Describe a `completion_blocked` event for the wake message of the owner. */
export function formatCompletionBlocked(payload: string | null): string {
	let blocker: string | null = null;
	if (payload !== null) {
		try {
			const parsed = JSON.parse(payload) as { blocker?: unknown };
			if (typeof parsed.blocker === "string" && parsed.blocker.trim().length > 0) {
				blocker = parsed.blocker;
			}
		} catch {
			/* fall through to the generic line */
		}
	}
	const head =
		blocker !== null ? `The completion report is blocked: ${blocker}` : "The completion report is blocked.";
	return `${head}\nSteer the worker with wezterm_worker_steer or cancel it with wezterm_worker_cancel.`;
}

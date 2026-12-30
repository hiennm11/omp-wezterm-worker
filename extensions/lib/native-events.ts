/**
 * The events of a worker that runs a native backend.
 *
 * A native worker reports its state through its own bridge. The supervisor
 * turns the native observations into the events that the owner handles.
 *
 * The events keep the identity of the run. The key joins the run, the cycle
 * and the condition, so a recovery finds the event that exists.
 */

import { approvalEventPayload, shouldRaiseApproval } from "./approval-wake.ts";
import type { ClaudeRunState } from "./claude-run-state.ts";
import { settleCycleEvents } from "./cycle-event.ts";
import { type CycleState, cycleInterventionCondition, nativeReportCondition } from "./cycle-state.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey, resolveObsoleteEvent } from "./events.ts";
import type { Job } from "./job.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * The condition that a permission request raises.
 *
 * A permission request is its own condition. The person answers it in the
 * pane, and the owner must know that the worker waits.
 */
export const PERMISSION_CONDITION = "permission_request";

/**
 * The condition that a report without a cycle raises.
 *
 * A report that names no cycle proves nothing about the work that runs now.
 * The owner must know that the worker sent a report that the supervisor
 * cannot use.
 */
export const MISSING_REPORT_CONDITION = "missing_report";

/**
 * The evidence id of a report without a cycle.
 *
 * The id is stable, so a second report without a cycle finds the event that
 * exists and creates no second event.
 */
const MISSING_REPORT_EVIDENCE_ID = "report-without-cycle";

/**
 * Record the events of a native run.
 *
 * The function creates the event of a permission request once. It resolves
 * the event when the request settles. A repeated observation never creates a
 * second event.
 *
 * The function creates the event of a report without a cycle once. A report
 * that names a cycle proves nothing about the work that runs now, so the
 * owner must see it.
 */
export function recordNativeEvents(
	rt: WorkerRuntime,
	runId: string,
	state: ClaudeRunState,
	now: number,
): void {
	for (const [callId, tool] of state.openApprovals) {
		const meta = state.approvalMeta.get(callId);
		if (meta?.openedAt === undefined || !shouldRaiseApproval(meta.openedAt, now)) continue;
		const evidenceId = `approval-${callId}`;
		const key = eventKey(runId, evidenceId, PERMISSION_CONDITION);
		raiseEvent(
			rt,
			{
				id: `ev-${runId}-${evidenceId}-${PERMISSION_CONDITION}`,
				key,
				runId,
				kind: PERMISSION_CONDITION,
				condition: PERMISSION_CONDITION,
				payload: approvalEventPayload(callId, tool, meta),
				actionable: true,
			},
			now,
		);
	}
	if (state.reports.some((report) => report.cycleId === null)) {
		const evidenceId = MISSING_REPORT_EVIDENCE_ID;
		const key = eventKey(runId, evidenceId, MISSING_REPORT_CONDITION);
		raiseEvent(
			rt,
			{
				id: `ev-${runId}-${evidenceId}-${MISSING_REPORT_CONDITION}`,
				key,
				runId,
				kind: MISSING_REPORT_CONDITION,
				condition: MISSING_REPORT_CONDITION,
				payload: null,
				actionable: true,
			},
			now,
		);
	}
	for (const callId of [...state.resolvedApprovals.keys()]) {
		const evidenceId = `approval-${callId}`;
		resolveObsoleteEvent(
			rt.openDb(),
			runId,
			evidenceId,
			PERMISSION_CONDITION,
			"The person resolved the permission request in the pane.",
			now,
		);
		state.resolvedApprovals.delete(callId);
	}
}

/** Build the cycle state of a Claude Code run for the shared stall rules. */
export function claudeCycleState(
	state: ClaudeRunState,
	previous: CycleState | null,
	now: number,
): CycleState {
	const evidenceId = state.currentCycleId ?? "claude-no-cycle";
	const open = state.openCalls.size > 0;
	const closed = state.currentCycleId !== null && state.completedTurns.has(state.currentCycleId) && !open;
	const closedSince = closed
		? previous && previous.evidenceId === evidenceId && previous.closed
			? previous.closedSince
			: now
		: 0;
	return {
		evidenceId,
		terminalTurn: closed ? 1 : 0,
		closed,
		thinking: false,
		open,
		closedSince,
		lastEntryId: `activity-${state.lastActivityAt}`,
		lastEntryAt: state.lastActivityAt,
	};
}

/** Evaluate and settle the shared cycle events of a Claude Code run. */
export function settleClaudeCycleEvents(
	rt: WorkerRuntime,
	job: Job,
	state: ClaudeRunState,
	report: { state: string; needs: string | null } | null,
	previous: CycleState | null,
	now: number,
): CycleState {
	const cycle = claudeCycleState(state, previous, now);
	const condition = cycleInterventionCondition(
		cycle,
		report !== null,
		now,
		nativeReportCondition(report, cycle),
	);
	const payload = condition === "needs_input" ? (report?.needs ?? null) : null;
	settleCycleEvents(rt, job, cycle, condition, now, true, payload);
	return cycle;
}

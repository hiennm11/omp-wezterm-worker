/**
 * The settling of an instruction cycle.
 *
 * A cycle ends at a verified terminal assistant boundary. The boundary must
 * hold for a while, because the worker writes its report in the turn that
 * follows its answer. A cycle that ends too early creates an event that the
 * report then resolves.
 */

import type { CallLedger } from "./calls.ts";
import { cycleEnd, cycleEvidenceId } from "./cycle.ts";
import type { EventCondition } from "./events.ts";

/**
 * The state of one cycle, with the time it was seen.
 */
export interface CycleState {
	/** The evidence id of the cycle start. */
	evidenceId: string;
	/** The number of the terminal assistant message, or 0 while it is open. */
	terminalTurn: number;
	/** True when the cycle holds no open tool call. */
	closed: boolean;
	/** True when the model thinks: no tool call is open and the turn did not end. */
	thinking: boolean;
	/** True when a tool call is open and has not settled yet. */
	open: boolean;
	/**
	 * True when the program ended the cycle for good and no turn follows by itself.
	 * Only the Antigravity CLI sets it.
	 */
	fullyIdle?: boolean;
	/** True when the reminder of this run opened the cycle. */
	openedByReminder?: boolean;
	/** The time when the closed state was first seen. */
	closedSince: number;
	/** The last transcript entry id used by the thinking clock. */
	lastEntryId: string | null;
	/** The time when the last transcript entry occurred. */
	lastEntryAt: number;
}

/**
 * Read the state of the cycle of a transcript.
 *
 * The state keeps the time when the cycle closed. A report that arrives
 * later resolves the event of that cycle.
 */
export function readCycleState(
	ledger: CallLedger,
	previous: CycleState | null,
	now: number,
	openedByReminder = false,
): CycleState {
	const end = cycleEnd(ledger);
	const evidenceId = cycleEvidenceId(ledger);
	const closed = end.kind === "terminal";
	const thinking = end.kind === "thinking";
	const open = end.kind === "open";
	const terminalTurn = closed ? end.turn : 0;
	const lastEntryAt = ledger.lastEntryAt ?? now;
	if (!previous || previous.evidenceId !== evidenceId || previous.terminalTurn !== terminalTurn) {
		return {
			evidenceId,
			terminalTurn,
			closed,
			thinking,
			open,
			openedByReminder,
			closedSince: closed ? now : 0,
			lastEntryId: ledger.lastEntryId,
			lastEntryAt,
		};
	}
	if (previous.lastEntryId !== ledger.lastEntryId) {
		return {
			...previous,
			closed,
			thinking,
			open,
			openedByReminder,
			lastEntryId: ledger.lastEntryId,
			lastEntryAt,
		};
	}
	return { ...previous, closed, thinking, open, openedByReminder, closedSince: previous.closedSince };
}

export const CYCLE_THINKING_STALL_MS = 600_000;

/**
 * Matches the thinking stall limit so a silent open tool call and a silent
 * thinking turn share the same ten-minute threshold before alerting the owner.
 */
export const CYCLE_OPEN_CALL_STALL_MS = 600_000;

export function needsThinkingStall(state: CycleState, now: number): boolean {
	return state.thinking && state.lastEntryId !== null && now - state.lastEntryAt >= CYCLE_THINKING_STALL_MS;
}

export function needsOpenCallStall(state: CycleState, now: number): boolean {
	return state.open && state.lastEntryId !== null && now - state.lastEntryAt >= CYCLE_OPEN_CALL_STALL_MS;
}

/**
 * The time that a closed cycle must hold before it needs an intervention.
 *
 * The worker writes its report in the turn after its answer. The cycle must
 * hold for this long before the supervisor asks the owner for help.
 */
export const CYCLE_SETTLE_MS = 30_000;

/**
 * The reason a closed cycle needs an intervention, or null.
 *
 * A cycle that closed less than the settling time ago is still settling.
 * A cycle that holds a report needs no intervention.
 */
export function needsIntervention(state: CycleState, hasReport: boolean, now: number): boolean {
	if (hasReport) return false;
	if (!state.closed) return false;
	return now - state.closedSince >= CYCLE_SETTLE_MS;
}

export function nativeReportCondition(
	report: { state: string } | null,
	cycle: CycleState,
): EventCondition | null {
	if (report?.state === "needs_input") return "needs_input";
	if (report?.state === "working" && cycle.closed) return "idle_after_working";
	return null;
}

export function cycleInterventionCondition(
	state: CycleState,
	hasReport: boolean,
	now: number,
	settledCondition: EventCondition | null,
): EventCondition | null {
	if (settledCondition === "needs_input") return "needs_input";
	if (needsThinkingStall(state, now)) return "thinking_stall";
	if (needsOpenCallStall(state, now)) return "open_call_stall";
	if (settledCondition === "idle_after_working") {
		return needsIntervention(state, false, now) ? "idle_after_working" : null;
	}
	return needsIntervention(state, hasReport, now) ? settledCondition : null;
}

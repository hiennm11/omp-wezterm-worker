/**
 * The event of a cycle that needs an intervention.
 *
 * The monitor raises the event and settles the events that the transcript
 * made obsolete. This module holds both steps, so the monitor stays small.
 */

import type { CycleState } from "./cycle-state.ts";
import { raiseEvent } from "./event-wake.ts";
import type { EventCondition } from "./events.ts";
import { eventKey, eventsOfRun, readHandling, recordHandling, resolveObsoleteEvent } from "./events.ts";
import type { Job } from "./job.ts";
import type { WorkerRuntime } from "./runtime.ts";

const STALL_CONDITIONS: readonly EventCondition[] = ["thinking_stall", "open_call_stall"];

/**
 * The evidence id of an event of one condition.
 *
 * A stall can happen again in the same cycle, after the worker made
 * progress. The id of the last transcript entry names each stall. The other
 * conditions belong to the whole cycle.
 */
export function eventEvidenceId(cycle: CycleState, condition: EventCondition): string {
	if (STALL_CONDITIONS.includes(condition) && cycle.lastEntryId !== null) {
		return `${cycle.evidenceId}@${cycle.lastEntryId}`;
	}
	return cycle.evidenceId;
}

/**
 * Raise the event of a cycle, and settle the events that the transcript made obsolete.
 *
 * The flag `keepMissingReport` keeps the event of the cycle. A cycle that
 * waits for a reminder must not lose its event, because no report arrived.
 */
export function settleCycleEvents(
	rt: WorkerRuntime,
	job: Job,
	cycle: CycleState,
	condition: EventCondition | null,
	now: number,
	keepMissingReport = false,
	payload: string | null = null,
): void {
	if (condition) {
		const evidenceId = eventEvidenceId(cycle, condition);
		raiseEvent(
			rt,
			{
				id: `ev-${job.id}-${evidenceId}-${condition}`,
				key: eventKey(job.id, evidenceId, condition),
				runId: job.id,
				kind: condition,
				condition,
				payload,
				actionable: true,
			},
			now,
		);
	}
	const db = rt.openDb();
	if (cycle.lastEntryId !== null) {
		// A new transcript entry changes lastEntryId, so looking up only the current
		// eventEvidenceId would miss the stall recorded under the previous entry id.
		const runEvents = eventsOfRun(db, job.id);
		for (const stall of STALL_CONDITIONS) {
			const activeId = condition === stall ? `ev-${job.id}-${eventEvidenceId(cycle, stall)}-${stall}` : null;
			for (const event of runEvents) {
				if (event.condition !== stall || event.id === activeId) continue;
				if (readHandling(db, event.id)) continue;
				recordHandling(db, event.id, "accepted", "The transcript changed after the stall.", null, null, now);
			}
		}
	}
	if (!keepMissingReport && condition !== "missing_report" && condition !== "idle_after_working") {
		resolveObsoleteEvent(
			db,
			job.id,
			cycle.evidenceId,
			"missing_report",
			"The worker reported its task state.",
			now,
		);
	}
}

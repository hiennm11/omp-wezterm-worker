/**
 * Waking the owner when a completion report stays blocked.
 *
 * A worker can report `completed` while an execution row or native turn still
 * blocks completion. The monitor waits `COMPLETION_BLOCKED_MS` before raising
 * one `completion_blocked` event for that cycle, so transient blockers settle
 * on their own without waking the owner.
 */

import { agyBoundReportOf } from "./agy-lifecycle.ts";
import { readBackend } from "./backend.ts";
import { type ClaudeRunState, claudeBoundReport, claudeCompletionBlocker } from "./claude-run-state.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey, eventsOfRun, readHandling, recordHandling } from "./events.ts";
import type { Job } from "./job.ts";
import { completionBlockerOf, transcriptOf } from "./ledger-sync.ts";
import { persistNativeReport } from "./native-report.ts";
import { reportsOfCycle } from "./report-binding.ts";
import { reportState } from "./report-decision.ts";
import { readReports } from "./report-store.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { readTranscriptCached } from "./transcript-cache.ts";

/** How long a completion report may stay blocked before the owner wakes. */
export const COMPLETION_BLOCKED_MS = 120_000;

/** The tracked start time of a blocked completion report in one cycle. */
export interface BlockedCompletionState {
	evidenceId: string;
	blockedSince: number;
}

/** The pure decision for one poll of a blocked completion report. */
export interface BlockedCompletionDecision {
	state: BlockedCompletionState | null;
	raise: boolean;
	keepEventId: string | null;
}

/**
 * Decide whether a blocked completion report should raise an event or settle
 * earlier events.
 *
 * The clock starts when the cycle first shows a `completed` report with a
 * blocker. Changing the cycle, clearing the blocker, or receiving a different
 * report state resets the clock.
 */
export function decideBlockedCompletion(
	previous: BlockedCompletionState | null,
	evidenceId: string,
	completed: boolean,
	blocker: string | null,
	now: number,
	runId = "",
): BlockedCompletionDecision {
	if (!completed || blocker === null) {
		return { state: null, raise: false, keepEventId: null };
	}
	const keepEventId = runId ? `ev-${runId}-${evidenceId}-completion_blocked` : null;
	if (previous === null || previous.evidenceId !== evidenceId) {
		return {
			state: { evidenceId, blockedSince: now },
			raise: false,
			keepEventId,
		};
	}
	return {
		state: previous,
		raise: now - previous.blockedSince >= COMPLETION_BLOCKED_MS,
		keepEventId,
	};
}

/** Combine non-null blocker descriptions into one string, or null when none exist. */
export function joinBlockers(...blockers: Array<string | null>): string | null {
	const parts = blockers.filter((part): part is string => part !== null && part.length > 0);
	return parts.length > 0 ? parts.join(" ") : null;
}

/**
 * Track a blocked completion report across polls, raising one event per cycle
 * after `COMPLETION_BLOCKED_MS` and settling obsolete events when the blocker
 * clears, the cycle changes, or the report is no longer `completed`.
 */
export function watchBlockedCompletion(
	rt: WorkerRuntime,
	job: Job,
	evidenceId: string,
	completed: boolean,
	blocker: string | null,
	previous: BlockedCompletionState | null,
	now: number,
): BlockedCompletionState | null {
	const decision = decideBlockedCompletion(previous, evidenceId, completed, blocker, now, job.id);
	const db = rt.openDb();
	for (const event of eventsOfRun(db, job.id)) {
		if (event.condition !== "completion_blocked" || event.id === decision.keepEventId) continue;
		if (readHandling(db, event.id)) continue;
		recordHandling(
			db,
			event.id,
			"accepted",
			"The completion block cleared or the cycle changed.",
			null,
			null,
			now,
		);
	}
	if (decision.raise && blocker !== null) {
		raiseEvent(
			rt,
			{
				id: `ev-${job.id}-${evidenceId}-completion_blocked`,
				key: eventKey(job.id, evidenceId, "completion_blocked"),
				runId: job.id,
				kind: "completion_blocked",
				condition: "completion_blocked",
				payload: JSON.stringify({ blocker }),
				actionable: true,
			},
			now,
		);
	}
	return decision.state;
}

/**
 * Evaluate blocked completion against the execution ledger for OMP and
 * Antigravity CLI runs.
 */
export function watchLedgerBlockedCompletion(
	rt: WorkerRuntime,
	job: Job,
	evidenceId: string,
	completed: boolean,
	previous: BlockedCompletionState | null,
	now: number,
): { state: BlockedCompletionState | null; blocked: boolean } {
	const blocker = completed ? completionBlockerOf(rt.openDb(), job.id) : null;
	const next = watchBlockedCompletion(rt, job, evidenceId, completed, blocker, previous, now);
	return { state: next, blocked: blocker !== null };
}

/**
 * Evaluate blocked completion for a Claude Code run.
 *
 * Returns the updated watch state and whether a blocker still prevents
 * finishing the run. Open permission requests suppress `completion_blocked`
 * because they already raise their own event.
 */
export function watchNativeBlockedCompletion(
	rt: WorkerRuntime,
	job: Job,
	state: ClaudeRunState,
	evidenceId: string,
	completed: boolean,
	previous: BlockedCompletionState | null,
	now: number,
): { state: BlockedCompletionState | null; blocked: boolean } {
	const blocker = completed
		? joinBlockers(claudeCompletionBlocker(state), completionBlockerOf(rt.openDb(), job.id))
		: null;
	const next = watchBlockedCompletion(
		rt,
		job,
		evidenceId,
		completed,
		state.openApprovals.size > 0 ? null : blocker,
		previous,
		now,
	);
	return { state: next, blocked: blocker !== null };
}

/** Save an in-memory Claude Code completed report before a deadline stop closes the pane. */
export function persistClaudeReportForStop(rt: WorkerRuntime, job: Job): void {
	if (readBackend(job) !== "claude") return;
	const state = rt.claudeStates.get(job.id);
	const report = state ? claudeBoundReport(state) : null;
	if (report?.state === "completed") persistNativeReport(job, report);
}

/** Read the current cycle's completed report result for a deadline stop, or null. */
export function deadlineReportedResult(rt: WorkerRuntime, job: Job): string | null {
	const backend = readBackend(job);
	if (backend === "agy") {
		const report = agyBoundReportOf(job.sessionDir, job.id);
		return report?.state === "completed" ? (report.result ?? "") : null;
	}
	if (backend === "claude") {
		const state = rt.claudeStates.get(job.id);
		if (state) {
			const report = claudeBoundReport(state);
			return report?.state === "completed" ? (report.result ?? "") : null;
		}
		const report = readReports(job.sessionDir, job.id).at(-1) ?? null;
		return report?.state === "completed" && report.cycleId !== null ? (report.result ?? "") : null;
	}
	const file = transcriptOf(job);
	const cycleStartAt =
		file === null ? null : readTranscriptCached(rt.transcriptCache, file).ledger.lastUserEntryAt;
	const { state, result } = reportState(reportsOfCycle(readReports(job.sessionDir, job.id), cycleStartAt));
	return state === "completed" ? (result ?? "") : null;
}

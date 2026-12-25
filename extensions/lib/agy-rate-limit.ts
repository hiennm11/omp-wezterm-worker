/**
 * The rate limit of an Antigravity CLI worker.
 *
 * When an Antigravity CLI worker hits its quota, the program closes the cycle
 * with a `Stop` hook whose `error` field contains `RESOURCE_EXHAUSTED`. The
 * hook writes `stopError` and `closedAt` into the cycle file in one write so
 * the monitor cannot race ahead of the bridge observation.
 *
 * The decision is pure and anchors the reset time to `closedAt` so a restart
 * computes the same timestamp. Older open `rate_limited` events of the same
 * run resolve from the database when a new cycle opens.
 */

import type { AgyCycle } from "./agy-cycle.ts";
import { RATE_LIMIT_CONDITION, type RateLimitDecision, rateLimitEventId } from "./claude-rate-limit.ts";
import type { LifecycleDb } from "./db.ts";
import { pendingEvents, recordHandling } from "./events.ts";

const QUOTA_MARKER = "RESOURCE_EXHAUSTED";
const RESET_DURATION_RE = /Resets in\s+(?=\d+[hms])(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?/;

/** Parse the first `Resets in` duration in milliseconds, or null when absent. */
function parseResetDurationMs(text: string): number | null {
	const match = RESET_DURATION_RE.exec(text);
	if (!match) return null;
	const hours = match[1] ? Number(match[1]) : 0;
	const minutes = match[2] ? Number(match[2]) : 0;
	const seconds = match[3] ? Number(match[3]) : 0;
	return (hours * 3600 + minutes * 60 + seconds) * 1000;
}

/**
 * The rate-limit decision for a closed Antigravity CLI cycle.
 *
 * Returns null when the cycle is missing, open, or closed without a
 * `RESOURCE_EXHAUSTED` error. The reset time is anchored to `closedAt` so a
 * restart produces the same value.
 */
export function agyRateLimitDecision(cycle: AgyCycle | null): RateLimitDecision | null {
	if (cycle === null || cycle.closedAt === null) return null;
	const stopError = cycle.stopError ?? null;
	if (stopError === null || !stopError.includes(QUOTA_MARKER)) return null;
	const durationMs = parseResetDurationMs(stopError);
	return {
		limited: true,
		resetsAt: durationMs === null ? null : cycle.closedAt + durationMs,
		rateLimitType: null,
		apiErrorStatus: 429,
	};
}

/**
 * Resolve every open `rate_limited` event of an older cycle of the run.
 *
 * Reads from the database rather than memory so resolution still works after
 * a restart of the main session.
 */
export function resolveOlderAgyRateLimits(
	db: LifecycleDb,
	runId: string,
	currentCycleId: string,
	now: number,
): void {
	const currentId = rateLimitEventId(runId, currentCycleId);
	const open = pendingEvents(db).filter(
		(event) => event.runId === runId && event.condition === RATE_LIMIT_CONDITION && event.id !== currentId,
	);
	for (const event of open) {
		recordHandling(db, event.id, "accepted", "The worker started a new cycle.", null, null, now);
	}
}

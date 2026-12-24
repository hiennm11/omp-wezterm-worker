/**
 * Deferred retry for named database write steps after a lock error.
 *
 * Once a monitor stops after a run ends, no poll repeats the post-end steps.
 * A step that meets a lock starts the session poll pause, stays in
 * `rt.pendingWrites` and retries every `WRITE_RETRY_MS` until it succeeds.
 * A second step with the same name replaces the first one, and the timer
 * stops once the map is empty.
 */

import { isDatabaseLockedError } from "./db.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** How often waiting write steps retry after a database lock error. */
export const WRITE_RETRY_MS = 5000;

/**
 * Whether a waiting write step is safe to run during `session_shutdown`.
 *
 * - `"db"`: database persistence only (run-end, group release, ledger close,
 *   final persist, `markSent`, `markUncertain`). Safe to flush at shutdown.
 * - `"deliver"`: a result delivery or event wake that has not sent its message
 *   yet. Shutdown must never send into a closing session; the next start
 *   replays it instead.
 */
export type WriteStepKind = "db" | "deliver";

export interface PendingWriteStep {
	readonly kind: WriteStepKind;
	readonly fn: () => void;
}

/** True while the session is in its post-lock pause window. */
export function isPollPaused(rt: WorkerRuntime): boolean {
	return Date.now() < rt.pollPausedUntil;
}

/** Stop the retry timer when no waiting write step remains. */
export function stopWriteRetryTimer(rt: WorkerRuntime): void {
	if (rt.writeRetryTimer === null) return;
	clearInterval(rt.writeRetryTimer);
	rt.writeRetryTimer = null;
}

function ensureRetryTimer(rt: WorkerRuntime): void {
	if (rt.writeRetryTimer !== null) return;
	rt.writeRetryTimer = rt.timers.setInterval(() => {
		flushWriteSteps(rt);
	}, WRITE_RETRY_MS);
}

/** Queue a named write step to retry on the retry interval without running it now. */
export function scheduleWriteStep(
	rt: WorkerRuntime,
	name: string,
	fn: () => void,
	kind: WriteStepKind = "db",
): void {
	rt.pendingWrites.set(name, { kind, fn });
	ensureRetryTimer(rt);
}

/**
 * Run a named write step immediately, unless the session is paused after a lock.
 *
 * During the pause, the step goes directly into `rt.pendingWrites` without
 * touching the database. On a lock error, the pause starts and the step is
 * queued for retry every `WRITE_RETRY_MS`. Any other error goes to `rt.errors`
 * and is not retried.
 */
export function runWriteStep(
	rt: WorkerRuntime,
	name: string,
	fn: () => void,
	kind: WriteStepKind = "db",
): boolean {
	if (isPollPaused(rt)) {
		scheduleWriteStep(rt, name, fn, kind);
		return false;
	}
	rt.pendingWrites.delete(name);
	try {
		fn();
		if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
		return true;
	} catch (e) {
		if (isDatabaseLockedError(e)) {
			rt.pausePolls();
			rt.pendingWrites.set(name, { kind, fn });
			ensureRetryTimer(rt);
			return false;
		}
		if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
		rt.errors.push(e instanceof Error ? e.message : String(e));
		return false;
	}
}

/**
 * Run waiting write steps in order, ignoring the poll pause.
 *
 * Stops at the first lock error so one retry round blocks for at most one
 * lock wait, leaving all remaining steps in their original order.
 */
export function flushWriteSteps(rt: WorkerRuntime): void {
	for (const [name, step] of [...rt.pendingWrites.entries()]) {
		try {
			step.fn();
			if (rt.pendingWrites.get(name) === step) {
				rt.pendingWrites.delete(name);
			}
		} catch (e) {
			if (isDatabaseLockedError(e)) {
				rt.pausePolls();
				ensureRetryTimer(rt);
				break;
			}
			if (rt.pendingWrites.get(name) === step) {
				rt.pendingWrites.delete(name);
			}
			rt.errors.push(e instanceof Error ? e.message : String(e));
		}
	}
	if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
}

/** True when a named write step is currently waiting to retry. */
export function hasPendingWrite(rt: WorkerRuntime, name: string): boolean {
	return rt.pendingWrites.has(name);
}

/**
 * Try waiting database steps one last time at shutdown, then stop the timer.
 *
 * Never runs `"deliver"` steps, so shutdown never sends a result or an event
 * wake into a closing session. Stops at the first lock error and logs one error
 * line naming every database step that remained.
 */
export function flushWriteStepsOnShutdown(rt: WorkerRuntime): void {
	const steps = [...rt.pendingWrites.entries()];
	rt.pendingWrites.clear();
	stopWriteRetryTimer(rt);

	const remaining: string[] = [];
	let locked = false;
	for (const [name, step] of steps) {
		if (step.kind === "deliver") continue;
		if (locked) {
			remaining.push(name);
			continue;
		}
		try {
			step.fn();
		} catch (e) {
			if (isDatabaseLockedError(e)) {
				locked = true;
				remaining.push(name);
			} else {
				rt.errors.push(`Shutdown write step ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
	}
	if (remaining.length > 0) {
		rt.errors.push(
			`Shutdown stopped on a database lock; skipped waiting write step(s): ${remaining.join(", ")}`,
		);
	}
	rt.pendingWrites.clear();
	stopWriteRetryTimer(rt);
}

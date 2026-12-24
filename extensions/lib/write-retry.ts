/**
 * Deferred retry for named database write steps after a lock error.
 *
 * Once a monitor stops after a run ends, no poll repeats the post-end steps.
 * A step that meets a lock stays in `rt.pendingWrites` and retries every
 * `WRITE_RETRY_MS` until it succeeds. A second step with the same name
 * replaces the first one, and the timer stops once the map is empty.
 */

import { isDatabaseLockedError } from "./db.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** How often waiting write steps retry after a database lock error. */
export const WRITE_RETRY_MS = 5000;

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
export function scheduleWriteStep(rt: WorkerRuntime, name: string, fn: () => void): void {
	rt.pendingWrites.set(name, fn);
	ensureRetryTimer(rt);
}

/**
 * Run a named write step immediately.
 *
 * On a lock error, keep the step in `rt.pendingWrites` and retry every
 * `WRITE_RETRY_MS`. Any other error is recorded in `rt.errors` and not retried.
 */
export function runWriteStep(rt: WorkerRuntime, name: string, fn: () => void): boolean {
	rt.pendingWrites.delete(name);
	try {
		fn();
		if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
		return true;
	} catch (e) {
		if (isDatabaseLockedError(e)) {
			rt.pendingWrites.set(name, fn);
			ensureRetryTimer(rt);
			return false;
		}
		if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
		rt.errors.push(e instanceof Error ? e.message : String(e));
		return false;
	}
}

/** Run every waiting write step once. */
export function flushWriteSteps(rt: WorkerRuntime): void {
	for (const [name, fn] of [...rt.pendingWrites.entries()]) {
		runWriteStep(rt, name, fn);
	}
	if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
}

/** True when a named write step is currently waiting to retry. */
export function hasPendingWrite(rt: WorkerRuntime, name: string): boolean {
	return rt.pendingWrites.has(name);
}

/**
 * Try every waiting write step one last time at shutdown, then stop the timer.
 *
 * Any step that still fails goes to `rt.errors` so the shutdown drain logs it.
 */
export function flushWriteStepsOnShutdown(rt: WorkerRuntime): void {
	const steps = [...rt.pendingWrites.entries()];
	rt.pendingWrites.clear();
	stopWriteRetryTimer(rt);
	for (const [name, fn] of steps) {
		try {
			fn();
		} catch (e) {
			rt.errors.push(`Shutdown write step ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
		}
	}
	// A step may have scheduled a follow-up step (for example markSent after send);
	// try those once as well before closing the database.
	if (rt.pendingWrites.size > 0) {
		const followUps = [...rt.pendingWrites.entries()];
		rt.pendingWrites.clear();
		stopWriteRetryTimer(rt);
		for (const [name, fn] of followUps) {
			try {
				fn();
			} catch (e) {
				rt.errors.push(`Shutdown write step ${name} failed: ${e instanceof Error ? e.message : String(e)}`);
			}
		}
	}
	stopWriteRetryTimer(rt);
}

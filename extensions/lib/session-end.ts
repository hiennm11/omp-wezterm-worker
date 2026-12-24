/**
 * Session shutdown handling for `session_shutdown`.
 *
 * Persists dirty runs, releases active tasks owned by this session, flushes
 * waiting database writes, drains errors, stops monitors and timers, and
 * always closes the database handle. After the first database lock error,
 * later database writes are skipped so shutdown blocks for at most one lock
 * wait. Shutdown ignores the poll pause so an old pause never skips release.
 */

import { isDatabaseLockedError } from "./db.ts";
import type { EventCtx } from "./host.ts";
import { isActive } from "./job.ts";
import { releaseRunState } from "./release-state.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { stopSessionRecovery } from "./session-recovery.ts";
import { releaseSessionTasks } from "./session-release.ts";
import { isSubagent } from "./subagent.ts";
import { flushWriteStepsOnShutdown, stopWriteRetryTimer } from "./write-retry.ts";

export interface SessionEndLoggers {
	logInfo?: (message: string) => void;
	logError?: (message: string) => void;
}

/** Run the ordered shutdown steps for the main session. */
export async function endSession(
	rt: WorkerRuntime,
	ctx: EventCtx,
	loggers: SessionEndLoggers = {},
): Promise<void> {
	if (isSubagent(ctx)) return;

	// Stop any waiting recovery pass before shutdown writes begin.
	stopSessionRecovery(rt);

	let locked = false;
	const skipped: string[] = [];

	try {
		rt.persist();
	} catch (e) {
		if (isDatabaseLockedError(e)) {
			locked = true;
			skipped.push("persist");
		} else {
			rt.errors.push(
				`The state of the session could not be saved: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}

	if (locked) {
		skipped.push("release");
		for (const job of rt.jobs.values()) {
			if (!isActive(job)) continue;
			try {
				await releaseRunState(rt, job);
			} catch (e) {
				rt.errors.push(
					`The local release of worker ${job.id} failed: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
	} else {
		try {
			const outcome = await releaseSessionTasks(rt, { deferOnLock: false });
			if (outcome.released.length > 0) {
				loggers.logInfo?.(
					`[wezterm-worker] The closing session released ${outcome.released.length} running task(s): ${outcome.released.join(", ")}.`,
				);
			}
			if (outcome.locked) {
				locked = true;
				skipped.push("release");
			}
		} catch (e) {
			if (isDatabaseLockedError(e)) {
				locked = true;
				skipped.push("release");
			} else {
				rt.errors.push(
					`The release of the running tasks failed: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
	}

	if (locked) {
		const pendingDb = [...rt.pendingWrites.entries()]
			.filter(([, step]) => step.kind === "db")
			.map(([name]) => name);
		if (pendingDb.length > 0) skipped.push(...pendingDb);
		rt.pendingWrites.clear();
		stopWriteRetryTimer(rt);
	} else {
		try {
			flushWriteStepsOnShutdown(rt);
		} catch (e) {
			if (isDatabaseLockedError(e)) {
				skipped.push("flush-writes");
			} else {
				rt.errors.push(
					`The waiting writes of the session could not be flushed: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
	}

	if (skipped.length > 0) {
		rt.errors.push(`Shutdown stopped on a database lock; skipped step(s): ${skipped.join(", ")}.`);
	}

	try {
		for (const message of rt.errors.splice(0)) {
			loggers.logError?.(`[wezterm-worker] ${message}`);
		}
	} catch {
		/* never prevent monitors and database from closing */
	}

	try {
		stopSessionRecovery(rt);
		stopWriteRetryTimer(rt);
		for (const timer of rt.monitors.values()) clearInterval(timer);
		rt.monitors.clear();
	} catch (e) {
		loggers.logError?.(
			`[wezterm-worker] The monitors of the session could not be stopped: ${e instanceof Error ? e.message : String(e)}`,
		);
	}

	try {
		rt.closeDb();
	} catch (e) {
		loggers.logError?.(
			`[wezterm-worker] The database of the session could not close: ${e instanceof Error ? e.message : String(e)}`,
		);
	}
}

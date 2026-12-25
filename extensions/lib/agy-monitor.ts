/**
 * Watching a worker of the Antigravity CLI.
 *
 * The worker of this backend writes no OMP transcript. It reports through its
 * own bridge, and its session directory holds the report file of the run.
 * The supervisor reads both.
 *
 * The report of the current cycle ends the worker. A report of an older
 * cycle never finishes newer work. A cycle that ends without a report gets
 * one reminder, as ADR 0028 says.
 */

import { type AgyCycle, readAgyCycle } from "./agy-cycle.ts";
import { watchAgyPermissionBox } from "./agy-permission-watch.ts";
import { agyRateLimitDecision, resolveOlderAgyRateLimits } from "./agy-rate-limit.ts";
import { agyBoundReport } from "./agy-report.ts";
import type { AgyRunState } from "./agy-run-state.ts";
import {
	agyStartupBlockReason,
	deliverPendingAgyTask,
	recordAgyStartupBlock,
	resolveAgyStartupBlock,
} from "./agy-startup.ts";
import { type BlockedCompletionState, watchLedgerBlockedCompletion } from "./blocked-completion.ts";
import { recordRateLimit } from "./claude-rate-limit.ts";
import { settleCycleEvents } from "./cycle-event.ts";
import { type CycleState, cycleInterventionCondition, nativeReportCondition } from "./cycle-state.ts";
import { isDatabaseLockedError } from "./db.ts";
import { isActive, type Job } from "./job.ts";
import { finalizeJob, stopJob } from "./lifecycle.ts";
import { deadlineMessage } from "./monitor.ts";
import { runMonitorAction } from "./monitor-actions.ts";
import { monitorVerdict } from "./monitor-authority.ts";
import { createPaneWatch } from "./monitor-pane.ts";
import { taskKey } from "./owner.ts";
import { readOwnership } from "./ownership.ts";
import { isReminderMessage, settleMissingReport } from "./report-reminder.ts";
import { readReports } from "./report-store.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * The state of the cycle of a run of this backend.
 *
 * The cycle of the program ends at a `Stop` hook with the field `fullyIdle`
 * and the value true. The state marks whether the reminder of this run opened
 * the cycle, so one instruction of the owner gets one reminder as ADR 0028 says.
 */
export function agyCycleState(
	cycle: AgyCycle | null,
	state: AgyRunState | null,
	now: number,
	jobId?: string,
): CycleState {
	const evidenceId = cycle?.cycleId ?? "agy-no-cycle";
	const closed = cycle !== null && cycle.closedAt !== null;
	const lastEntryAt = state ? state.lastActivityAt : (cycle?.startedAt ?? now);
	const runId = jobId ?? state?.runId;
	return {
		evidenceId,
		terminalTurn: closed ? 1 : 0,
		closed,
		fullyIdle: closed,
		openedByReminder: runId !== undefined && cycle !== null ? isReminderMessage(runId, cycle.input) : false,
		thinking: false,
		open: (state?.openCalls.size ?? 0) > 0,
		closedSince: cycle?.closedAt ?? now,
		lastEntryId: state ? `activity-${state.lastActivityAt}` : (cycle?.cycleId ?? null),
		lastEntryAt,
	};
}

/**
 * Watch a worker of the Antigravity CLI.
 *
 * The monitor reads the report file of the run and the cycle file of the
 * session. The report of the current cycle ends the worker, and the
 * outstanding work blocks it.
 */
export function monitorAgyJob(rt: WorkerRuntime, job: Job, notify: (job: Job) => void): void {
	rt.stopMonitor(job.id);
	const watchPane = createPaneWatch(rt, job, notify);

	/* True while the watch of the permission box reads the pane. One read
	   runs at a time, so a slow pane does not start a second read. */
	let permissionRead = false;
	let pendingDeliveryRead = false;
	let blockedCompletion: BlockedCompletionState | null = null;

	const end = (status: "completed" | "failed", error: string | null, result: string | null) => {
		void runMonitorAction(rt, job.id, async () => {
			await finalizeJob(rt, job, status, error, result);
			notify(job);
		});
	};

	const stop = (status: "failed" | "cancelled", error: string) => {
		void runMonitorAction(rt, job.id, async () => {
			const hadFailure = job.pendingStop?.failure != null;
			const outcome = await stopJob(rt, job, status, error);
			if (outcome.stopped || !hadFailure) notify(job);
		});
	};

	const tick = () => {
		if (!isActive(job)) {
			rt.stopMonitor(job.id);
			return;
		}
		/* A monitor without the authority must not end the worker. */
		const verdict = monitorVerdict(readOwnership(rt.openDb(), taskKey(job.id)).owner, rt.sessionId);
		if (verdict === "stop") {
			rt.stopMonitor(job.id);
			return;
		}
		if (verdict === "wait") return;
		if (rt.stopping.has(job.id)) return;
		const now = Date.now();
		if (job.pendingStop) return stop(job.pendingStop.status, job.pendingStop.error);

		const state = rt.agyStates.get(job.id);
		if (!state) return;

		watchPane();

		/* The worker writes no OMP transcript, so its activity comes from the
		   observations of the hooks. The last hook observation is the sign
		   of activity, so the idle deadline never stops a worker that keeps
		   working. */
		job.lastActivityAt = state.lastActivityAt;

		const deadline = deadlineMessage(job, now);
		if (deadline) return stop("failed", deadline);

		/* A worker whose startup stayed blocked raises `startup_blocked`.
		   A later `SessionStart` hook resolves it. */
		const startupReason = agyStartupBlockReason(state);
		if (startupReason === null) {
			resolveAgyStartupBlock(rt.openDb(), job.id, now);
		} else {
			recordAgyStartupBlock(rt, job.id, startupReason, now);
		}

		if (!pendingDeliveryRead && state.pendingTaskPrompt !== null) {
			pendingDeliveryRead = true;
			void deliverPendingAgyTask(rt, job, state)
				.catch((e) => {
					rt.errors.push(e instanceof Error ? e.message : String(e));
					if (isDatabaseLockedError(e)) rt.pausePolls();
				})
				.finally(() => {
					pendingDeliveryRead = false;
				});
		}

		/* The program of this backend shows a box when a shell command of
		   the worker needs a permission. The watch reads the pane and finds
		   the box. The extension never sends a key into that pane, so the
		   orchestrator answers the box. A worker with the permission bypass
		   shows no box, so the watch reads no pane. */
		if (!permissionRead && !job.bypassPermissions) {
			permissionRead = true;
			void watchAgyPermissionBox(rt, job, state, now)
				.catch((e) => {
					rt.errors.push(e instanceof Error ? e.message : String(e));
					if (isDatabaseLockedError(e)) rt.pausePolls();
				})
				.finally(() => {
					permissionRead = false;
				});
		}

		/* The cycle file of the session names the cycle that runs now. The
		   report file holds every report of the run. A report of an older
		   cycle never finishes newer work. */
		const cycle = readAgyCycle(job.sessionDir);
		const reports = readReports(job.sessionDir, job.id);
		const bound = agyBoundReport(reports, cycle?.cycleId ?? null);

		if (cycle !== null) {
			resolveOlderAgyRateLimits(rt.openDb(), job.id, cycle.cycleId, now);
		}

		const cycleState = agyCycleState(cycle, state, now, job.id);
		const condition = cycleInterventionCondition(
			cycleState,
			bound !== null,
			now,
			nativeReportCondition(bound, cycleState),
		);
		const payload = condition === "needs_input" ? (bound?.needs ?? null) : null;
		const rateLimit = !bound ? agyRateLimitDecision(cycle) : null;
		if (rateLimit !== null && cycle !== null) {
			recordRateLimit(rt, job.id, cycle.cycleId, rateLimit, now);
		} else if (!bound && cycle !== null && cycle.closedAt !== null && condition === null) {
			/* The cycle ended without a report. The worker gets one reminder,
			   as ADR 0028 says. The owner wakes when the reminder fails. */
			settleMissingReport(rt, job, cycleState, now);
		} else {
			settleCycleEvents(rt, job, cycleState, condition, now, !bound, payload);
		}

		const completed = bound?.state === "completed";
		const watch = watchLedgerBlockedCompletion(
			rt,
			job,
			cycleState.evidenceId,
			completed,
			blockedCompletion,
			now,
		);
		blockedCompletion = watch.state;
		if (!completed || watch.blocked) return;

		end("completed", null, bound.result ?? "");
	};

	rt.monitors.set(job.id, rt.startInterval(tick, rt.config.pollMs));
}

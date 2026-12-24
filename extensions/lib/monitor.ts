/**
 * Watching a worker.
 *
 * The monitor polls the worker's transcript until the worker finishes, then
 * reports back. The decisions are plain functions of the job and the clock,
 * so a test can check a timeout without a real pane.
 */

import { statSync } from "node:fs";

import { readCallLedger } from "./calls.ts";
import { checkRateLimit } from "./claude-rate-limit.ts";
import { claudeBoundReport, claudeCompletionBlocker } from "./claude-run-state.ts";
import { settleCycleEvents } from "./cycle-event.ts";
import { type CycleState, cycleInterventionCondition, readCycleState } from "./cycle-state.ts";
import { isDatabaseLockedError } from "./db.ts";
import { checkDialogStall, type DialogWatchState, watchOmpDialogStall } from "./dialog-stall.ts";
import { isActive, type Job, type JobStatus, type PendingStop } from "./job.ts";
import { completionBlockerOf, syncExecutions } from "./ledger-sync.ts";
import { finalizeJob, stopJob } from "./lifecycle.ts";
import { runMonitorAction } from "./monitor-actions.ts";
import { monitorVerdict } from "./monitor-authority.ts";
import { createPaneWatch } from "./monitor-pane.ts";
import { recordNativeEvents, settleClaudeCycleEvents } from "./native-events.ts";
import { persistNativeReport } from "./native-report.ts";
import { taskKey } from "./owner.ts";
import { readOwnership } from "./ownership.ts";
import { paneState } from "./pane.ts";
import { reportsOfCycle } from "./report-binding.ts";
import { decideFromReports } from "./report-decision.ts";
import { settleMissingReport } from "./report-reminder.ts";
import { readReports } from "./report-store.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { checkStartupBlock } from "./startup-block.ts";
import { listSessionFiles, type SessionSummary, summarizeSession } from "./transcript.ts";

/**
 * How long a worker may take to write its first transcript line before the
 * monitor checks whether its process is still alive.
 */
export const STARTUP_GRACE_MS = 45_000;

/**
 * The reason a worker ran out of time, or null while it is within its limits.
 *
 * The idle deadline is separate from the total deadline, so a long task that
 * keeps making progress is never killed.
 */
export function deadlineMessage(job: Job, now: number): string | null {
	const elapsed = now - (job.startedAt ?? job.createdAt);
	if (job.timeoutMs > 0 && elapsed > job.timeoutMs) {
		return `Worker timed out after ${Math.round(job.timeoutMs / 1000)}s`;
	}
	if (job.idleTimeoutMs > 0 && now - job.lastActivityAt > job.idleTimeoutMs) {
		return `Worker produced no activity for ${Math.round(job.idleTimeoutMs / 1000)}s and was stopped`;
	}
	return null;
}

/**
 * Read the newest transcript into the job and note any activity.
 *
 * A new transcript file, or a change in its size, means the worker did
 * something. Returns null while the worker has written no transcript yet.
 */
export function observeTranscript(job: Job, now: number): SessionSummary | null {
	const files = listSessionFiles(job.sessionDir);
	if (files.length === 0) return null;
	const file = files[0];
	const previousFile = job.sessionFile;
	job.sessionFile = file;
	const summary = summarizeSession(file);
	job.currentTool = summary.currentTool;
	job.turns = summary.turns;
	job.editCalls = summary.editCalls;
	if (previousFile !== file) {
		job.lastActivityAt = now;
		return summary;
	}
	try {
		const size = statSync(file).size;
		if (size !== job.lastTranscriptSize) {
			job.lastActivityAt = now;
			job.lastTranscriptSize = size;
		}
	} catch {
		// The transcript vanished mid-read; the next poll handles it.
	}
	return summary;
}

/**
 * Poll the worker session file until its turn completes, then report back.
 * `notify` delivers the result into the main session.
 *
 * A worker that dies during startup (missing omp binary, bad --model, a crash
 * before the session file is written) never produces a session file. The pane
 * disappears in that case, so the monitor treats "pane gone and still no
 * session file" as a startup failure instead of waiting for the timeout.
 */
export function monitorJob(rt: WorkerRuntime, job: Job, notify: (job: Job) => void): void {
	rt.stopMonitor(job.id);
	// The cycle state of each watched worker. It holds the time when the
	// cycle closed, so the settling time can be measured.
	const cycleStates = new Map<string, CycleState>();
	const dialogWatch: DialogWatchState = { lastReadAt: null };
	const watchPane = createPaneWatch(rt, job, notify);

	const end = (status: JobStatus, error: string | null, result: string | null) => {
		void runMonitorAction(rt, job.id, async () => {
			await finalizeJob(rt, job, status, error, result);
			notify(job);
		});
	};

	// Notify on a confirmed stop and on the first unconfirmed attempt. A
	// failure that is already reported is not delivered again.
	const stop = (status: PendingStop["status"], error: string) => {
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
		// A monitor without the authority must not end the worker.
		const verdict = monitorVerdict(readOwnership(rt.openDb(), taskKey(job.id)).owner, rt.sessionId);
		if (verdict === "stop") {
			rt.stopMonitor(job.id);
			return;
		}
		if (verdict === "wait") return;
		// A poll must not overlap a stop that is still waiting for confirmation.
		if (rt.stopping.has(job.id)) return;
		const now = Date.now();
		// A pending stop wins over a fresh deadline and over the transcript.
		if (job.pendingStop) return stop(job.pendingStop.status, job.pendingStop.error);
		const deadline = deadlineMessage(job, now);
		if (deadline) return stop("failed", deadline);

		const summary = observeTranscript(job, now);
		if (summary === null) {
			// No transcript yet. If the pane is gone the worker process exited
			// during startup; wait out the grace period before declaring it.
			const paneId = job.paneId;
			if (now - (job.startedAt ?? job.createdAt) < STARTUP_GRACE_MS || paneId === null) return;
			void runMonitorAction(rt, job.id, async () => {
				if ((await paneState(rt, job)) !== "gone") return;
				if (listSessionFiles(job.sessionDir).length > 0) return;
				await finalizeJob(
					rt,
					job,
					"failed",
					"Worker process exited before producing a transcript (check the pane for the startup error)",
					null,
				);
				notify(job);
			});
			return;
		}

		// The transcript exists, so the startup check above does not apply.
		// A gone pane ends the worker instead of holding its slot.
		watchPane();

		// A text-only turn does not end the worker. The report decides. The
		// report tick runs beside this one and reads the reports.
	};

	/**
	 * The tick that reads the reports of a worker.
	 *
	 * A report is the only evidence that proves a task state. The text of a
	 * turn proves nothing. A worker that reports completion finishes, and a
	 * worker that reports nothing keeps running until its deadline.
	 */
	const reportTick = () => {
		if (!isActive(job)) {
			rt.stopMonitor(job.id);
			return;
		}
		// A monitor without the authority must not end the worker.
		const verdict = monitorVerdict(readOwnership(rt.openDb(), taskKey(job.id)).owner, rt.sessionId);
		if (verdict === "stop") {
			rt.stopMonitor(job.id);
			return;
		}
		if (verdict === "wait") return;
		if (rt.stopping.has(job.id)) return;
		const now = Date.now();
		if (job.pendingStop) return stop(job.pendingStop.status, job.pendingStop.error);
		const deadline = deadlineMessage(job, now);
		if (deadline) return stop("failed", deadline);

		const file = job.sessionFile ?? listSessionFiles(job.sessionDir)[0];
		if (!file) return;
		const ledger = readCallLedger(file);
		const reports = readReports(job.sessionDir, job.id);
		/* A report of an earlier cycle cannot finish this cycle. The filter
		   keeps it out of the decision. */
		const decision = decideFromReports(ledger, reportsOfCycle(reports, ledger.lastUserEntryAt));
		const db = rt.openDb();

		syncExecutions(db, job.id, ledger, job.baselineTurns, now);

		const cycle = readCycleState(ledger, cycleStates.get(job.id) ?? null, now);
		cycleStates.set(job.id, cycle);
		const condition = cycleInterventionCondition(
			cycle,
			decision.state !== "unknown",
			now,
			decision.condition,
		);
		const payload = condition === "needs_input" ? decision.needs : null;
		if (condition === "missing_report") {
			// The worker gets a reminder first. The owner wakes when the
			// reminder fails.
			settleMissingReport(rt, job, cycle, now);
		} else {
			settleCycleEvents(rt, job, cycle, condition, now, false, payload);
		}
		watchOmpDialogStall(rt, job, cycle, dialogWatch, now);

		// A completion report ends the worker. The outstanding execution rows
		// of the run can block it.
		if (decision.state === "completed") {
			if (completionBlockerOf(db, job.id)) return;
			end("completed", null, decision.result ?? "");
		}
	};

	rt.monitors.set(job.id, rt.startInterval(tick, rt.config.pollMs));
	rt.monitors.set(`${job.id}:reports`, rt.startInterval(reportTick, rt.config.pollMs));
}

/**
 * Watch a worker that runs a native backend.
 *
 * A native worker reports through its own bridge. The supervisor reads the
 * native state instead of the transcript. The report of the current cycle
 * ends the worker, and the outstanding work blocks it.
 */
export function monitorNativeJob(rt: WorkerRuntime, job: Job, notify: (job: Job) => void): void {
	rt.stopMonitor(job.id);

	/* True while the startup check reads the pane. One read runs at a
	   time, so a slow pane does not start a second read. */
	let startupRead = false;
	const dialogWatch: DialogWatchState = { lastReadAt: null };
	let previousCycle: CycleState | null = null;
	const watchPane = createPaneWatch(rt, job, notify);

	const end = (status: JobStatus, error: string | null, result: string | null) => {
		void runMonitorAction(rt, job.id, async () => {
			await finalizeJob(rt, job, status, error, result);
			notify(job);
		});
	};

	const stop = (status: PendingStop["status"], error: string) => {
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
		// A monitor without the authority must not end the worker.
		const verdict = monitorVerdict(readOwnership(rt.openDb(), taskKey(job.id)).owner, rt.sessionId);
		if (verdict === "stop") {
			rt.stopMonitor(job.id);
			return;
		}
		if (verdict === "wait") return;
		if (rt.stopping.has(job.id)) return;
		const now = Date.now();
		if (job.pendingStop) return stop(job.pendingStop.status, job.pendingStop.error);
		const deadline = deadlineMessage(job, now);
		if (deadline) return stop("failed", deadline);

		const state = rt.claudeStates.get(job.id);
		if (!state) return;

		/* The pane list proves a killed pane. Without this check the worker
		   holds its capacity slot until the total deadline. */
		watchPane();

		/* A native worker writes no OMP transcript, so its activity comes
		   from the native observations. Without this the idle deadline
		   would stop a worker that is still working. */
		job.lastActivityAt = state.lastActivityAt;

		/* A permission request is a fact that the owner must know. The
		   person answers it in the pane, so the request is raised as an
		   event and it stays open until the request settles. */
		recordNativeEvents(rt, job.id, state, now);

		/* A worker that hits the usage limit of its account raises an event
		   for the owner. The run stays running, and the owner decides to
		   cancel the worker or to wait. */
		checkRateLimit(rt, job.id, state, now);

		/* A session that did not start waits for the person. The missing
		   session start is the fact, and the pane text names the cause.
		   One pane read runs at a time, so two polls do not read the pane
		   of one run at the same time. */
		if (!startupRead) {
			startupRead = true;
			void checkStartupBlock(rt, job, state, now)
				.then(() => checkDialogStall(rt, job, state, dialogWatch, now))
				.catch((e) => {
					rt.errors.push(e instanceof Error ? e.message : String(e));
					if (isDatabaseLockedError(e)) rt.pausePolls();
				})
				.finally(() => {
					startupRead = false;
				});
		}

		const report = claudeBoundReport(state);
		previousCycle = settleClaudeCycleEvents(rt, job, state, report, previousCycle, now);
		if (report?.state !== "completed") return;

		/* The work that the worker still owes blocks the completion. The
		   open rows of the run block it too, because a native call that
		   never settles leaves no transcript behind. */
		const blocker = claudeCompletionBlocker(state);
		if (blocker) return;
		if (completionBlockerOf(rt.openDb(), job.id)) return;

		/* The report is the evidence of the completion. It stays beside the
		   run, so a recovery and a later reader find it. */
		persistNativeReport(job, report);
		end("completed", null, report.result ?? "");
	};

	rt.monitors.set(job.id, rt.startInterval(tick, rt.config.pollMs));
}

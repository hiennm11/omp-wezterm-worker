/**
 * One worker as the status tool reports it.
 *
 * The row holds the state of a run and the words of the status tool. The
 * tool itself stays thin, so the row keeps its own module.
 *
 * A run of the removed backend is history. A run of a backend that is not
 * implemented is history too. Neither run looks like a run of OMP.
 */

import { type PermissionState, permissionStateOf } from "./agy-permission.ts";
import { agyUsageReport } from "./agy-usage.ts";
import {
	backendLabel,
	isRemovedBackend,
	isUnimplementedBackend,
	readBackend,
	unimplementedRunRefusal,
	unimplementedRunStatus,
} from "./backend.ts";
import { readChannelNotes } from "./channel-store.ts";
import { cutDeliveryResult } from "./deliver.ts";
import { factsSnapshotCount } from "./facts-snapshot.ts";
import { MAX_RESULT_CHARS } from "./handoff-note.ts";
import { isActive, type Job, type JobStatus } from "./job.ts";
import { completionBlockerOf, transcriptOf } from "./ledger-sync.ts";
import { nativeRunCycles, nativeRunSummary } from "./native-run.ts";
import { nativeJobUsageReport } from "./native-usage-report.ts";
import { taskKey } from "./owner.ts";
import { readOwnership } from "./ownership.ts";
import { REMOVED_BACKEND_REFUSAL, removedRunStatus } from "./removed-backend.ts";
import { reportsOfCycle } from "./report-binding.ts";
import { reportState } from "./report-decision.ts";
import { readReports } from "./report-store.ts";
import { snapshotNotice, turnsLabel } from "./restored-run.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { editsText } from "./status-edits.ts";
import { pendingStopIntentOf } from "./stop-reconcile.ts";
import { type LeaseAnswer, supervisionLine } from "./supervision.ts";
import { readTranscriptCached } from "./transcript-cache.ts";
import type { UsageReport } from "./usage.ts";

/** The context size of the delivered result of a finished worker. */
export interface ResultSize {
	deliveredLength: number;
	originalLength: number;
	cut: boolean;
}

/** One worker as the status tool reports it. */
export interface StatusRow {
	workerId: string;
	label: string;
	status: JobStatus;
	backend: string;
	paneId: string | null;
	cwd: string;
	model: string | null;
	transcript: string;
	elapsedMs: number;
	idleMs: number;
	currentTool: string | null;
	turns: number;
	/** The turn count with the words of a restored run. */
	turnsText: string;
	/** The count of the file changes, when the worker shows the line. */
	editsText: string | null;
	/** The measured token usage of this worker. */
	usage: UsageReport;
	steers: number;
	timeoutMs: number;
	paneClosed: boolean;
	worktreePath: string | null;
	worktreeBranch: string | null;
	worktreeDirty: boolean | null;
	stop: string | null;
	/** The state of the stop intent of the run, when it has one. */
	stopIntent: string | null;
	error: string | null;
	/** The result of the task, for a finished worker. */
	result: string | null;
	/** The length of the delivered result and whether delivery cut it, for a finished worker. */
	resultSize: ResultSize | null;
	/** The count of facts in the snapshot of the worker. */
	factsCount: number;
	/** The native state of the run, for a native worker. */
	native: string | null;
	/** The permission that the worker waits for, or null when it waits for none. */
	permission: PermissionState | null;
	/** The reason that the completion of the run cannot be accepted. */
	blocked: string | null;
	supervision: string | null;
	/** The count of the notes of each side of the channel. */
	notes: string;
}

/**
 * Build the row of one worker.
 *
 * The row names the backend of the run. A run of the Antigravity CLI has no
 * bridge and no launch, so the row shows the refusal of that backend.
 */
export function statusRow(
	j: Job,
	now: number,
	usage: UsageReport,
	rt: WorkerRuntime,
	lease: LeaseAnswer,
): StatusRow {
	const backend = readBackend(j);
	/* A run of the removed backend is history. It never runs again, so its
	   status is the status of an ended run, and it never looks like a run of
	   OMP. */
	const removed = isRemovedBackend(j);
	/* A run of a backend that is not implemented is history too. No launch
	   of it exists, so the extension never runs it again. */
	const unimplemented = isUnimplementedBackend(j);
	const status = removed ? removedRunStatus(j) : unimplemented ? unimplementedRunStatus(j) : j.status;
	/* A native worker reports its usage through its bridge. The OMP reader
	   finds no transcript, so the native totals are the measured ones. A run
	   of a backend that is not implemented has no bridge, so it uses the
	   reading of OMP. The Antigravity CLI reports no token count, so every
	   usage field of that run stays missing. */
	const measured =
		removed || unimplemented || backend === "omp"
			? usage
			: backend === "agy"
				? agyUsageReport()
				: nativeJobUsageReport(j, rt.claudeStates.get(j.id) ?? null);
	/* A restart cut the counts of a native run. The row says that the
	   counts start at the restart. */
	const restored = !removed && !unimplemented && isRestored(rt, j);
	const turns = removed || unimplemented || backend === "omp" ? j.turns : nativeRunCycles(rt, j);
	const owner = readOwnership(rt.openDb(), taskKey(j.id)).owner;
	const supervision = supervisionLine(
		removed ? { ...j, status } : j,
		owner,
		rt.sessionId,
		rt.processId,
		rt.processStartedAt,
		rt.monitors.has(j.id),
		lease,
	);
	return {
		workerId: j.id,
		label: j.label,
		status,
		backend: backendLabel(backend),
		paneId: j.paneId,
		cwd: j.cwd,
		model: j.model,
		transcript: j.sessionFile ?? j.sessionDir,
		elapsedMs: (j.finishedAt ?? now) - (j.startedAt ?? j.createdAt),
		idleMs: removed ? 0 : j.finishedAt ? 0 : now - j.lastActivityAt,
		currentTool: removed ? null : j.currentTool,
		turns,
		turnsText: turnsLabel(turns, restored),
		editsText: editsText(backend, j.editCalls, turnsLabel(turns, restored), {
			status,
			startedAt: j.startedAt ?? j.createdAt,
			now,
			restored,
		}),
		usage: measured,
		steers: j.steers,
		timeoutMs: j.timeoutMs,
		paneClosed: j.paneClosed,
		worktreePath: j.worktreePath,
		worktreeBranch: j.worktreeBranch,
		worktreeDirty: j.worktreeDirty,
		stop: removed
			? null
			: j.pendingStop === null
				? null
				: j.pendingStop.failure === null
					? "in progress"
					: `not confirmed (${j.pendingStop.failure}). Call wezterm_worker_cancel to retry.`,
		stopIntent: pendingStopIntentOf(rt.openDb(), j.id) === null ? null : "pending",
		error: removed ? REMOVED_BACKEND_REFUSAL : unimplemented ? unimplementedRunRefusal(j) : j.error,
		result: j.result,
		resultSize: resultSizeOf(j.id, status, j.result),
		factsCount: factsSnapshotCount(j.sessionDir),
		native: removed ? null : nativeSummary(rt, j),
		permission: removed ? null : permissionStateOf(rt.agyStates.get(j.id)),
		blocked: removed ? null : completionBlocker(rt, j),
		supervision,
		notes: noteCounts(j),
	};
}

/**
 * The count of the notes of each side of the channel of a worker.
 *
 * The line holds no note text. The counts tell the owner that the channel
 * holds something to read.
 */
function noteCounts(j: Job): string {
	const fromWorker = readChannelNotes(j.sessionDir, "worker").length;
	const toWorker = readChannelNotes(j.sessionDir, "main").length;
	return `notes: ${fromWorker} from worker, ${toWorker} to worker`;
}

function resultSizeOf(jobId: string, status: JobStatus, result: string | null): ResultSize | null {
	if (status === "running" || status === "queued" || result === null) return null;
	const originalLength = result.length;
	const cut = originalLength > MAX_RESULT_CHARS;
	return {
		deliveredLength: cutDeliveryResult(result, jobId).length,
		originalLength,
		cut,
	};
}

/**
 * The lines that point to the result of a worker.
 *
 * The lines name the length of the result and the tool that reads it. The
 * text of the result stays in the details of the reply.
 *
 * The pointer and the size show the same fact when the delivery cut
 * nothing. The two lines then merge into one line. A cut result has two
 * lengths, so the lines stay separate and each line holds one length.
 */
export function resultLines(result: string | null, size: ResultSize | null): string[] {
	if (!result) return [];
	const originalLength = size?.originalLength ?? result.length;
	const deliveredLength = size?.deliveredLength ?? originalLength;
	if (deliveredLength >= originalLength) {
		return [`  resultSize: ${originalLength} characters. Read it with wezterm_worker_result.`];
	}
	return [
		`  result    : ${originalLength} characters. Read it with wezterm_worker_result.`,
		`  resultSize: ${deliveredLength} characters delivered (cut)`,
	];
}

/**
 * The truth that a restart cut the counts of a native run.
 *
 * The live state holds the time of the restart. A finished run keeps it on
 * the job.
 */
function isRestored(rt: WorkerRuntime, job: Job): boolean {
	if (readBackend(job) === "omp") return false;
	if (isUnimplementedBackend(job)) return false;
	return typeof (rt.claudeStates.get(job.id)?.usage.restoredAt ?? job.nativeUsage?.restoredAt) === "number";
}

/**
 * The reason that the completion of a worker cannot be accepted.
 *
 * A worker that reported completion but still holds an outstanding execution
 * cannot end. The line names the blocker, so the owner sees why the worker
 * is still running.
 */
function completionBlocker(rt: WorkerRuntime, job: Job): string | null {
	if (!isActive(job)) return null;
	/* A report of an earlier cycle cannot finish this cycle. The transcript
	   names the start of the current cycle. */
	const file = transcriptOf(job);
	const cycleStartAt =
		file === null ? null : readTranscriptCached(rt.transcriptCache, file).ledger.lastUserEntryAt;
	const reports = readReports(job.sessionDir, job.id);
	const { state } = reportState(reportsOfCycle(reports, cycleStartAt));
	if (state !== "completed") return null;
	return completionBlockerOf(rt.openDb(), job.id);
}

/**
 * The native state of a run, for the status row.
 *
 * A native worker reports through its own bridge. The state names the
 * current cycle, the open calls and the open permission requests.
 */
function nativeSummary(rt: WorkerRuntime, job: Job): string | null {
	if (readBackend(job) === "omp") return null;
	/* A run of a backend that is not implemented has no bridge, so it has no
	   native state. */
	if (isUnimplementedBackend(job)) return null;
	const claude = rt.claudeStates.get(job.id);
	if (claude) {
		const notice = snapshotNotice(isRestored(rt, job), claude.snapshotAt);
		return (
			`cycle ${claude.currentCycleId ?? "-"}, ${claude.openCalls.size} open call(s), ` +
			`${claude.openApprovals.size} open approval(s), ${claude.reports.length} report(s)` +
			(notice === null ? "" : `, ${notice}`)
		);
	}
	const agy = nativeRunSummary(rt, job);
	if (agy !== null) return agy;
	/* A finished native run holds no state. Its cycles and its reports
	   stay on the job, so the summary still names them. */
	if (job.nativeCycles === undefined) return "no native state";
	return `${job.nativeCycles} cycle(s), finished`;
}

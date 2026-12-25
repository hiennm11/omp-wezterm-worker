/**
 * Delivering a finished worker back to the main session.
 *
 * The channel is set at `session_start` by the main session. Event wakes and
 * result deliveries share it, so a subagent cannot redirect either message.
 * See docs/adr/0004 for why the channel prefers `sendUserMessage`.
 */

import { agyUsageReport } from "./agy-usage.ts";
import { backendLabel, isUnimplementedBackend, readBackend } from "./backend.ts";
import { formatDeliveryNotes } from "./channel-delivery.ts";
import type { ChannelNote } from "./channel-model.ts";
import { readChannelNotes } from "./channel-store.ts";
import { isDatabaseLockedError } from "./db.ts";
import { beginDelivery, type DeliveryAttempt, markSent, markUncertain } from "./delivery.ts";
import { findEventByKey, recordResultEvent, resultEventKey } from "./events.ts";
import { unknownExecutionCount } from "./executions.ts";
import { MAX_RESULT_CHARS } from "./handoff-note.ts";
import type { Job } from "./job.ts";
import { nativeRunCycles } from "./native-run.ts";
import { nativeJobUsageReport, requestUsageOf } from "./native-usage-report.ts";
import { generationOf } from "./owner.ts";
import { turnsLabel } from "./restored-run.ts";
import type { WorkerRuntime } from "./runtime.ts";
import type { UsageReport } from "./usage.ts";
import { formatUsage, jobUsage } from "./usage-report.ts";
import { writeUnderAuthority } from "./write-authority.ts";
import { isPollPaused, runWriteStep, scheduleWriteStep } from "./write-retry.ts";

/** The named write-retry step key for delivering a run's result. */
export function deliveryWriteStepName(jobId: string): string {
	return `deliver:${jobId}`;
}

const DELIVERY_HEAD_CHARS = 5000;
const DELIVERY_TAIL_CHARS = MAX_RESULT_CHARS - DELIVERY_HEAD_CHARS;

export function cutDeliveryResult(result: string, jobId: string): string {
	if (result.length <= MAX_RESULT_CHARS) return result;
	const head = result.slice(0, DELIVERY_HEAD_CHARS);
	const tail = result.slice(-DELIVERY_TAIL_CHARS);
	const marker = `\n\n[Result cut: ${result.length} characters total. Call wezterm_worker_result ${jobId} for the full text.]\n\n`;
	return `${head}${marker}${tail}`;
}

/** The usage of the worker and of the request the worker belongs to. */
export interface DeliveryUsage {
	worker: UsageReport;
	request: UsageReport;
}
export function formatDelivery(
	job: Job,
	usage: DeliveryUsage,
	nativeCycles = 0,
	restored = false,
	eventId?: string,
	workerNotes: ChannelNote[] = [],
	lostCalls = 0,
): string {
	const pending = job.pendingStop;
	/* A restart cut the counts of a restored run. The delivery says that the
	   counts start at the restart. */
	const wasRestored = restored || typeof job.nativeUsage?.restoredAt === "number";
	const header =
		pending !== null
			? `Async worker ${job.id} is not stopped (${job.label}).`
			: job.status === "completed"
				? `Async worker ${job.id} finished (${job.label}).`
				: `Async worker ${job.id} ${job.status} (${job.label}).`;
	const body =
		pending !== null
			? `${pending.error}. The stop is not confirmed: ${pending.failure ?? "unknown reason"}. The worker may still run. Call wezterm_worker_cancel to retry.`
			: job.status === "completed"
				? cutDeliveryResult(job.result ?? "", job.id)
				: job.status === "failed" && job.result !== null
					? `${job.error ?? job.status}\n\nThe worker reported this result before the stop:\n\n${cutDeliveryResult(job.result, job.id)}`
					: (job.error ?? job.status);
	const meta = [
		`cwd: ${job.cwd}`,
		`backend: ${backendLabel(readBackend(job))}`,
		job.model ? `model: ${job.model}` : null,
		job.paneId !== null ? `pane: ${job.paneId}` : null,
		job.turns > 0
			? `turns: ${job.turns}`
			: nativeCycles > 0
				? `turns: ${turnsLabel(nativeCycles, wasRestored)}`
				: null,
		`tokens: ${formatUsage(usage.worker)}`,
		job.steers > 0 ? `steers: ${job.steers}` : null,
		job.worktreePath ? `worktree: ${job.worktreePath}` : null,
		job.sessionFile ? `transcript: ${job.sessionFile}` : null,
		job.paneClosed ? "pane: closed" : null,
	]
		.filter((line): line is string => line !== null)
		.join(" | ");
	const eventLine = eventId
		? `Event id: ${eventId}. Acknowledge it with wezterm_worker_ack after you read the result.\n\n`
		: "";
	/* The worker notes travel with the result. The main session sees the
	   newest ones without another call. */
	const lostLine =
		pending === null && job.status === "failed" && lostCalls > 0
			? `\n\nThe worker stopped with ${lostCalls} lost call(s).`
			: "";
	const notes = formatDeliveryNotes(workerNotes);
	const notesBlock = notes ? `${notes}\n\n` : "";
	const request = `\n\nThis request so far: ${formatUsage(usage.request)}. The main session is not counted.`;
	return `${header}\n\n${body}${lostLine}\n\n(${meta})\n\n${notesBlock}${eventLine}${request}`;
}

export function createDeliver(rt: WorkerRuntime): (job: Job) => void {
	return (job) => {
		const stepName = deliveryWriteStepName(job.id);
		const execute = (rethrowSendError: boolean, fromRetry: boolean): void => {
			/* A native worker reports its usage through its bridge. The OMP
			   reader finds no transcript, so the native totals are the measured
			   ones. A run of a backend that is not implemented has no bridge, so
			   it uses the reading of OMP. The Antigravity CLI reports no token
			   count, so every usage field of that run stays missing. */
			const native = readBackend(job) !== "omp" && !isUnimplementedBackend(job);
			const workerUsage =
				readBackend(job) === "agy"
					? agyUsageReport()
					: native
						? nativeJobUsageReport(job, rt.claudeStates.get(job.id) ?? null)
						: jobUsage(job);
			/* A native worker counts its cycles in its own state. The job holds
			   the count of a finished run. */
			const nativeCycles = native ? nativeRunCycles(rt, job) : 0;
			/* A restart cut the counts of a native run. The delivery says that
			   the counts start at the restart. */
			const restored =
				native &&
				typeof (rt.claudeStates.get(job.id)?.usage.restoredAt ?? job.nativeUsage?.restoredAt) === "number";
			const db = rt.openDb();
			const attemptId = `del-${job.id}-${Date.now()}`;
			const resultKey = resultEventKey(job.id);
			/* The authority check and both writes share one transaction. Only a
			   run that ended on its own has a result event. A cancelled run and a
			   run whose stop is not confirmed have none, and their delivery keeps
			   the id of the job. The event exists already when the run ended
			   through finalizeJob. A run that ended on another path gets it here. */
			let delivery: ReturnType<typeof writeUnderAuthority<{ text: string; attempt: DeliveryAttempt }>>;
			try {
				delivery = writeUnderAuthority(db, rt.sessionId, job.id, () => {
					const ended = job.status === "completed" || job.status === "failed";
					const event =
						findEventByKey(db, resultKey) ?? (ended ? recordResultEvent(db, job.id, Date.now()) : null);
					const lostCalls =
						job.status === "failed" && job.pendingStop === null ? unknownExecutionCount(db, job.id) : 0;
					const text = formatDelivery(
						job,
						{
							worker: workerUsage,
							request: requestUsageOf(rt.jobs, rt.requestLaunches, rt.claudeStates),
						},
						nativeCycles,
						restored,
						event && job.pendingStop === null ? event.id : undefined,
						readChannelNotes(job.sessionDir, "worker"),
						lostCalls,
					);
					const attempt = beginDelivery(
						db,
						attemptId,
						event?.id ?? job.id,
						generationOf(rt, job.id) ?? 0,
						Date.now(),
					);
					return { text, attempt };
				});
			} catch (e) {
				if (isDatabaseLockedError(e)) {
					if (fromRetry) throw e;
					rt.pausePolls();
					scheduleWriteStep(rt, stepName, () => execute(false, true), "deliver");
					return;
				}
				throw e;
			}
			if (delivery.refused) {
				rt.errors.push(`[wezterm-worker] The delivery of worker ${job.id} was refused: ${delivery.refusal}`);
				return;
			}
			const { text } = delivery.value;
			let channel: "sendUserMessage" | "sendMessage" | "none";
			try {
				channel = rt.sendToMainSession(text);
			} catch (e) {
				// The host refused the message. The event stays pending, and the
				// attempt stays uncertain.
				const detail = e instanceof Error ? e.message : String(e);
				runWriteStep(rt, `deliver-uncertain:${job.id}`, () => {
					markUncertain(rt.openDb(), attemptId, detail, Date.now());
				});
				if (rethrowSendError) throw e;
				rt.errors.push(detail);
				return;
			}
			if (channel === "none") return;
			const markSentStep = () => {
				markSent(rt.openDb(), attemptId, channel, Date.now());
			};
			if (fromRetry) {
				try {
					markSentStep();
				} catch (e) {
					if (isDatabaseLockedError(e)) {
						rt.pausePolls();
						scheduleWriteStep(rt, stepName, markSentStep, "db");
						throw e;
					}
					rt.errors.push(e instanceof Error ? e.message : String(e));
				}
				return;
			}
			runWriteStep(rt, stepName, markSentStep, "db");
		};
		if (isPollPaused(rt)) {
			scheduleWriteStep(rt, stepName, () => execute(false, true), "deliver");
			return;
		}
		execute(true, false);
	};
}

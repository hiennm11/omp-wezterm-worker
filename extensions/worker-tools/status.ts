/**
 * wezterm_worker_status
 */

import { formatRateLimit } from "../lib/claude-rate-limit.ts";
import { databaseFile, type LifecycleDb } from "../lib/db.ts";
import { hasSentDelivery } from "../lib/event-wake.ts";
import { pendingEvents, type WorkerEvent } from "../lib/events.ts";
import { isActive, type Job } from "../lib/job.ts";
import { requestUsageOf } from "../lib/native-usage-report.ts";
import type { WorkerRuntime } from "../lib/runtime.ts";
import {
	ensureRegistryLoaded,
	formatDatabaseAccessError,
	isRegistryLoaded,
} from "../lib/session-recovery.ts";
import { formatStartupBlock } from "../lib/startup-block.ts";
import { selectStatusJobs } from "../lib/status-list.ts";
import { resultLines, type StatusRow, statusRow } from "../lib/status-row.ts";
import { listSessionFiles } from "../lib/transcript.ts";
import { readTranscriptCached } from "../lib/transcript-cache.ts";
import { formatUsage, jobUsage, requestWorkerIds } from "../lib/usage-report.ts";
import { reply, type ToolDeps } from "./kit.ts";

/** The number of finished workers that the list shows without a worker id. */
const STATUS_FINISHED_LIMIT = 10;

/**
 * Re-read the transcript so the reported activity is current rather than the
 * value from the last monitor tick.
 */
function refreshActivity(rt: WorkerRuntime, job: Job, now: number): void {
	if (!isActive(job)) return;
	const files = listSessionFiles(job.sessionDir);
	if (files.length === 0) return;
	const { summary, size } = readTranscriptCached(rt.transcriptCache, files[0]);
	job.sessionFile = files[0];
	job.currentTool = summary.currentTool;
	job.turns = summary.turns;
	job.editCalls = summary.editCalls;
	if (size !== null && size !== job.lastTranscriptSize) {
		job.lastActivityAt = now;
		job.lastTranscriptSize = size;
	}
}

/**
 * One event that waits for the owner.
 *
 * The line names the event id, the condition and the worker. The owner
 * acknowledges the event with its id.
 */
function formatEvent(event: WorkerEvent, delivered: boolean): string {
	const line = `  ${event.id}  ${event.condition}  (worker ${event.runId})`;
	let text = line;
	if (event.condition === "startup_blocked") {
		text = `${line}  ${formatStartupBlock(event.payload)}`;
	} else if (event.condition === "dialog_stall") {
		text = `${line}  The session waits at a question dialog of Claude Code. Answer it in the pane.`;
	} else if (event.condition === "rate_limited") {
		text = `${line}  ${formatRateLimit(event.payload)}`;
	}
	return delivered ? text : `${text}\n    wake: not delivered`;
}

function formatRow(r: StatusRow): string {
	return [
		`${r.workerId}  ${r.status.toUpperCase()}`,
		`  label      : ${r.label}`,
		`  backend   : ${r.backend}`,
		`  pane      : ${r.paneId === null ? "-" : r.paneClosed ? "(closed)" : r.paneId}`,
		`  cwd       : ${r.cwd}`,
		`  model     : ${r.model ?? "(default)"}`,
		`  transcript: ${r.transcript}`,
		`  elapsed   : ${Math.round(r.elapsedMs / 1000)}s` +
			(r.timeoutMs > 0 ? ` (timeout at ${Math.round(r.timeoutMs / 1000)}s)` : " (no timeout)"),
		r.status === "running" || r.status === "queued"
			? `  idle      : ${Math.round(r.idleMs / 1000)}s since last activity`
			: null,
		r.currentTool ? `  running   : ${r.currentTool}` : null,
		...resultLines(r.result, r.resultSize),
		`  facts     : ${r.factsCount}`,
		r.native ? `  native    : ${r.native}` : null,
		r.permission ? `  permission: ${r.permission.state}: ${r.permission.command}` : null,
		`  turns     : ${r.turnsText}${r.steers > 0 ? ` (${r.steers} steering message(s))` : ""}`,
		r.editsText ? `  changes   : ${r.editsText}` : null,
		`  tokens    : ${formatUsage(r.usage)}`,
		r.worktreePath
			? `  worktree  : ${r.worktreePath} (branch ${r.worktreeBranch ?? "-"})` +
				(r.worktreeDirty === true ? " [has uncommitted changes]" : "")
			: null,
		r.stop ? `  stop      : ${r.stop}` : null,
		r.stopIntent ? `  Stop intent: ${r.stopIntent}` : null,
		r.error ? `  error     : ${r.error}` : null,
		r.blocked ? `  Completion blocked: ${r.blocked}` : null,
		r.supervision ? `  supervision: ${r.supervision}` : null,
		`  ${r.notes}`,
	]
		.filter((line): line is string => line !== null)
		.join("\n");
}

export function registerStatusTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_status",
		label: "WezTerm Worker Status",
		description:
			"List the WezTerm pane workers of this session, or inspect one by id. " +
			"Returns lifecycle state (queued/running/completed/failed/cancelled), pane id, cwd, transcript path, " +
			"elapsed time, time since the last worker activity, the tool the worker is running right now, " +
			"how many turns it took, how many of its calls changed a file, " +
			"the tokens it used, and whether its pane is still alive. " +
			"A list without a worker id shows every active worker, every worker with an event that waits for you, " +
			"and the 10 newest workers that ended. The older workers stay hidden, and the reply names their count.",
		parameters: z.object({
			workerId: z
				.string()
				.optional()
				.describe(
					"Inspect a single worker. Omit to list the active workers, the workers with a pending event, " +
						"and the 10 newest workers that ended.",
				),
		}),
		loadMode: "essential",
		async execute(_id: string, params: { workerId?: string }) {
			let db: LifecycleDb;
			try {
				if (!isRegistryLoaded(rt)) ensureRegistryLoaded(rt);
				db = rt.openDb();
			} catch (e) {
				return reply(
					formatDatabaseAccessError(rt, e),
					{ databaseFile: databaseFile(rt.config.stateDir) },
					true,
				);
			}
			const all = [...rt.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
			/* An event that nobody handled waits for the owner. The owner
			   finds it here, because the acknowledgement needs the event
			   id, and the event id lives nowhere else. */
			const pending = pendingEvents(db);
			const pendingRunIds = new Set(pending.map((event) => event.runId ?? ""));
			const selection = params.workerId
				? { shown: all.filter((job) => job.id === params.workerId), hidden: 0 }
				: selectStatusJobs(all, pendingRunIds, STATUS_FINISHED_LIMIT);
			const jobs = selection.shown;
			if (jobs.length === 0) {
				return reply(
					params.workerId
						? `Unknown worker id: ${params.workerId}`
						: "No workers have been spawned in this process.",
					{ workers: [], hidden: 0 },
					Boolean(params.workerId),
				);
			}
			const now = Date.now();
			for (const job of jobs) refreshActivity(rt, job, now);
			/* The lease of the session explains why a task stays read-only.
			   The probe answers once for the whole list. */
			const lease = rt.sessionId === null ? null : await rt.sessionLeaseHeld(rt.sessionId);
			const rows = jobs.map((j) => statusRow(j, now, jobUsage(j), rt, lease));
			const request = requestUsageOf(rt.jobs, rt.requestLaunches, rt.claudeStates);
			const count = requestWorkerIds(rt.jobs, rt.requestLaunches).length;
			const events = pending.filter((event) => jobs.some((job) => job.id === event.runId));
			const text =
				rows.map(formatRow).join("\n\n") +
				(selection.hidden > 0
					? `\n\n${selection.hidden} older worker(s) are hidden. Read one with workerId.`
					: "") +
				`\n\nThis request: ${formatUsage(request)} across ${count} worker(s). ` +
				"The main session is not counted." +
				(events.length > 0
					? `\n\nEvents that wait for you:\n${events.map((event) => formatEvent(event, hasSentDelivery(db, event.id))).join("\n")}`
					: "");
			return reply(text, { workers: rows, requestUsage: request, events, hidden: selection.hidden });
		},
	});
}

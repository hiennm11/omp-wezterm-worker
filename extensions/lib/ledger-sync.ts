/**
 * The sync between a transcript and the execution ledger of a run.
 *
 * The ledger holds one row for every call that the run issued. A call that
 * has a result settles its row. A call that starts a background job stays
 * open until the transcript names the job as finished. A call that never
 * settles blocks the completion report of the run.
 */

import { blockingExecutions } from "./agy-ledger.ts";
import { type CallLedger, readCallLedger, SETTLED_JOB_STATUSES } from "./calls.ts";
import type { LifecycleDb } from "./db.ts";
import { createEvent, eventKey } from "./events.ts";
import {
	attachJob,
	type ExecutionRecord,
	executionsOfRun,
	markOpenUnknown,
	openExecution,
	settleByCallId,
	settleByJobId,
} from "./executions.ts";
import { completionBlocker } from "./report-decision.ts";
import { commandOfStartEvidence, startEvidenceOf } from "./start-evidence.ts";
import { listSessionFiles } from "./transcript.ts";

/** The name of the report tool. The report file is its own evidence. */
const REPORT_TOOL = "wezterm_worker_report";

/** The run whose ledger the sync writes. */
export interface LedgerRun {
	id: string;
	sessionDir: string;
	sessionFile: string | null;
	/** The number of assistant turns that the transcript held before the run started. */
	baselineTurns: number;
	/** When the run started, or null when the run never started. */
	startedAt?: number | null;
}

/** Options that control whether closing the ledger raises an `execution_loss` event. */
export interface CloseLedgerOptions {
	/** True when the owner or a deadline intentionally stopped the run. */
	expectedStop?: boolean;
}

/**
 * Write the state of the calls of a transcript into the ledger of a run.
 *
 * A call of an earlier run opens no row. A call to the report tool opens no
 * row. Every other call opens one row. A row that already exists is written
 * only when its state changes, so a sync that changes nothing writes nothing.
 */
export function syncExecutions(
	db: LifecycleDb,
	runId: string,
	ledger: CallLedger,
	baselineTurns: number,
	now: number,
): void {
	const rows = new Map<string, ExecutionRecord>();
	for (const row of executionsOfRun(db, runId)) {
		if (row.callId !== null) rows.set(row.callId, row);
	}
	for (const call of ledger.calls) {
		if (call.turn <= baselineTurns) continue;
		if (call.name === REPORT_TOOL) continue;
		let row = rows.get(call.callId);
		if (!row) {
			row = openExecution(
				db,
				`ex-${runId}-${call.callId}`,
				runId,
				"tool",
				call.name,
				call.callId,
				null,
				startEvidenceOf(call.turn, call.command),
				"transcript",
				now,
			);
			rows.set(call.callId, row);
		}
		// A row that the run settled or lost keeps its state.
		if (row.state !== "open") continue;
		if (call.jobId) {
			if (row.jobId === call.jobId) continue;
			const attached = attachJob(db, runId, call.callId, call.jobId, now);
			if (attached) rows.set(call.callId, attached);
			continue;
		}
		if (!call.settled) continue;
		const settled = settleByCallId(db, runId, call.callId, "tool result", now);
		if (settled) rows.set(call.callId, settled);
	}
	for (const background of ledger.backgroundResults) {
		if (!Object.hasOwn(SETTLED_JOB_STATUSES, background.status)) continue;
		settleByJobId(db, runId, background.jobId, `background job ${background.status}`, now);
	}
}

/**
 * The reason that the completion report of a run cannot be accepted.
 *
 * The rows of the run decide the answer. The function returns null when
 * nothing blocks completion, including when only superseded Antigravity CLI
 * foreground rows remain (ADR 0043). A row of a background job names the job
 * and its command, so the owner sees what to act on.
 */
export function completionBlockerOf(db: LifecycleDb, runId: string): string | null {
	const rows = blockingExecutions(executionsOfRun(db, runId));
	const unknown = rows.filter((row) => row.state === "unknown").length;
	return completionBlocker(rows.length - unknown, unknown, namedRows(rows));
}

/**
 * The names of the blocking rows of a run.
 *
 * A background row names its job id and command. A row without a job id names
 * its tool and call id, so the owner sees which open call blocks completion.
 */
function namedRows(rows: ExecutionRecord[]): string[] {
	const named: string[] = [];
	for (const row of rows) {
		if (row.jobId !== null) {
			const command = commandOfStartEvidence(row.startEvidence);
			named.push(command === null ? row.jobId : `${row.jobId} (${command})`);
			continue;
		}
		if (row.toolName !== null && row.callId !== null) {
			named.push(`${row.toolName} (${row.callId})`);
		} else if (row.callId !== null) {
			named.push(row.callId);
		} else if (row.toolName !== null) {
			named.push(row.toolName);
		} else {
			named.push(row.id);
		}
	}
	return named;
}

/**
 * The transcript of a run, or null when the run has none.
 *
 * A restored run holds the name of its transcript only when the process
 * persisted it. The session directory is the fallback.
 */
export function transcriptOf(run: LedgerRun): string | null {
	return run.sessionFile ?? listSessionFiles(run.sessionDir)[0] ?? null;
}

/**
 * Close the ledger of a run that stopped.
 *
 * The sync writes what the transcript still shows. Every row that stays open
 * becomes unknown, because the worker stopped without settling it. An
 * unexpected stop of a started run gets one event that names the lost
 * executions. An expected stop or a run that never started creates no event.
 */
export function closeLedger(
	db: LifecycleDb,
	run: LedgerRun,
	now: number,
	options?: CloseLedgerOptions,
): void {
	const file = transcriptOf(run);
	if (file) syncExecutions(db, run.id, readCallLedger(file), run.baselineTurns, now);
	const lost = markOpenUnknown(db, run.id, now);
	if (lost === 0) return;
	if (options?.expectedStop) return;
	if (run.startedAt === null) return;
	createEvent(
		db,
		`ev-${run.id}-ledger-execution_loss`,
		eventKey(run.id, "ledger", "execution_loss"),
		run.id,
		"execution_loss",
		"execution_loss",
		JSON.stringify({ count: lost }),
		true,
		now,
	);
}

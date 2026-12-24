/**
 * The execution ledger of a worker of the Antigravity CLI.
 *
 * A worker of this backend writes no OMP transcript, so the hooks of its
 * session carry the evidence of its calls. A `PreToolUse` hook opens a row.
 * A `PostToolUse` hook settles the row of the call that the field
 * `toolCall.id` names. A `PostToolUse` hook with the field `error` settles
 * the row as failed.
 *
 * A background task outlives the call that started it. The program names it
 * with a `Stop` hook that holds the field `fullyIdle` and the value false.
 * A later `Stop` hook with the value true settles the row of that task.
 *
 * A row that the supervisor cannot link stays open, and an open row blocks a
 * completion report, except an orphan foreground row (`agy.pretooluse`) that a
 * later settled foreground call of the same run supersedes (ADR 0043).
 *
 * The ledger of the run lives in the database, so the rows survive a restart
 * of the owner.
 */

import type { BridgeObservation } from "./claude-bridge.ts";
import { isDatabaseLockedError, type LifecycleDb } from "./db.ts";
import {
	type ExecutionRecord,
	findByJobId,
	openExecution,
	settleByCallId,
	settleByJobId,
} from "./executions.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The name of the report tool. The report file is its own evidence. */
const REPORT_TOOL = "wezterm_worker_report";

/** The id of the row of the background task of a run. */
const BACKGROUND_JOB_ID = "agy-background";

/** The evidence that a row opened at a hook of the session. */
const OPENED = "agy.pretooluse";

/** The evidence that a row of a background task opened at a `Stop` hook. */
const BACKGROUND_OPENED = "agy.stop";

/** The evidence that a row of a background task settled at a `Stop` hook. */
const BACKGROUND_SETTLED = "agy.stop fullyIdle";

/**
 * The writer that puts the evidence of the observations of a run into its
 * ledger.
 *
 * The function returns the writer for the state of the run. A database error
 * must not reach the bridge, because the bridge serves the worker that
 * reports. The error goes to the error list of the runtime.
 */
export function agyLedgerWriter(
	rt: WorkerRuntime,
	runId: string,
	shouldThrowOnLock: () => boolean = () => false,
): (observation: BridgeObservation) => void {
	return (observation) => {
		try {
			recordAgyCall(rt.openDb(), runId, observation, Date.now());
		} catch (e) {
			if (shouldThrowOnLock() && isDatabaseLockedError(e)) throw e;
			rt.errors.push(e instanceof Error ? e.message : String(e));
		}
	};
}

/**
 * Write the evidence of one observation of the session into the ledger.
 *
 * The function is a pure function of the database and the observation. A
 * call without an id opens no row. A call to the report tool opens no row.
 * A settlement of a call without a row creates no row.
 */
export function recordAgyCall(
	db: LifecycleDb,
	runId: string,
	observation: BridgeObservation,
	now: number,
): void {
	const payload = (observation.payload ?? {}) as Record<string, unknown>;
	const event = String(payload.event ?? "");
	if (event === "Stop") {
		recordBackgroundRow(db, runId, payload, now);
		return;
	}
	if (event !== "PreToolUse" && event !== "PostToolUse") return;
	const call = (payload.toolCall ?? {}) as Record<string, unknown>;
	const callId = (call.id as string) ?? null;
	/* A call without an id names no row. The supervisor cannot link it, so
	   the row stays open. */
	if (!callId) return;
	const tool = (call.name as string) ?? "unknown";
	if (event === "PreToolUse") {
		/* A call of the report tool opens no row. The report file is its
		   own evidence. The program calls the report tool under the name of
		   its MCP server, so the test matches the end of the name. */
		if (tool.endsWith(REPORT_TOOL)) return;
		openExecution(db, `ex-${runId}-${callId}`, runId, "tool", tool, callId, null, OPENED, "bridge", now);
		return;
	}
	/* A settlement of a call without a row creates no row. The function
	   that settles the row updates no row that does not exist. */
	const error = payload.error;
	if (typeof error === "string" && error.length > 0) {
		settleByCallId(db, runId, callId, `tool call failed: ${error}`, now);
		return;
	}
	settleByCallId(db, runId, callId, "tool result", now);
}

/**
 * Write the evidence of a `Stop` hook into the ledger.
 *
 * A `Stop` hook with the field `fullyIdle` and the value false opens a row
 * of a background task, because the program still runs one. A later hook
 * with the value true settles that row. A hook with another value changes
 * no row.
 */
function recordBackgroundRow(
	db: LifecycleDb,
	runId: string,
	payload: Record<string, unknown>,
	now: number,
): void {
	if (payload.fullyIdle === false) {
		/* A row that the program already opened stays open. The program
		   reports the same task with every `Stop` hook that it runs while
		   the task lives. */
		if (findByJobId(db, runId, BACKGROUND_JOB_ID)) return;
		openExecution(
			db,
			`ex-${runId}-${BACKGROUND_JOB_ID}`,
			runId,
			"background",
			null,
			null,
			BACKGROUND_JOB_ID,
			BACKGROUND_OPENED,
			"bridge",
			now,
		);
		return;
	}
	if (payload.fullyIdle !== true) return;
	settleByJobId(db, runId, BACKGROUND_JOB_ID, BACKGROUND_SETTLED, now);
}

/**
 * The rows of a run that still block a completion report.
 *
 * A settled row never blocks. An Antigravity CLI foreground row
 * (`agy.pretooluse`) that a later settled foreground call of the same run
 * supersedes does not block (ADR 0043). Background rows (`agy.stop`) and a
 * trailing foreground row with no later settled call still block.
 */
export function blockingExecutions(rows: ExecutionRecord[]): ExecutionRecord[] {
	let lastSettledIndex = -1;
	let maxSettledCreatedAt = -Infinity;
	for (let index = 0; index < rows.length; index += 1) {
		const row = rows[index];
		if (row.state === "settled" && row.kind === "tool") {
			if (row.createdAt >= maxSettledCreatedAt) {
				maxSettledCreatedAt = row.createdAt;
				lastSettledIndex = index;
			}
		}
	}
	return rows.filter((row, index) => {
		if (row.state === "settled") return false;
		if (row.kind !== "tool" || row.startEvidence !== OPENED) return true;
		if (row.createdAt < maxSettledCreatedAt) return false;
		if (row.createdAt === maxSettledCreatedAt && index < lastSettledIndex) return false;
		return true;
	});
}

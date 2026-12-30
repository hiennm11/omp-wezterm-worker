/**
 * The execution ledger of a native run.
 *
 * A native worker writes no OMP transcript, so its bridge carries the
 * evidence of its calls. An opened call opens a row. A settled call and a
 * failed call settle the row of the same call. A call that never settles
 * blocks the completion report of the run.
 */

import type { BridgeObservation } from "./claude-bridge.ts";
import { applyObservation, type ClaudeRunState } from "./claude-run-state.ts";
import { isDatabaseLockedError, type LifecycleDb } from "./db.ts";
import {
	executionsOfRun,
	findByCallId,
	openExecution,
	setJobIdByCallId,
	settleByCallId,
	settleByJobId,
} from "./executions.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The name of the report tool. The report file is its own evidence. */
const REPORT_TOOL = "wezterm_worker_report";

/** The observation that opens a row. */
const OPENED = "tool.call.opened";

/** The observation that settles a row of a call that returned. */
const SETTLED = "tool.call.settled";

/** The observation that settles a row of a call that failed. */
const FAILED = "tool.call.failed";

/** The observation that names the task that a background call started. */
const STARTED = "background.started";

/** The observation that settles a row of a background task. */
const BACKGROUND_SETTLED = "background.settled";

/** The observation that settles a row of a background task that a stop ended. */
const STOPPED = "background.stopped";

/** The observation that carries the run snapshot of the worker. */
const SNAPSHOT = "state.snapshot";

/** The observations that mark the start or end of a turn. */
const TURN_START = "turn.start";
const TURN_COMPLETE = "turn.complete";

/** The evidence that a row settles because the snapshot does not hold it. */
const OUTSIDE_SNAPSHOT = "call not open in the snapshot of the worker";

/** The evidence that a row settles because its agent's turn ended without a tool result. */
const TURN_SETTLED = "turn ended without tool result";

/** The start_evidence marker for a call owned by the given agent loop. */
function startEvidenceFor(agentId: unknown): string {
	return typeof agentId === "string" && agentId.length > 0 ? `${OPENED}:${agentId}` : OPENED;
}

/**
 * Write the evidence of one native observation into the ledger of a run.
 *
 * The function is a pure function of the database and the observation. An
 * observation without a call id changes nothing. A call to the report tool
 * opens no row. A settlement of a call without a row creates no row.
 */
export function recordNativeCall(
	db: LifecycleDb,
	runId: string,
	observation: BridgeObservation,
	now: number,
): void {
	const payload = (observation.payload ?? {}) as Record<string, unknown>;
	const callId = (payload.callId as string) ?? null;
	if (observation.source === SNAPSHOT) {
		settleRowsOutsideSnapshot(db, runId, payload, now);
		return;
	}
	if (observation.source === TURN_COMPLETE || observation.source === TURN_START) {
		settleAgentRows(db, runId, payload.agentId, now);
		return;
	}
	if (observation.source === STOPPED) {
		/* A stop of a task names the task and not the call. The row of that
		   task settles, and a task without a row changes nothing. */
		const taskId = (payload.taskId as string) ?? null;
		if (!taskId) return;
		settleByJobId(db, runId, taskId, "background task stopped", now);
		return;
	}
	if (!callId) return;
	const tool = (payload.tool as string) ?? "unknown";
	if (observation.source === OPENED) {
		/* The native host calls the report tool under its MCP name, so the
		   test must match the end of the name and not the whole name. */
		if (tool.endsWith(REPORT_TOOL)) return;
		/* A call that starts a background task outlives its return. Its row
		   carries the kind background, so the return of the call leaves it
		   open. */
		const kind = payload.background === true ? "background" : "tool";
		openExecution(
			db,
			`ex-${runId}-${callId}`,
			runId,
			kind,
			tool,
			callId,
			null,
			startEvidenceFor(payload.agentId),
			"bridge",
			now,
		);
		return;
	}
	if (observation.source === SETTLED) {
		/* The return of a background call does not settle its row, because
		   the task of the call still runs. */
		const row = findByCallId(db, runId, callId);
		if (row?.kind !== "tool") return;
		settleByCallId(db, runId, callId, "tool result", now);
		return;
	}
	if (observation.source === FAILED) {
		settleByCallId(db, runId, callId, "tool call failed", now);
		return;
	}
	if (observation.source === STARTED) {
		const taskId = (payload.taskId as string) ?? null;
		if (!taskId) return;
		setJobIdByCallId(db, runId, callId, taskId, now);
		return;
	}
	if (observation.source === BACKGROUND_SETTLED) {
		/* A notification names the call that started the task and the status
		   of the task. A notification without a call id or without a status
		   leaves the row open, because the supervisor cannot link it. */
		const status = (payload.status as string) ?? null;
		if (!status) return;
		settleByCallId(db, runId, callId, `background task ${status}`, now);
	}
}

/**
 * Settle open tool rows that belong to the given agent loop.
 *
 * Background rows stay open because their own notification settles them.
 * Rows of another agent loop stay open because that subagent may still run.
 */
function settleAgentRows(db: LifecycleDb, runId: string, agentId: unknown, now: number): void {
	const target = startEvidenceFor(agentId);
	for (const row of executionsOfRun(db, runId)) {
		if (row.kind !== "tool") continue;
		if (row.state !== "open") continue;
		if (row.callId === null) continue;
		if (row.startEvidence !== target) continue;
		settleByCallId(db, runId, row.callId, TURN_SETTLED, now);
	}
}

/**
 * Settle the open rows of kind tool that the snapshot does not hold.
 *
 * The snapshot is the direct word of the worker about its own state. A tool
 * row that began before the snapshot and that the snapshot does not name
 * settled while the owner was away. A row of kind background stays open,
 * because a task settles through its own notification. A row that began at or
 * after the snapshot stays open, because the worker may still run it.
 */
function settleRowsOutsideSnapshot(
	db: LifecycleDb,
	runId: string,
	payload: Record<string, unknown>,
	now: number,
): void {
	const takenAt = typeof payload.takenAt === "number" ? payload.takenAt : null;
	if (takenAt === null) return;
	const held = new Set(snapshotCallIds(payload.openCalls));
	for (const row of executionsOfRun(db, runId)) {
		if (row.kind !== "tool") continue;
		if (row.state !== "open") continue;
		if (row.callId === null) continue;
		if (row.createdAt >= takenAt) continue;
		if (held.has(row.callId)) continue;
		settleByCallId(db, runId, row.callId, OUTSIDE_SNAPSHOT, now);
	}
}

/** The call ids of a snapshot list of open calls. */
function snapshotCallIds(value: unknown): string[] {
	if (!Array.isArray(value)) return [];
	const ids: string[] = [];
	for (const item of value) {
		if (!Array.isArray(item)) continue;
		const id = item[0];
		if (typeof id === "string" && id.length > 0) ids.push(id);
	}
	return ids;
}

/**
 * Apply one native observation to the state and the ledger of a run.
 *
 * The bridge calls this function for every observation of the run. A
 * repeated background settlement is ignored so replay cannot count it twice.
 * A database error must not reach the bridge, because the bridge serves the
 * worker that reports. The error goes to the error list of the runtime.
 */
export function observeNative(
	rt: WorkerRuntime,
	state: ClaudeRunState,
	runId: string,
	observation: BridgeObservation,
	rethrowLock = false,
): void {
	if (observation.source === BACKGROUND_SETTLED) {
		const payload = (observation.payload ?? {}) as Record<string, unknown>;
		const identity =
			payload.uuid ?? `${payload.callId ?? ""}:${payload.taskId ?? ""}:${payload.status ?? ""}`;
		const key = `${observation.runId}:${observation.source}:${String(identity)}`;
		if (state.seenObservations.has(key)) return;
		state.seenObservations.add(key);
	}
	try {
		const changed = applyObservation(state, observation);
		if (observation.source === TURN_START && !changed) return;
		recordNativeCall(rt.openDb(), runId, observation, Date.now());
	} catch (e) {
		if (rethrowLock && isDatabaseLockedError(e)) throw e;
		rt.errors.push(e instanceof Error ? e.message : String(e));
	}
}

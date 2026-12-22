/**
 * The state of an Antigravity CLI run.
 *
 * The worker of this backend reports through its own bridge. The bridge
 * carries the observations of the hooks of the session. The module turns
 * those observations into the state that the supervisor acts on: the open
 * calls, the background tasks and the activity of the run.
 *
 * The execution ledger of the run lives in the database. The state holds the
 * rows that the supervisor cannot link, so a row that no observation settles
 * stays open and blocks a completion report.
 *
 * The instruction cycle lives in the file of the session directory. The
 * module of the cycle holds its rules.
 *
 * The state is a plain object. The decisions that use it are pure functions,
 * so a test can check them without a pane.
 */

import type { BridgeObservation } from "./claude-bridge.ts";

/** The name of the report tool. The report file is its own evidence. */
const REPORT_TOOL = "wezterm_worker_report";

/** The state of one Antigravity CLI run. */
export interface AgyRunState {
	/** The id of the run. */
	runId: string;
	/** The id of the conversation of the session. */
	conversationId: string | null;
	/** The calls that started and did not settle, by the id of the call. */
	openCalls: Map<string, string>;
	/** Opening order of each open call, used to detect superseded orphan calls (ADR 0043). */
	openCallSeq: Map<string, number>;
	/** Next sequence number assigned to a foreground call. */
	nextCallSeq: number;
	/** Highest sequence number of a foreground call that settled. */
	lastSettledSeq: number;
	/** True while a background task of the program still runs. */
	backgroundRunning: boolean;
	/** The calls that settled, by the id of the call. */
	settledCalls: Map<string, boolean>;
	/** The calls that settled with an error, by the id of the call. */
	failedCalls: Map<string, string>;
	/** True when the hook of the start of the session ran. */
	sessionStarted: boolean;
	/**
	 * True when the command `herdr agent start` refused the agent with the
	 * error `agent_not_ready`.
	 *
	 * The program of the pane did not become ready for prompts. Together
	 * with a missing `SessionStart` hook, the fact proves that the worker
	 * waits at the trust dialog of the program.
	 */
	startNotReady: boolean;
	/** Initial task or resume follow-up waiting for the composer after a blocked start, or null. */
	pendingTaskPrompt: string | null;
	/**
	 * The command of the permission box that the pane holds, or null.
	 *
	 * The program shows a box when a shell command of the worker needs a
	 * permission. The monitor reads the pane at the poll interval, so the
	 * field holds the command of the box that the last read found. A pane
	 * without a box sets the field to null.
	 */
	permissionCommand: string | null;
	/** The time of the last observation, in epoch milliseconds. */
	lastActivityAt: number;
	/**
	 * The writer that puts the evidence of an observation into the ledger.
	 *
	 * The writer keeps the ledger of the run in the database. The state
	 * holds no row, so the database holds the one ledger of the run. A state
	 * without a writer changes no row, so a test can check the decisions of
	 * the state without a database.
	 */
	record?: (observation: BridgeObservation) => void;
}

/**
 * Create the state of one run.
 *
 * The writer of the ledger is optional. A state without a writer changes no
 * row, so a test can check the decisions of the state without a database.
 */
export function createAgyRunState(
	runId: string,
	record?: (observation: BridgeObservation) => void,
): AgyRunState {
	return {
		runId,
		conversationId: null,
		openCalls: new Map(),
		openCallSeq: new Map(),
		nextCallSeq: 0,
		lastSettledSeq: 0,
		backgroundRunning: false,
		settledCalls: new Map(),
		failedCalls: new Map(),
		sessionStarted: false,
		startNotReady: false,
		pendingTaskPrompt: null,
		permissionCommand: null,
		lastActivityAt: Date.now(),
		record,
	};
}

/**
 * Apply one observation to the state of a run.
 *
 * The function returns true when the observation changed the state. A
 * repeated observation changes nothing, so a replayed event never starts a
 * second cycle.
 *
 * A `PreToolUse` hook opens a row. A `PostToolUse` hook settles the row of
 * the call that the field `toolCall.id` names. A `PostToolUse` hook with the
 * field `error` settles the row as failed. A call of the report tool opens
 * no row, because the report file is its own evidence (ADR 0010).
 *
 * A `Stop` hook with the field `fullyIdle` and the value false opens a row
 * of a background task, because the program still runs one. A later `Stop`
 * hook with the value true settles that row. A settlement without the id of
 * a call names no row, so the row stays open.
 */
export function applyAgyObservation(state: AgyRunState, observation: BridgeObservation): boolean {
	const payload = (observation.payload ?? {}) as Record<string, unknown>;
	state.lastActivityAt = Date.now();
	if (!observation.source.startsWith("agy.")) return false;
	/* The evidence of the observation goes into the ledger of the run. The
	   writer of the state holds the one ledger of the run. */
	state.record?.(observation);
	if (typeof payload.conversationId === "string") {
		state.conversationId = payload.conversationId;
	}
	const event = String(payload.event ?? "");
	if (event === "SessionStart") {
		/* The hook of the start of the session proves that the session
		   started. It resolves the startup block of the run. */
		state.sessionStarted = true;
		return true;
	}
	if (event === "PreToolUse") {
		const call = (payload.toolCall ?? {}) as Record<string, unknown>;
		const callId = (call.id as string) ?? null;
		if (!callId) return false;
		/* A call of the report tool opens no row. The program calls the
		   report tool under the name of its MCP server, so the test matches
		   the end of the name. */
		if (((call.name as string) ?? "").endsWith(REPORT_TOOL)) return false;
		trackAgyOpenCall(state, callId, (call.name as string) ?? "unknown");
		return true;
	}
	if (event === "PostToolUse") {
		const call = (payload.toolCall ?? {}) as Record<string, unknown>;
		const callId = (call.id as string) ?? null;
		/* A settlement without the id of a call names no row. The row
		   stays open, because the supervisor cannot link it. */
		if (!callId) return false;
		const seq = state.openCallSeq.get(callId);
		state.openCalls.delete(callId);
		state.openCallSeq.delete(callId);
		if (seq !== undefined && seq > state.lastSettledSeq) {
			state.lastSettledSeq = seq;
		}
		const error = payload.error;
		if (typeof error === "string" && error.length > 0) {
			state.failedCalls.set(callId, error);
			return true;
		}
		state.settledCalls.set(callId, false);
		return true;
	}
	if (event === "Stop") {
		/* A background task outlives the call that started it. A `Stop`
		   hook with the field `fullyIdle` and the value false means that
		   the program still runs one. A later hook with the value true
		   means that the task ended. */
		if (payload.fullyIdle === true) {
			if (!state.backgroundRunning) return false;
			state.backgroundRunning = false;
			return true;
		}
		if (payload.fullyIdle === false) {
			if (state.backgroundRunning) return false;
			state.backgroundRunning = true;
			return true;
		}
		return false;
	}
	return false;
}

/** Record an open foreground call with a monotonic order for ADR 0043 supersession. */
export function trackAgyOpenCall(state: AgyRunState, callId: string, toolName: string): void {
	state.openCalls.set(callId, toolName);
	if (!state.openCallSeq.has(callId)) {
		state.nextCallSeq += 1;
		state.openCallSeq.set(callId, state.nextCallSeq);
	}
}

/**
 * The reason that a run cannot finish, or null when it can finish.
 *
 * A foreground call that a later settled foreground call superseded does not
 * block (ADR 0043). A trailing open call and a running background task still
 * block the run.
 */
export function agyCompletionBlocker(state: AgyRunState): string | null {
	let blockingCalls = 0;
	for (const callId of state.openCalls.keys()) {
		const seq = state.openCallSeq.get(callId);
		if (seq === undefined || seq >= state.lastSettledSeq) {
			blockingCalls += 1;
		}
	}
	if (blockingCalls > 0) {
		return `${blockingCalls} call(s) have not settled.`;
	}
	if (state.backgroundRunning) {
		return "A background task of the program still runs.";
	}
	return null;
}

/**
 * The calls that the state holds open.
 *
 * The status of a run names them, so the owner sees the work that the
 * worker still owes.
 */
export function agyOpenCalls(state: AgyRunState): string[] {
	return [...state.openCalls.values()];
}

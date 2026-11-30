/**
 * The state of an Antigravity CLI run.
 *
 * The worker of this backend reports through its own bridge. The bridge
 * carries the observations of the hooks of the session. The module turns
 * those observations into the state that the supervisor acts on: the open
 * calls and the activity of the run.
 *
 * The instruction cycle lives in the file of the session directory. The
 * module of the cycle holds its rules.
 *
 * The state is a plain object. The decisions that use it are pure functions,
 * so a test can check them without a pane.
 */

import type { BridgeObservation } from "./claude-bridge.ts";

/** The state of one Antigravity CLI run. */
export interface AgyRunState {
	/** The id of the run. */
	runId: string;
	/** The id of the conversation of the session. */
	conversationId: string | null;
	/** The calls that started and did not settle, by the id of the call. */
	openCalls: Map<string, string>;
	/** The time of the last observation, in epoch milliseconds. */
	lastActivityAt: number;
}

/** Create the state of one run. */
export function createAgyRunState(runId: string): AgyRunState {
	return {
		runId,
		conversationId: null,
		openCalls: new Map(),
		lastActivityAt: Date.now(),
	};
}

/**
 * Apply one observation to the state of a run.
 *
 * The function returns true when the observation changed the state. A
 * repeated observation changes nothing, so a replayed event never starts a
 * second cycle.
 */
export function applyAgyObservation(state: AgyRunState, observation: BridgeObservation): boolean {
	const payload = (observation.payload ?? {}) as Record<string, unknown>;
	state.lastActivityAt = Date.now();
	if (!observation.source.startsWith("agy.")) return false;
	if (typeof payload.conversationId === "string") {
		state.conversationId = payload.conversationId;
	}
	const event = String(payload.event ?? "");
	if (event === "PreToolUse") {
		const call = (payload.toolCall ?? {}) as Record<string, unknown>;
		const callId = (call.id as string) ?? null;
		if (!callId) return false;
		state.openCalls.set(callId, (call.name as string) ?? "unknown");
		return true;
	}
	if (event === "PostToolUse") {
		const call = (payload.toolCall ?? {}) as Record<string, unknown>;
		const callId = (call.id as string) ?? null;
		if (!callId) return false;
		state.openCalls.delete(callId);
		return true;
	}
	return false;
}

/**
 * The reason that a run cannot finish, or null when it can finish.
 *
 * An open call blocks the run, because the work still runs.
 */
export function agyCompletionBlocker(state: AgyRunState): string | null {
	if (state.openCalls.size > 0) {
		return `${state.openCalls.size} call(s) have not settled.`;
	}
	return null;
}

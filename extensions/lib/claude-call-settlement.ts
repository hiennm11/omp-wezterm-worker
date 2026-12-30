/**
 * Turn-boundary settlement for Claude Code calls that never emitted a result.
 *
 * When a person declines a permission box and `session.append` is skipped by
 * another plugin, `tool.call.settled` never arrives. The end of the turn or
 * the start of a new turn of the same agent settles those calls without
 * touching a running subagent.
 */

import type { ClaudeRunState } from "./claude-run-state.ts";

/** Normalize an agent id from a bridge payload. Main-loop events carry null. */
export function normalizeAgentId(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

/** Record which agent loop owns a call, without overwriting an existing entry. */
export function recordCallAgent(state: ClaudeRunState, callId: string, agentId: unknown): void {
	if (!state.callAgents.has(callId)) state.callAgents.set(callId, normalizeAgentId(agentId));
}

/**
 * Clear open calls and open approvals that belong to the given agent loop.
 *
 * Every cleared approval is recorded in `resolvedApprovals` so the monitor
 * resolves its `permission_request` event in the database.
 */
export function settleAgentTurn(state: ClaudeRunState, agentId: unknown): void {
	const target = normalizeAgentId(agentId);
	for (const callId of [...state.openCalls.keys()]) {
		if ((state.callAgents.get(callId) ?? null) !== target) continue;
		state.openCalls.delete(callId);
		if (state.openApprovals.delete(callId)) state.resolvedApprovals.set(callId, "turn-ended");
		state.callAgents.delete(callId);
	}
	for (const callId of [...state.openApprovals.keys()]) {
		if ((state.callAgents.get(callId) ?? null) !== target) continue;
		state.openApprovals.delete(callId);
		state.resolvedApprovals.set(callId, "turn-ended");
		state.callAgents.delete(callId);
	}
}

/**
 * Pure delay and metadata rules for Claude Code permission requests.
 *
 * A short approval that closes on its own wakes nobody. The supervisor keeps
 * the start time and the command or question of each open approval, and raises
 * `permission_request` only after the request stays open for 30 seconds.
 */

/** How long a permission request must stay open before it raises an event. */
export const APPROVAL_WAKE_DELAY_MS = 30_000;

/** Maximum length of a command or question stored in a permission event. */
export const MAX_APPROVAL_DETAIL_CHARS = 500;

/** Tracked start time and detail for one tool call that may ask for approval. */
export interface ApprovalMeta {
	openedAt?: number;
	command?: string | null;
	question?: string | null;
}

/**
 * True when an open permission request has waited long enough to wake the owner.
 */
export function shouldRaiseApproval(openedAt: number, now: number): boolean {
	return now - openedAt >= APPROVAL_WAKE_DELAY_MS;
}

/** Limit a command or question to 500 characters and mark cut text. */
export function truncateApprovalDetail(text: string): string {
	if (text.length <= MAX_APPROVAL_DETAIL_CHARS) return text;
	return `${text.slice(0, MAX_APPROVAL_DETAIL_CHARS - 3)}...`;
}

/** Build the JSON payload of a `permission_request` event. */
export function approvalEventPayload(callId: string, tool: string, meta?: ApprovalMeta): string {
	const body: Record<string, string> = { callId, tool };
	if (typeof meta?.command === "string" && meta.command.length > 0) {
		body.command = truncateApprovalDetail(meta.command);
	}
	if (typeof meta?.question === "string" && meta.question.length > 0) {
		body.question = truncateApprovalDetail(meta.question);
	}
	return JSON.stringify(body);
}

/** Keep approval start times and details in sync with `openApprovals`. */
export function syncApprovalMeta(
	state: {
		openCalls: Map<string, string>;
		openApprovals: Map<string, string>;
		approvalMeta: Map<string, ApprovalMeta>;
	},
	source: string,
	rawPayload: unknown,
	now: number,
): void {
	const payload = (rawPayload ?? {}) as Record<string, unknown>;
	if (source === "tool.call.opened") {
		const callId = typeof payload.callId === "string" ? payload.callId : null;
		if (!callId) return;
		const command =
			typeof payload.command === "string" && payload.command.length > 0 ? payload.command : null;
		const question =
			typeof payload.question === "string" && payload.question.length > 0 ? payload.question : null;
		if (command === null && question === null) return;
		const prev = state.approvalMeta.get(callId) ?? {};
		state.approvalMeta.set(callId, { ...prev, command, question });
		return;
	}
	if (source === "tool.check") {
		const callId = typeof payload.callId === "string" ? payload.callId : null;
		if (!callId) return;
		const decision = typeof payload.decision === "string" ? payload.decision : null;
		if (decision === "ask") {
			const prev = state.approvalMeta.get(callId) ?? {};
			state.approvalMeta.set(callId, { ...prev, openedAt: prev.openedAt ?? now });
			return;
		}
		if (decision === "allow" || decision === "deny") {
			state.approvalMeta.delete(callId);
		}
		return;
	}
	if (source === "tool.call.settled" || source === "tool.call.failed") {
		const callId = typeof payload.callId === "string" ? payload.callId : null;
		if (callId && !state.openApprovals.has(callId)) {
			state.approvalMeta.delete(callId);
		}
		return;
	}
	if (source === "turn.complete" || source === "turn.start") {
		for (const callId of [...state.approvalMeta.keys()]) {
			if (state.openApprovals.has(callId) || state.openCalls.has(callId)) continue;
			state.approvalMeta.delete(callId);
		}
		return;
	}
	if (source === "state.snapshot") {
		for (const callId of state.openApprovals.keys()) {
			const prev = state.approvalMeta.get(callId) ?? {};
			state.approvalMeta.set(callId, { ...prev, openedAt: prev.openedAt ?? now });
		}
		for (const callId of [...state.approvalMeta.keys()]) {
			if (state.openApprovals.has(callId)) continue;
			if (!state.openCalls.has(callId)) {
				state.approvalMeta.delete(callId);
			} else {
				const prev = state.approvalMeta.get(callId);
				if (prev) state.approvalMeta.set(callId, { command: prev.command, question: prev.question });
			}
		}
	}
}

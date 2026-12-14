/**
 * Dialog stall detection for workers running on Herdr.
 *
 * A worker that waits at a dialog produces no new activity while Herdr reports
 * its agent state. The monitor lifts one `dialog_stall` event per silent
 * period and never sends a key to the pane.
 */

import { readBackend } from "./backend.ts";
import type { ClaudeRunState } from "./claude-run-state.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey } from "./events.ts";
import type { Job } from "./job.ts";
import { paneTail } from "./pane.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** How long a worker may stay silent before the monitor checks for a dialog. */
export const DIALOG_STALL_MS = 60_000;

/** Minimum interval between pane reads for the dialog check of one worker. */
export const DIALOG_READ_INTERVAL_MS = 30_000;

/** The condition that a dialog stall raises. */
export const DIALOG_CONDITION = "dialog_stall";

/** Footer line of the Claude Code question box, from docs/evidence/claude-permission-box.md. */
const QUESTION_BOX_FOOTER = "enter to select · ↑/↓ to navigate · esc to cancel";

/** Number of pane lines that the check reads. */
const PANE_LINES = 200;

/** Number of trailing non-empty pane lines included in a `dialog_stall` event. */
const DIALOG_TAIL_LINES = 20;

/** Per-worker throttle state for the dialog pane read. */
export interface DialogWatchState {
	lastReadAt: number | null;
}

/** Extract `result.agent.agent_status` from a `herdr agent get` reply, or null. */
function herdrAgentStatus(stdout: string): string | null {
	try {
		const parsed = JSON.parse(stdout) as { result?: { agent?: { agent_status?: unknown } } };
		const status = parsed?.result?.agent?.agent_status;
		return typeof status === "string" ? status : null;
	} catch {
		return null;
	}
}

async function readPaneText(rt: WorkerRuntime, job: Job): Promise<string> {
	try {
		return await paneTail(rt, job, PANE_LINES);
	} catch {
		return "";
	}
}

/**
 * Pure check for a Claude Code question box in the pane tail.
 *
 * Returns the trailing pane lines when the worker has been silent for at least
 * `DIALOG_STALL_MS`, the Herdr agent state is not `working`, and the tail shows
 * the question-box footer; otherwise returns null.
 */
export function dialogStallTail(
	lastActivityAt: number,
	now: number,
	agentStatus: string | null,
	paneText: string,
): string | null {
	if (now - lastActivityAt < DIALOG_STALL_MS) return null;
	if (agentStatus === "working") return null;
	const lines = paneText.split("\n").filter((line) => line.trim().length > 0);
	const tail = lines.slice(-DIALOG_TAIL_LINES).join("\n");
	if (!tail.toLowerCase().includes(QUESTION_BOX_FOOTER)) return null;
	return tail;
}

/**
 * Check a running Claude worker on Herdr for a question box that opened no tool call.
 *
 * Reads the pane at most once per `DIALOG_READ_INTERVAL_MS` while silent and not
 * working, lifts at most one `dialog_stall` event per silent period, and never
 * sends any key to the pane.
 */
export async function checkDialogStall(
	rt: WorkerRuntime,
	job: Job,
	state: ClaudeRunState,
	watch: DialogWatchState,
	now: number,
): Promise<void> {
	try {
		if (readBackend(job) !== "claude") return;
		if (job.runtime !== "herdr" || job.paneId === null) return;
		if (state.sessionId === null) return;
		if (now - state.lastActivityAt < DIALOG_STALL_MS) return;
		if (watch.lastReadAt !== null && now - watch.lastReadAt < DIALOG_READ_INTERVAL_MS) return;
		const info = await rt.herdr(["agent", "get", job.paneId]);
		const agentStatus = info.code === 0 ? herdrAgentStatus(info.stdout) : null;
		if (agentStatus === "working") return;
		watch.lastReadAt = now;
		const paneText = await readPaneText(rt, job);
		const tail = dialogStallTail(state.lastActivityAt, now, agentStatus, paneText);
		if (tail === null) return;
		const evidenceId = `activity-${state.lastActivityAt}`;
		raiseEvent(
			rt,
			{
				id: `ev-${job.id}-${evidenceId}-${DIALOG_CONDITION}`,
				key: eventKey(job.id, evidenceId, DIALOG_CONDITION),
				runId: job.id,
				kind: DIALOG_CONDITION,
				condition: DIALOG_CONDITION,
				payload: JSON.stringify({ tail }),
				actionable: true,
			},
			now,
		);
	} catch (e) {
		/* a failed check must never end the monitor */
		rt.errors.push(e instanceof Error ? e.message : String(e));
	}
}

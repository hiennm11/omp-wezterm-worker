/**
 * Dialog stall detection for workers running on Herdr.
 *
 * A worker that waits at a dialog produces no new activity while Herdr reports
 * its agent state. The monitor lifts one `dialog_stall` event per silent
 * period and never sends a key to the pane.
 */

import { readBackend } from "./backend.ts";
import type { ClaudeRunState } from "./claude-run-state.ts";
import type { CycleState } from "./cycle-state.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey, eventsOfRun, readHandling, recordHandling } from "./events.ts";
import type { Job } from "./job.ts";
import { paneTail } from "./pane.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** How long a worker may stay silent before the monitor checks for a dialog. */
export const DIALOG_STALL_MS = 60_000;

/** Minimum interval between pane reads for the dialog check of one worker. */
export const DIALOG_READ_INTERVAL_MS = 30_000;

/** The condition that a dialog stall raises. */
export const DIALOG_CONDITION = "dialog_stall";

/** Footer substring shared by Claude Code question boxes. */
const CLAUDE_QUESTION_FOOTER = "enter to select";

/** Box header of the OMP `ask` question tool, from docs/evidence/dialog-capture.md. */
const OMP_ASK_HEADER = /╭─+\s*Ask\b/;

/** Number of pane lines that the check reads. */
const PANE_LINES = 200;

/** Number of trailing non-empty pane lines included in a `dialog_stall` event. */
const DIALOG_TAIL_LINES = 20;

/** Label describing the dialog shown in the pane, or `blocked` when unrecognized. */
export type DialogKind = "claude_question" | "omp_ask" | "blocked";

/** Per-worker throttle state for the dialog pane read. */
export interface DialogWatchState {
	lastReadAt: number | null;
	inFlight?: boolean;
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

/** Classify the pane tail into a dialog label. Never changes the stall decision. */
export function dialogKind(tail: string): DialogKind {
	if (tail.toLowerCase().includes(CLAUDE_QUESTION_FOOTER)) return "claude_question";
	if (OMP_ASK_HEADER.test(tail)) return "omp_ask";
	return "blocked";
}

/**
 * Pure check for a dialog stall from the clock, Herdr agent state, and pane text.
 *
 * Returns the trailing pane lines (possibly empty) when the worker has been silent
 * for at least `DIALOG_STALL_MS` and either Herdr reports `blocked` or Herdr reports
 * `idle` with the Claude question-box footer; never triggers while `working`.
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
	if (agentStatus === "blocked") return tail;
	if (agentStatus === "idle" && tail.toLowerCase().includes(CLAUDE_QUESTION_FOOTER)) return tail;
	return null;
}

function dialogEventId(runId: string, lastActivityAt: number): string {
	return `ev-${runId}-activity-${lastActivityAt}-${DIALOG_CONDITION}`;
}

/**
 * Resolve any prior `dialog_stall` event for this run when the worker shows new activity.
 *
 * Uses the same `eventsOfRun` / `readHandling` / `recordHandling` path as `settleCycleEvents`.
 */
export function resolveDialogStalls(
	rt: WorkerRuntime,
	runId: string,
	lastActivityAt: number,
	now: number,
): void {
	const db = rt.openDb();
	const activeId = dialogEventId(runId, lastActivityAt);
	for (const event of eventsOfRun(db, runId)) {
		if (event.condition !== DIALOG_CONDITION || event.id === activeId) continue;
		if (readHandling(db, event.id)) continue;
		recordHandling(
			db,
			event.id,
			"accepted",
			"The worker showed new activity after the dialog.",
			null,
			null,
			now,
		);
	}
}

async function checkHerdrDialogStall(
	rt: WorkerRuntime,
	job: Job,
	backend: "claude" | "omp",
	lastActivityAt: number,
	watch: DialogWatchState,
	now: number,
): Promise<void> {
	if (job.runtime !== "herdr" || job.paneId === null) return;
	resolveDialogStalls(rt, job.id, lastActivityAt, now);
	if (now - lastActivityAt < DIALOG_STALL_MS) return;
	if (watch.lastReadAt !== null && now - watch.lastReadAt < DIALOG_READ_INTERVAL_MS) return;
	const info = await rt.herdr(["agent", "get", job.paneId]);
	const agentStatus = info.code === 0 ? herdrAgentStatus(info.stdout) : null;
	if (agentStatus === "working") return;
	if (agentStatus !== "blocked" && (backend !== "claude" || agentStatus !== "idle")) return;
	watch.lastReadAt = now;
	const paneText = await readPaneText(rt, job);
	const tail = dialogStallTail(lastActivityAt, now, agentStatus, paneText);
	if (tail === null) return;
	const evidenceId = `activity-${lastActivityAt}`;
	raiseEvent(
		rt,
		{
			id: dialogEventId(job.id, lastActivityAt),
			key: eventKey(job.id, evidenceId, DIALOG_CONDITION),
			runId: job.id,
			kind: DIALOG_CONDITION,
			condition: DIALOG_CONDITION,
			payload: JSON.stringify({ dialog: dialogKind(tail), tail }),
			actionable: true,
		},
		now,
	);
}

/**
 * Check a running Claude worker on Herdr for a dialog stall.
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
		if (state.sessionId === null) return;
		if (state.openApprovals.size > 0) return;
		await checkHerdrDialogStall(rt, job, "claude", state.lastActivityAt, watch, now);
	} catch (e) {
		/* a failed check must never end the monitor */
		rt.errors.push(e instanceof Error ? e.message : String(e));
	}
}

/**
 * Check a running OMP worker on Herdr for a dialog stall.
 *
 * Uses `lastEntryAt` from the transcript cycle as the time of last activity.
 * Keeps the rule off for `agy` and for WezTerm.
 */
export async function checkOmpDialogStall(
	rt: WorkerRuntime,
	job: Job,
	lastEntryAt: number,
	watch: DialogWatchState,
	now: number,
): Promise<void> {
	try {
		if (readBackend(job) !== "omp") return;
		await checkHerdrDialogStall(rt, job, "omp", lastEntryAt, watch, now);
	} catch (e) {
		/* a failed check must never end the monitor */
		rt.errors.push(e instanceof Error ? e.message : String(e));
	}
}

/** Run the OMP dialog check from `reportTick`, keeping one check in flight per worker. */
export function watchOmpDialogStall(
	rt: WorkerRuntime,
	job: Job,
	cycle: CycleState,
	watch: DialogWatchState,
	now: number,
): void {
	if (watch.inFlight) return;
	watch.inFlight = true;
	void checkOmpDialogStall(rt, job, cycle.lastEntryAt, watch, now).finally(() => {
		watch.inFlight = false;
	});
}

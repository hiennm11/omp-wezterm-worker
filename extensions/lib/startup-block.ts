/**
 * The startup block of a native worker.
 *
 * A Claude Code worker in a new repository waits at the trust dialog of
 * Claude Code. The session does not start while the dialog is open, so the
 * missing session start is the fact. The pane text only names the cause.
 *
 * The decision is a pure function of the state, the clock and the pane text.
 * A test can check it without a pane.
 */

import { readBackend } from "./backend.ts";
import { promptSubmitted } from "./claude-bridge.ts";
import type { ClaudeRunState } from "./claude-run-state.ts";
import { composerProof } from "./claude-session.ts";
import type { LifecycleDb } from "./db.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey, findEventByKey, resolveObsoleteEvent } from "./events.ts";
import type { Job } from "./job.ts";
import { awaitDelivery } from "./launch-delivery.ts";
import { paneTail, sendToPane } from "./pane.ts";
import type { WorkerRuntime } from "./runtime.ts";

/**
 * How long a native worker may take to start its session.
 *
 * A worker that starts later than this, and that shows the trust dialog,
 * waits for the person.
 */
export const STARTUP_BLOCK_MS = 60_000;

/** The condition that a startup block raises. */
export const STARTUP_CONDITION = "startup_blocked";

/** The evidence id of the startup block. The run has one startup. */
const STARTUP_EVIDENCE_ID = "startup";

/** The words that the trust dialog of Claude Code shows. */
const TRUST_WORDS = "trust this folder";

/** The number of pane lines that the check reads. */
const PANE_LINES = 200;

/** The reason that a native worker waits at its start. */
export type StartupBlockReason = "trust_dialog";

/**
 * The reason that a native worker waits at its start, or null.
 *
 * The function returns a reason only when the three facts hold:
 *
 * - the session did not start, so `sessionId` is null;
 * - the launch is at least `STARTUP_BLOCK_MS` old;
 * - the pane text holds the words of the trust dialog.
 *
 * The pane text names the cause. It never proves that the worker waits.
 */
export function startupBlockReason(
	sessionId: string | null,
	launchedAt: number,
	now: number,
	paneText: string,
): StartupBlockReason | null {
	if (sessionId !== null) return null;
	if (now - launchedAt < STARTUP_BLOCK_MS) return null;
	if (!paneText.toLowerCase().includes(TRUST_WORDS)) return null;
	return "trust_dialog";
}

/**
 * Raise the event of a startup block.
 *
 * The key of the event joins the run, the startup and the condition. The
 * function creates the event once, so a repeated poll raises no second one.
 */
export function recordStartupBlock(
	rt: WorkerRuntime,
	runId: string,
	reason: StartupBlockReason,
	now: number,
): void {
	raiseEvent(
		rt,
		{
			id: `ev-${runId}-${STARTUP_EVIDENCE_ID}-${STARTUP_CONDITION}`,
			key: eventKey(runId, STARTUP_EVIDENCE_ID, STARTUP_CONDITION),
			runId,
			kind: STARTUP_CONDITION,
			condition: STARTUP_CONDITION,
			payload: JSON.stringify({ reason }),
			actionable: true,
		},
		now,
	);
}

/**
 * Resolve the event of a startup block.
 *
 * A session that started makes the event obsolete. The history of the event
 * stays. A run without the event writes nothing.
 */
export function resolveStartupBlock(db: LifecycleDb, runId: string, now: number): void {
	const key = eventKey(runId, STARTUP_EVIDENCE_ID, STARTUP_CONDITION);
	if (!findEventByKey(db, key)) return;
	resolveObsoleteEvent(
		db,
		runId,
		STARTUP_EVIDENCE_ID,
		STARTUP_CONDITION,
		"The session of the worker started.",
		now,
	);
}

/**
 * Deliver the initial task prompt once the composer of a blocked Claude run is ready.
 *
 * The prompt is cleared before sending so a later poll never sends a second copy.
 * The delivery uses `promptSubmitted` on the bridge as proof and never answers a
 * startup question.
 */
async function deliverPendingTask(rt: WorkerRuntime, job: Job, state: ClaudeRunState): Promise<void> {
	const prompt = state.pendingTaskPrompt;
	if (prompt === null || job.paneId === null) return;
	const bridge = rt.bridges.get(job.id);
	if (!bridge) return;
	const proof = () => promptSubmitted(bridge.observations, prompt);
	if (proof()) {
		state.pendingTaskPrompt = null;
		job.error = null;
		rt.persist();
		return;
	}
	if (!(await composerProof(rt, job)())) return;
	state.pendingTaskPrompt = null;
	const sent = await sendToPane(rt, job, prompt);
	if (!sent.ok) {
		job.error = `Herdr did not deliver the task to the worker in pane ${job.paneId}: ${sent.error}`;
		rt.persist();
		return;
	}
	const delivery = await awaitDelivery(rt, job, proof, rt.deliveryBound);
	if (!delivery.delivered) {
		job.error = delivery.error;
		rt.persist();
		return;
	}
	job.error = null;
	rt.persist();
}

/**
 * Check the start of a native run.
 *
 * The check reads the pane only while the session did not start. A run that
 * started never reads the pane, because the trust dialog cannot be there.
 * A failed read leaves the run without an event, and the next poll retries.
 */
export async function checkStartupBlock(
	rt: WorkerRuntime,
	job: Job,
	state: ClaudeRunState,
	now: number,
): Promise<void> {
	try {
		const db = rt.openDb();
		if (state.pendingTaskPrompt !== null) {
			await deliverPendingTask(rt, job, state);
		}
		if (state.sessionId !== null) {
			resolveStartupBlock(db, job.id, now);
			return;
		}
		const launchedAt = job.startedAt ?? job.createdAt;
		if (now - launchedAt < STARTUP_BLOCK_MS) return;
		if (job.paneId === null) return;
		const reason = startupBlockReason(state.sessionId, launchedAt, now, await readPaneText(rt, job));
		if (reason === null) return;
		recordStartupBlock(rt, job.id, reason, now);
	} catch (e) {
		/* a failed check must never end the monitor */
		rt.errors.push(e instanceof Error ? e.message : String(e));
	}
}

/**
 * The text of the pane of a worker.
 *
 * A pane that cannot be read gives an empty text. The empty text names no
 * cause, so the run raises no event.
 */
async function readPaneText(rt: WorkerRuntime, job: Job): Promise<string> {
	try {
		return await paneTail(rt, job, PANE_LINES);
	} catch {
		return "";
	}
}

/** How long a Claude worker may stay silent before the monitor checks for a question box. */
export const DIALOG_STALL_MS = 60_000;

/** Minimum interval between pane reads for the question-box check of one worker. */
export const DIALOG_READ_INTERVAL_MS = 30_000;

/** The condition that a Claude Code question box raises. */
export const DIALOG_CONDITION = "dialog_stall";

/** Footer line of the Claude Code question box, from docs/evidence/claude-permission-box.md. */
const QUESTION_BOX_FOOTER = "enter to select · ↑/↓ to navigate · esc to cancel";

/** Number of trailing non-empty pane lines included in a `dialog_stall` event. */
const DIALOG_TAIL_LINES = 20;

/** Per-worker throttle state for the question-box pane read. */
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

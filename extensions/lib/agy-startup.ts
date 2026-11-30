/**
 * The startup block of a worker of the Antigravity CLI.
 *
 * A worker in a folder that the program does not trust waits at the trust
 * dialog of the program. The session does not start while the dialog is
 * open, so the `SessionStart` hook never runs.
 *
 * The fact that proves the block is the error `agent_not_ready` of the
 * command `herdr agent start`. The missing `SessionStart` hook is the second
 * fact. The extension never reads the text of the pane, because the pane
 * text proves nothing (ADR 0010). The extension never answers the trust
 * dialog.
 *
 * The decision is a pure function of the state of the run, so a test can
 * check it without a pane.
 */

import type { AgyRunState } from "./agy-run-state.ts";
import type { LifecycleDb } from "./db.ts";
import { raiseEvent } from "./event-wake.ts";
import { eventKey, findEventByKey, resolveObsoleteEvent } from "./events.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The error that `herdr agent start` returns when the program is not ready. */
export const AGY_NOT_READY = "agent_not_ready";

/** The condition that a startup block raises. */
export const AGY_STARTUP_CONDITION = "startup_blocked";

/** The evidence id of the startup block. The run has one startup. */
const AGY_STARTUP_EVIDENCE_ID = "startup";

/** The reason that a worker of this backend waits at its start. */
export type AgyStartupBlockReason = "trust_dialog";

/**
 * True when the text of a failed start holds the error of a blocked start.
 *
 * The command `herdr agent start` answers with the error `agent_not_ready`
 * when the program of the pane did not become ready for prompts.
 */
export function isAgyStartupBlock(failure: string): boolean {
	return failure.includes(AGY_NOT_READY);
}

/**
 * The reason that a run waits at its start, or null when it does not wait.
 *
 * The function returns a reason only when the two facts hold:
 *
 * - the command `herdr agent start` refused the agent with the error
 *   `agent_not_ready`;
 * - the `SessionStart` hook never ran, so no session started.
 *
 * A run whose session started has no block, even when the start was
 * refused before the session began.
 */
export function agyStartupBlockReason(state: AgyRunState): AgyStartupBlockReason | null {
	if (!state.startNotReady) return null;
	if (state.sessionStarted) return null;
	return "trust_dialog";
}

/**
 * Raise the event of the startup block of a run.
 *
 * The key of the event joins the run, the startup and the condition. The
 * function creates the event once, so a repeated poll raises no second one.
 */
export function recordAgyStartupBlock(
	rt: WorkerRuntime,
	runId: string,
	reason: AgyStartupBlockReason,
	now: number,
): void {
	raiseEvent(
		rt,
		{
			id: `ev-${runId}-${AGY_STARTUP_EVIDENCE_ID}-${AGY_STARTUP_CONDITION}`,
			key: eventKey(runId, AGY_STARTUP_EVIDENCE_ID, AGY_STARTUP_CONDITION),
			runId,
			kind: AGY_STARTUP_CONDITION,
			condition: AGY_STARTUP_CONDITION,
			payload: JSON.stringify({ reason }),
			actionable: true,
		},
		now,
	);
}

/**
 * Resolve the event of the startup block of a run.
 *
 * A `SessionStart` hook that ran later makes the event obsolete. The history
 * of the event stays. A run without the event writes nothing.
 */
export function resolveAgyStartupBlock(db: LifecycleDb, runId: string, now: number): void {
	const key = eventKey(runId, AGY_STARTUP_EVIDENCE_ID, AGY_STARTUP_CONDITION);
	if (!findEventByKey(db, key)) return;
	resolveObsoleteEvent(
		db,
		runId,
		AGY_STARTUP_EVIDENCE_ID,
		AGY_STARTUP_CONDITION,
		"The session of the worker started.",
		now,
	);
}

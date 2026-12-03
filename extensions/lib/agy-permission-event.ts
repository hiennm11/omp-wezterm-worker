/**
 * The event of the permission box of a worker of the Antigravity CLI.
 *
 * The program shows a box when a shell command of a worker needs a
 * permission. The extension finds the box in the text of the pane and tells
 * the owner once. The extension never sends a key into the pane, so the
 * orchestrator answers the box.
 *
 * The event of a box stays open until the box is gone. The key of the event
 * names the command of the box, so a poll that finds the same box creates no
 * second event, and a poll that finds another command creates a new one.
 */

import { raiseEvent } from "./event-wake.ts";
import { eventKey } from "./events.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The condition that the permission box raises. */
export const AGY_PERMISSION_CONDITION = "permission_box";

/**
 * Raise the event of the permission box of a run.
 *
 * The key of the event joins the run, the command of the box and the
 * condition. The function creates the event once, so a repeated poll raises
 * no second one.
 */
export function recordAgyPermissionBox(rt: WorkerRuntime, runId: string, command: string, now: number): void {
	const evidenceId = `permission-box-${command}`;
	raiseEvent(
		rt,
		{
			id: `ev-${runId}-${evidenceId}-${AGY_PERMISSION_CONDITION}`,
			key: eventKey(runId, evidenceId, AGY_PERMISSION_CONDITION),
			runId,
			kind: AGY_PERMISSION_CONDITION,
			condition: AGY_PERMISSION_CONDITION,
			payload: JSON.stringify({ command }),
			actionable: true,
		},
		now,
	);
}

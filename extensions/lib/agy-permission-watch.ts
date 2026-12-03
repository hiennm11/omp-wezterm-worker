/**
 * The watch of the permission box of a worker of the Antigravity CLI.
 *
 * The monitor reads the pane of the worker at the poll interval. The read
 * goes through Herdr, so the extension starts no program. The first release
 * covers Herdr only. WezTerm does nothing, and it does not refuse.
 *
 * The watch holds the command of the box that the last read found. A poll
 * that finds the same command raises no second notice. A poll that finds
 * another command raises a new notice.
 *
 * The extension never sends a key into the pane. The orchestrator answers
 * the box.
 */

import { agyPermissionDecision, permissionBoxCommand } from "./agy-permission.ts";
import { recordAgyPermissionBox } from "./agy-permission-event.ts";
import type { AgyRunState } from "./agy-run-state.ts";
import type { Job } from "./job.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The number of pane lines that the read of the box uses. */
const PANE_LINES = 200;

/**
 * Read the pane of a worker of this backend and record the box.
 *
 * The function returns the command of the box, or null when the pane holds
 * no box. A read that fails gives no box, and the next poll retries.
 *
 * The read goes through Herdr. A worker that runs on WezTerm holds no box,
 * because the first release covers Herdr only.
 */
export async function watchAgyPermissionBox(
	rt: WorkerRuntime,
	job: Job,
	state: AgyRunState,
	now: number,
): Promise<string | null> {
	if (job.runtime !== "herdr") return null;
	if (job.paneId === null) return null;
	let text: string;
	try {
		const read = await rt.herdr([
			"pane",
			"read",
			job.paneId,
			"--source",
			"recent-unwrapped",
			"--lines",
			String(PANE_LINES),
		]);
		if (read.code !== 0) return null;
		text = read.stdout;
	} catch {
		return null;
	}
	const command = permissionBoxCommand(text);
	const decision = agyPermissionDecision(state.permissionCommand, command);
	state.permissionCommand = decision.command;
	if (decision.notice && decision.command !== null) {
		recordAgyPermissionBox(rt, job.id, decision.command, now);
	}
	return decision.command;
}

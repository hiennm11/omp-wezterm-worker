/**
 * The line of the status tool that counts the file changes of a worker.
 *
 * The count comes from the transcript of the worker. Only an OMP worker has
 * a transcript that holds the change calls, so only an OMP worker shows the
 * line. A Claude worker shows no line.
 */

import type { RunBackend } from "./backend.ts";
import type { JobStatus } from "./job.ts";

/** Wall-clock time without an edit call before the status adds a warning. */
export const NO_EDIT_WARNING_MS = 10 * 60 * 1000;

/** Job values and clock needed to decide whether to warn on zero edit calls. */
export interface EditWarningContext {
	status: JobStatus;
	startedAt: number;
	now: number;
	restored: boolean;
}

/**
 * The warning for a running OMP worker that made no edit call for the limit,
 * or null when no warning applies.
 *
 * A restored run has a cut count, so it shows no warning. A resumed run keeps
 * the source transcript's edit calls and starts its own clock at the resume,
 * so it warns only when the total is still zero 10 minutes after the resume.
 */
export function noEditWarning(
	backend: RunBackend,
	editCalls: number,
	context: EditWarningContext,
): string | null {
	if (backend !== "omp") return null;
	if (context.status !== "running") return null;
	if (editCalls !== 0) return null;
	if (context.restored) return null;
	const elapsedMs = context.now - context.startedAt;
	if (elapsedMs < NO_EDIT_WARNING_MS) return null;
	const minutes = Math.floor(elapsedMs / 60_000);
	return `warning: no edit call in ${minutes} minutes. Read its transcript; a research task can be normal.`;
}

/**
 * The text of the line, or null when the worker shows no line.
 *
 * A run of the removed backend reads as another backend than OMP, so it
 * shows no line. A worker with no count has no transcript that the owner
 * can read.
 */
export function editsText(
	backend: RunBackend,
	editCalls: number | undefined,
	turnsText: string,
	context?: EditWarningContext,
): string | null {
	if (backend !== "omp") return null;
	if (editCalls === undefined) return null;
	const base = `${editCalls} edit call(s) in ${turnsText} turns`;
	const warning = context ? noEditWarning(backend, editCalls, context) : null;
	return warning === null ? base : `${base} - ${warning}`;
}

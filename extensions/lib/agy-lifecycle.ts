/**
 * The end of a run of the Antigravity CLI.
 *
 * A worker of this backend writes no OMP transcript. Its report lives in the
 * report file of the session directory, and its cycle lives in the file of
 * the session directory. The owner reads both.
 *
 * The module holds the rules that the lifecycle of the other backends read
 * from a transcript. A run of this backend reads them from its own files.
 */

import { type AgyCycle, readAgyCycle } from "./agy-cycle.ts";
import { agyBoundReport } from "./agy-report.ts";
import { type AgyRunState, agyCompletionBlocker } from "./agy-run-state.ts";
import type { WorkerReport } from "./report-model.ts";
import { readReports } from "./report-store.ts";

/**
 * The report of a run that the owner may act on, or null when it has none.
 *
 * The report belongs to the current cycle of the session. A report of an
 * older cycle never finishes newer work.
 */
export function agyBoundReportOf(sessionDir: string, runId: string): WorkerReport | null {
	const cycle: AgyCycle | null = readAgyCycle(sessionDir);
	return agyBoundReport(readReports(sessionDir, runId), cycle?.cycleId ?? null);
}

/**
 * The reason that a run of this backend cannot finish, or null when it can.
 *
 * A running background task or an unsuperseded open call blocks the run
 * (ADR 0043). A run without a state has no open call, so nothing blocks it.
 */
export function agyRunBlocker(state: AgyRunState | undefined): string | null {
	if (!state) return null;
	return agyCompletionBlocker(state);
}

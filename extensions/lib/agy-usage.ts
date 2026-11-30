/**
 * The usage report of a worker of the Antigravity CLI.
 *
 * The TUI of the program reports no count of tokens. The panel of the command
 * `/usage` holds the quota of the account and no count of tokens. The first
 * release therefore reports every usage field of a worker of this backend as
 * missing.
 *
 * The extension never writes a zero. A field that the program does not report
 * stays missing, and the status and the delivery show the word `unknown` for
 * each missing field.
 */

import { readBackend } from "./backend.ts";
import type { Job } from "./job.ts";
import type { UsageReport } from "./usage.ts";

/** The usage fields that a worker of this backend reports. */
export const AGY_USAGE_FIELDS = ["input", "output", "cacheRead", "cacheWrite", "reasoning", "total", "cost"];

/** The note that names the reason why no usage field is known. */
export const AGY_USAGE_NOTE = "the Antigravity CLI reports no token count";

/**
 * The usage report of a worker of the Antigravity CLI.
 *
 * Every field stays missing. The report holds no totals, so the extension
 * never writes a zero. The list of the missing fields names each one of
 * them, so the status and the delivery can show the word `unknown` for each
 * one.
 */
export function agyUsageReport(): UsageReport {
	return {
		state: "unknown",
		totals: null,
		cost: null,
		note: AGY_USAGE_NOTE,
		missing: [...AGY_USAGE_FIELDS],
	};
}

/**
 * True when the run uses the Antigravity CLI.
 *
 * The run of the removed backend and the run of a backend that is not
 * implemented are history, and they use the reading of OMP.
 */
export function isAgyRun(job: { backend?: unknown }): boolean {
	return readBackend(job) === "agy";
}

/**
 * The usage report of a job of the Antigravity CLI.
 *
 * The job holds no usage, because the program reports no token count. The
 * report of the run is the same for a running run and for a finished one.
 */
export function agyJobUsageReport(_job: Job): UsageReport {
	return agyUsageReport();
}

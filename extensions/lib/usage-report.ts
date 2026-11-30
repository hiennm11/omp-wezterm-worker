/**
 * The usage report of a worker or of a request.
 *
 * The report holds the measured counts and the reason for a gap. A field
 * that the program does not report stays missing, and the report names every
 * missing field. The status and the delivery show the word `unknown` for
 * each one of them.
 */

import type { Job } from "./job.ts";
import {
	emptyTotals,
	readUsageTotals,
	subtractTotals,
	type TokenCounts,
	type UsageReport,
	type UsageState,
	type UsageTotals,
} from "./usage.ts";

/**
 * The report of a set of totals, with the reason for a gap.
 *
 * The function returns a report with the state `unknown` when the totals
 * hold no measured count. It never writes a zero for a field that the
 * program did not report.
 */
export function usageReport(totals: UsageTotals | null, missingReason: string): UsageReport {
	if (totals === null) return { state: "unknown", totals: null, cost: null, note: missingReason };
	if (totals.files === 0) {
		return { state: "unknown", totals: null, cost: null, note: "no transcript" };
	}
	if (totals.calls - totals.callsWithoutUsage === 0) {
		return {
			state: "unknown",
			totals: null,
			cost: null,
			note: "the transcript holds no usage data",
		};
	}
	const cost = totals.cost > 0 ? totals.cost : null;
	if (totals.callsWithoutUsage > 0) {
		return {
			state: "partial",
			totals,
			cost,
			note: `${totals.callsWithoutUsage} of ${totals.calls} model calls have no usage data`,
		};
	}
	return { state: "measured", totals, cost, note: null };
}

/** The report of a set of workers. */
export function combineReports(reports: UsageReport[]): UsageReport {
	if (reports.length === 0) {
		return {
			state: "unknown",
			totals: null,
			cost: null,
			note: "no worker was launched in this request",
		};
	}
	const totals = emptyTotals();
	for (const report of reports) {
		if (!report.totals) continue;
		for (const group of ["turns", "sideCalls", "advisor"] as const) {
			for (const key of Object.keys(report.totals[group]) as Array<keyof TokenCounts>) {
				totals[group][key] += report.totals[group][key];
			}
		}
		totals.calls += report.totals.calls;
		totals.callsWithoutUsage += report.totals.callsWithoutUsage;
		totals.cost += report.totals.cost;
		totals.files += report.totals.files;
	}
	const cost = totals.cost > 0 ? totals.cost : null;
	const unknown = reports.filter((report) => report.state === "unknown").length;
	const incomplete = reports.length - reports.filter((report) => report.state === "measured").length;
	/* The names of the fields that a worker did not report travel with the
	   report of the request. The status and the delivery show the word
	   `unknown` for each one of them. */
	const missing = [...new Set(reports.flatMap((report) => report.missing ?? []))];
	if (unknown === reports.length) {
		return {
			state: "unknown",
			totals: null,
			cost: null,
			note: "no worker reported usage",
			...(missing.length > 0 ? { missing } : {}),
		};
	}
	if (incomplete > 0) {
		return {
			state: "partial",
			totals,
			cost,
			note: `${incomplete} of ${reports.length} workers have no complete usage data`,
			...(missing.length > 0 ? { missing } : {}),
		};
	}
	return { state: "measured", totals, cost, note: null };
}

/** The report as one line of text. */
export function formatUsage(report: UsageReport): string {
	if (report.state === "unknown" || !report.totals) {
		/* A report that names its missing fields shows the word `unknown`
		   for each one of them. The note names the reason for the gap. */
		if (report.missing && report.missing.length > 0) {
			return `${report.missing.join(" unknown, ")} unknown (${report.note ?? "no usage data"})`;
		}
		return `unknown (${report.note ?? "no usage data"})`;
	}
	const totals = report.totals;
	const { turns, sideCalls: side, advisor } = totals;
	const input = turns.input + side.input + advisor.input;
	const output = turns.output + side.output + advisor.output;
	const reasoning = turns.reasoning + side.reasoning + advisor.reasoning;
	const cacheRead = turns.cacheRead + side.cacheRead + advisor.cacheRead;
	const cacheWrite = turns.cacheWrite + side.cacheWrite + advisor.cacheWrite;
	const total = turns.total + side.total + advisor.total;
	const note = report.note ? `; ${report.note}` : "";
	const cost = report.cost === null ? "unknown" : report.cost.toFixed(4);
	const advisorPart = advisor.total > 0 ? `; advisor ${advisor.total}` : "";
	return (
		`${total} tokens, ${report.state} (input ${input}, output ${output} incl. reasoning ${reasoning}, ` +
		`cache read ${cacheRead}, cache write ${cacheWrite}; side calls ${side.total}${advisorPart})${note}; cost ${cost}`
	);
}

/** The state of a usage report, for a caller that reads one field. */
export type { UsageState };

/**
 * The usage of one worker.
 *
 * A resumed worker reports only what came after the resume, so the baseline
 * is subtracted from the current totals.
 */
export function jobUsage(job: Job): UsageReport {
	const current = readUsageTotals(job.sessionDir);
	if (job.usageBaseline === null) return usageReport(current, "");
	const difference = subtractTotals(current, job.usageBaseline);
	return usageReport(difference, "the transcript changed since the resume, so the count cannot be split");
}

/** The ids of the workers of this request that reached a pane. */
export function requestWorkerIds(jobs: ReadonlyMap<string, Job>, ids: readonly string[]): string[] {
	return ids.filter((id) => {
		const job = jobs.get(id);
		return job !== undefined && job.startedAt !== null;
	});
}

/** The usage of every worker of this request. */
export function requestUsage(jobs: ReadonlyMap<string, Job>, ids: readonly string[]): UsageReport {
	const kept = requestWorkerIds(jobs, ids);
	return combineReports(kept.map((id) => jobUsage(jobs.get(id) as Job)));
}

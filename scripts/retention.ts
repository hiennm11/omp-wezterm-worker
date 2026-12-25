/**
 * CLI script that lists or removes old worker session directories.
 *
 * Without `--apply`, opens the lifecycle database read-only and changes
 * nothing. With `--apply`, re-checks every condition directly before deleting
 * each eligible directory and keeps all database rows, worktrees, and branches.
 */

import { resolve } from "node:path";

import { loadConfig } from "../extensions/lib/config.ts";
import {
	DEFAULT_OLDER_THAN_DAYS,
	MS_PER_DAY,
	type RetentionReport,
	runRetentionPlan,
	type SessionRetentionEntry,
} from "../extensions/lib/retention.ts";

export interface RetentionCliArgs {
	stateDir?: string;
	olderThanDays: number;
	apply: boolean;
}

export interface RetentionCliIo {
	now?: number;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
	beforeRemove?: (entry: SessionRetentionEntry) => void;
	removeDir?: (dirPath: string) => void;
}

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
	return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

export function formatRetentionReport(report: RetentionReport): string {
	const lines: string[] = [];
	for (const entry of report.entries) {
		const runs = entry.runIds.length > 0 ? entry.runIds.join(",") : "none";
		const age = entry.ageMs === null ? "unknown" : `${Math.floor(entry.ageMs / MS_PER_DAY)}d`;
		const label =
			entry.status === "deleted" ? "deleted" : entry.status === "failed" ? "failed" : entry.decision;
		const detail = entry.error ? `${entry.reason}; ${entry.error}` : entry.reason;
		lines.push(
			`${entry.name} | runs: ${runs} | age: ${age} | size: ${formatBytes(entry.sizeBytes)} | ${label} (${detail})`,
		);
	}
	lines.push(`Total size: ${formatBytes(report.totalSizeBytes)} (${report.entries.length} directories)`);
	if (report.apply) {
		lines.push(`Deleted size: ${formatBytes(report.deletedSizeBytes)} (failed: ${report.failedCount})`);
	}
	return lines.join("\n");
}

export function parseRetentionArgs(argv: string[]): RetentionCliArgs {
	const parsed: RetentionCliArgs = {
		olderThanDays: DEFAULT_OLDER_THAN_DAYS,
		apply: false,
	};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--apply") {
			parsed.apply = true;
		} else if (arg === "--state-dir" || arg === "--older-than-days") {
			const value = argv[i + 1];
			if (!value || value.startsWith("--")) {
				throw new Error(`Missing value for ${arg}.`);
			}
			if (arg === "--state-dir") {
				parsed.stateDir = value;
			} else {
				const days = Number(value);
				if (!Number.isFinite(days) || days < 0) {
					throw new Error(`Invalid value for --older-than-days: ${value}`);
				}
				parsed.olderThanDays = days;
			}
			i += 1;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

export function runRetention(argv: string[], io: RetentionCliIo = {}): number {
	const out = io.stdout ?? ((line: string) => console.log(line));
	const err = io.stderr ?? ((line: string) => console.error(line));
	const now = io.now ?? Date.now();
	try {
		const args = parseRetentionArgs(argv);
		const stateDir = args.stateDir ?? loadConfig().stateDir;
		const report = runRetentionPlan({
			stateDir,
			olderThanDays: args.olderThanDays,
			apply: args.apply,
			now,
			beforeRemove: io.beforeRemove,
			removeDir: io.removeDir,
		});
		out(formatRetentionReport(report));
		return report.failedCount > 0 ? 1 : 0;
	} catch (error) {
		err(error instanceof Error ? error.message : String(error));
		return 1;
	}
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
	process.exit(runRetention(process.argv.slice(2)));
}

/**
 * Retention planning and manual removal for old worker session directories.
 *
 * Dry runs open the lifecycle database read-only and change nothing on disk.
 * Apply mode re-checks every condition directly before deleting a directory,
 * marks the resource group disposing during removal, and keeps all database
 * rows, worktrees, and branches intact.
 */

import { existsSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { REMOVED_BACKEND } from "./backend.ts";
import { databaseFile, type LifecycleDb, openDatabase } from "./db.ts";
import { clearDisposing, type ExecutionState, markDisposing } from "./groups.ts";

export const DEFAULT_OLDER_THAN_DAYS = 30;
export const MS_PER_DAY = 24 * 60 * 60 * 1000;
export const ABANDONED_DISPOSING_MS = 60 * 60 * 1000;
const TERMINAL = new Set(["completed", "failed", "cancelled"]);

export interface RetentionRunInfo {
	id: string;
	status: string;
	finishedAt: number | null;
	backend: string | null;
	worktreePath: string | null;
	payloadReadable: boolean;
	hasPendingEvent: boolean;
	hasPendingStopIntent: boolean;
}

export interface RetentionGroupInfo {
	id: string;
	sessionDir: string;
	worktreePath: string | null;
	executionHolder: string | null;
	executionState: ExecutionState;
	disposing: boolean;
	updatedAt: number;
}

export interface SessionRetentionInput {
	name: string;
	dirPath: string;
	isSafeChild: boolean;
	unsafeReason: string | null;
	runs: RetentionRunInfo[];
	groups: RetentionGroupInfo[];
	existingWorktrees: ReadonlySet<string>;
}

export type RetentionDecision = "delete" | "keep";
export interface SessionRetentionOutcome {
	decision: RetentionDecision;
	reason: string;
	ageMs: number | null;
}

export interface SessionRetentionEntry {
	name: string;
	dirPath: string;
	runIds: string[];
	ageMs: number | null;
	sizeBytes: number;
	decision: RetentionDecision;
	reason: string;
	status: "planned" | "kept" | "deleted" | "failed";
	error?: string;
}

export interface RetentionReport {
	stateDir: string;
	olderThanDays: number;
	apply: boolean;
	entries: SessionRetentionEntry[];
	totalSizeBytes: number;
	deletedSizeBytes: number;
	failedCount: number;
}

export interface RetentionOptions {
	stateDir: string;
	olderThanDays?: number;
	apply?: boolean;
	now?: number;
	beforeRemove?: (entry: SessionRetentionEntry) => void;
	removeDir?: (dirPath: string) => void;
}

interface DbSnapshot {
	runsByDir: Map<string, RetentionRunInfo[]>;
	groupsByDir: Map<string, RetentionGroupInfo[]>;
}

function norm(p: string): string {
	const cleaned = resolve(p).replace(/[\\/]+$/, "");
	return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}

/** True only when targetPath is a real direct child directory of sessionsRoot. */
export function isSafeSessionChild(
	sessionsRoot: string,
	targetPath: string,
): { safe: boolean; reason: string | null } {
	const root = resolve(sessionsRoot);
	const target = resolve(targetPath);
	if (norm(dirname(target)) !== norm(root) || norm(target) === norm(root)) {
		return { safe: false, reason: "path outside sessions" };
	}
	try {
		const stat = lstatSync(target);
		if (stat.isSymbolicLink()) return { safe: false, reason: "link or junction" };
		if (!stat.isDirectory()) return { safe: false, reason: "not a directory" };
		if (norm(dirname(realpathSync(target))) !== norm(realpathSync(root))) {
			return { safe: false, reason: "link or junction" };
		}
	} catch {
		return { safe: false, reason: "unresolvable path" };
	}
	return { safe: true, reason: null };
}

/** Pure decision for one session directory across all its runs and resource groups. */
export function decideSessionRetention(
	input: SessionRetentionInput,
	now: number,
	olderThanDays: number,
): SessionRetentionOutcome {
	const times = input.runs.map((r) => r.finishedAt);
	const ended = times.length > 0 && times.every((t): t is number => t !== null && Number.isFinite(t));
	const ageMs = ended ? Math.max(0, now - Math.max(...times)) : null;
	const keep = (reason: string): SessionRetentionOutcome => ({ decision: "keep", reason, ageMs });

	if (!input.isSafeChild) return keep(input.unsafeReason ?? "unsafe path");
	if (input.runs.length === 0) return { decision: "keep", reason: "unknown", ageMs: null };
	for (const r of input.runs) {
		if (!r.payloadReadable) return keep(`run ${r.id} payload unreadable`);
		if (r.backend === REMOVED_BACKEND) return keep(`run ${r.id} uses removed backend`);
		if (!TERMINAL.has(r.status)) return keep(`run ${r.id} is ${r.status}`);
		if (r.finishedAt === null || !Number.isFinite(r.finishedAt)) return keep(`run ${r.id} has no end time`);
		if (now - r.finishedAt < olderThanDays * MS_PER_DAY)
			return keep(`run ${r.id} ended less than ${olderThanDays}d ago`);
		if (r.hasPendingEvent) return keep(`run ${r.id} has pending actionable event`);
		if (r.hasPendingStopIntent) return keep(`run ${r.id} has pending stop intent`);
		if (r.worktreePath && input.existingWorktrees.has(r.worktreePath))
			return keep(`run ${r.id} worktree exists on disk`);
	}
	for (const g of input.groups) {
		if (g.worktreePath && input.existingWorktrees.has(g.worktreePath))
			return keep(`group ${g.id} worktree exists on disk`);
		if (g.executionHolder !== null) return keep(`group ${g.id} has holder ${g.executionHolder}`);
		if (g.executionState === "unknown") return keep(`group ${g.id} state is unknown`);
		if (g.disposing && now - g.updatedAt < ABANDONED_DISPOSING_MS) return keep(`group ${g.id} is disposing`);
	}
	return { decision: "delete", reason: `older than ${olderThanDays}d`, ageMs };
}

function directorySizeBytes(dirPath: string): number {
	let total = 0;
	try {
		for (const name of readdirSync(dirPath)) {
			try {
				const full = join(dirPath, name);
				const stat = lstatSync(full);
				if (stat.isSymbolicLink()) continue;
				total += stat.isDirectory() ? directorySizeBytes(full) : stat.isFile() ? stat.size : 0;
			} catch {}
		}
	} catch {}
	return total;
}

function queryIds(handle: DatabaseSync, sql: string): Set<string> {
	return new Set((handle.prepare(sql).all() as Array<{ run_id: string }>).map((r) => String(r.run_id)));
}

function readDbSnapshot(handle: DatabaseSync): DbSnapshot {
	const pendingEvents = queryIds(
		handle,
		"SELECT DISTINCT e.run_id FROM events e LEFT JOIN event_handling h ON h.event_id = e.id WHERE h.event_id IS NULL AND e.actionable = 1 AND e.run_id IS NOT NULL",
	);
	const pendingStops = queryIds(handle, "SELECT DISTINCT run_id FROM stop_intents WHERE state = 'pending'");
	const groupsByDir = new Map<string, RetentionGroupInfo[]>();
	const groupsById = new Map<string, RetentionGroupInfo>();
	const gSql =
		"SELECT id, session_dir, worktree_path, execution_holder, execution_state, disposing, updated_at FROM resource_groups";
	for (const row of handle.prepare(gSql).all() as Array<Record<string, unknown>>) {
		const info: RetentionGroupInfo = {
			id: String(row.id),
			sessionDir: String(row.session_dir),
			worktreePath: row.worktree_path === null ? null : String(row.worktree_path),
			executionHolder: row.execution_holder === null ? null : String(row.execution_holder),
			executionState: String(row.execution_state) as ExecutionState,
			disposing: Number(row.disposing) !== 0,
			updatedAt: Number(row.updated_at),
		};
		groupsById.set(info.id, info);
		const key = norm(info.sessionDir);
		groupsByDir.set(key, [...(groupsByDir.get(key) ?? []), info]);
	}
	const runsByDir = new Map<string, RetentionRunInfo[]>();
	const rSql =
		"SELECT id, status, session_dir, resource_group, finished_at, payload FROM runs ORDER BY created_at";
	for (const row of handle.prepare(rSql).all() as Array<Record<string, unknown>>) {
		let parsed: { backend?: unknown; worktreePath?: unknown } | null = null;
		if (typeof row.payload === "string") {
			try {
				const value = JSON.parse(row.payload);
				if (value && typeof value === "object")
					parsed = value as { backend?: unknown; worktreePath?: unknown };
			} catch {}
		}
		const id = String(row.id);
		const key = norm(String(row.session_dir));
		runsByDir.set(key, [
			...(runsByDir.get(key) ?? []),
			{
				id,
				status: String(row.status),
				finishedAt: row.finished_at === null ? null : Number(row.finished_at),
				backend: parsed ? (typeof parsed.backend === "string" ? parsed.backend : "omp") : null,
				worktreePath: parsed && typeof parsed.worktreePath === "string" ? parsed.worktreePath : null,
				payloadReadable: parsed !== null,
				hasPendingEvent: pendingEvents.has(id),
				hasPendingStopIntent: pendingStops.has(id),
			},
		]);
		if (typeof row.resource_group === "string") {
			const group = groupsById.get(row.resource_group);
			const dirGroups = groupsByDir.get(key) ?? [];
			if (group && !dirGroups.some((g) => g.id === group.id)) groupsByDir.set(key, [...dirGroups, group]);
		}
	}
	return { runsByDir, groupsByDir };
}

function buildInput(
	sessionsRoot: string,
	name: string,
	dirPath: string,
	snap: DbSnapshot,
): SessionRetentionInput {
	const { safe: isSafeChild, reason: unsafeReason } = isSafeSessionChild(sessionsRoot, dirPath);
	const key = norm(dirPath);
	const runs = snap.runsByDir.get(key) ?? [];
	const groups = snap.groupsByDir.get(key) ?? [];
	const existingWorktrees = new Set(
		[...runs.map((r) => r.worktreePath), ...groups.map((g) => g.worktreePath)].filter((p): p is string =>
			Boolean(p && existsSync(p)),
		),
	);
	return { name, dirPath, isSafeChild, unsafeReason, runs, groups, existingWorktrees };
}

export function runRetentionPlan(options: RetentionOptions): RetentionReport {
	const olderThanDays = options.olderThanDays ?? DEFAULT_OLDER_THAN_DAYS;
	const apply = options.apply ?? false;
	const now = options.now ?? Date.now();
	const dbFile = databaseFile(options.stateDir);
	if (!existsSync(dbFile)) throw new Error(`Lifecycle database not found: ${dbFile}`);
	const sessionsRoot = join(options.stateDir, "sessions");
	const names = existsSync(sessionsRoot)
		? readdirSync(sessionsRoot)
				.filter((n) => {
					try {
						const s = lstatSync(join(sessionsRoot, n));
						return s.isDirectory() || s.isSymbolicLink();
					} catch {
						return false;
					}
				})
				.sort()
		: [];
	const removeFn = options.removeDir ?? ((p: string) => rmSync(p, { recursive: true, force: false }));
	const rwDb: LifecycleDb | null = apply ? openDatabase(dbFile) : null;
	const roHandle: DatabaseSync | null = rwDb ? null : new DatabaseSync(dbFile, { readOnly: true });
	const handle = rwDb?.handle ?? roHandle;
	if (!handle) throw new Error(`Failed to open lifecycle database: ${dbFile}`);
	try {
		const snap = readDbSnapshot(handle);
		let totalSizeBytes = 0;
		const entries: SessionRetentionEntry[] = names.map((name) => {
			const dirPath = join(sessionsRoot, name);
			const input = buildInput(sessionsRoot, name, dirPath, snap);
			const { decision, reason, ageMs } = decideSessionRetention(input, now, olderThanDays);
			const sizeBytes = input.isSafeChild ? directorySizeBytes(dirPath) : 0;
			totalSizeBytes += sizeBytes;
			return {
				name,
				dirPath,
				runIds: input.runs.map((r) => r.id),
				ageMs,
				sizeBytes,
				decision,
				reason,
				status: decision === "delete" ? "planned" : "kept",
			};
		});
		let deletedSizeBytes = 0;
		let failedCount = 0;
		if (apply && rwDb) {
			for (const entry of entries) {
				if (entry.decision !== "delete") continue;
				options.beforeRemove?.(entry);
				const groups = rwDb.write(() => {
					const recheckInput = buildInput(
						sessionsRoot,
						entry.name,
						entry.dirPath,
						readDbSnapshot(rwDb.handle),
					);
					const recheck = decideSessionRetention(recheckInput, now, olderThanDays);
					if (recheck.decision !== "delete") {
						Object.assign(entry, { decision: "keep", reason: recheck.reason, status: "kept" });
						return null;
					}
					for (const g of recheckInput.groups) markDisposing(rwDb, g.id, now);
					return recheckInput.groups;
				});
				if (!groups) continue;
				try {
					removeFn(entry.dirPath);
					for (const g of groups) clearDisposing(rwDb, g.id, now);
					entry.status = "deleted";
					deletedSizeBytes += entry.sizeBytes;
				} catch (error) {
					entry.status = "failed";
					entry.error = error instanceof Error ? error.message : String(error);
					failedCount += 1;
				}
			}
		}
		return {
			stateDir: options.stateDir,
			olderThanDays,
			apply,
			entries,
			totalSizeBytes,
			deletedSizeBytes,
			failedCount,
		};
	} finally {
		roHandle?.close();
		rwDb?.close();
	}
}

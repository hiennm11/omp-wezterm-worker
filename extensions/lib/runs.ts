/**
 * The worker runs in the lifecycle database.
 *
 * The old registry file was a whole-file write. Two processes that wrote it
 * at the same time lost one of the records. The database holds one row per
 * run, so a write touches one row.
 */

import { controlRefusal } from "./authority.ts";
import { isRemovedBackend, isUnimplementedBackend, unimplementedRunStatus } from "./backend.ts";
import type { LifecycleDb } from "./db.ts";
import type { Job, JobStatus } from "./job.ts";
import { taskKey } from "./owner.ts";
import { readOwnership } from "./ownership.ts";
import { removedRunStatus } from "./removed-backend.ts";

/** The runs that the database holds. */
export interface RunRows {
	/** The runs that were active when the process ended. */
	alive: Job[];
	/** The runs that had already finished. */
	finished: Job[];
}

/** The last serialized payload of each run that this session loaded or wrote. */
export interface RunSnapshots {
	get(job: Job): string | undefined;
	set(job: Job, snapshot: string): unknown;
}

/** True when this session changed the run since it loaded the run or wrote it last. */
export function isRunDirty(job: Job, snapshot: string, snapshots?: RunSnapshots): boolean {
	return snapshots?.get(job) !== snapshot;
}

/**
 * Write the runs of this process into the database.
 *
 * A session writes the row of a run only when this session changed the run
 * since it loaded the run or wrote it last, and only when it holds the
 * authority of the task of that run. The check and the write run in one
 * transaction, so a session that lost the task writes nothing. A run without
 * an ownership row gets its first row. A session without an identity writes as
 * it did before.
 *
 * A finished run keeps its finished status, so a stale copy of a run cannot
 * revive it. A finished run that this session never changed stays as the
 * database holds it (ADR 0044). A change of this session to a finished run
 * still reaches the database, because a reader needs the new flag of a closed
 * pane and the new result.
 */
export function persistRuns(
	db: LifecycleDb,
	sessionId: string | null,
	jobs: Iterable<Job>,
	snapshots?: RunSnapshots,
): void {
	const dirty: Array<{ job: Job; snapshot: string }> = [];
	for (const job of jobs) {
		const snapshot = JSON.stringify(job);
		if (!isRunDirty(job, snapshot, snapshots)) continue;
		dirty.push({ job, snapshot });
	}
	if (dirty.length === 0) return;

	const written: Array<{ job: Job; snapshot: string }> = [];
	db.write(() => {
		for (const { job, snapshot } of dirty) {
			const owner = readOwnership(db, taskKey(job.id)).owner;
			if (controlRefusal(owner, sessionId, job.id)) continue;
			if (writeRun(db, job, snapshot)) written.push({ job, snapshot });
		}
		if (snapshots && written.length > 0) {
			// Defer snapshot updates until the outermost transaction commits so a
			// rollback never leaves a snapshot for a row the database does not hold.
			db.onCommit(() => {
				for (const { job, snapshot } of written) snapshots.set(job, snapshot);
			});
		}
	});
}

/**
 * Write the row of one run.
 *
 * A finished run keeps its finished status, so a stale copy of a run cannot
 * revive it. The other fields of a finished run still change.
 */
function writeRun(db: LifecycleDb, job: Job, payload: string): boolean {
	const result = db.handle
		.prepare(
			`INSERT INTO runs (id, label, task, cwd, status, session_dir, session_file, pane_id, resource_group, created_at, started_at, finished_at, result, error, payload)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
			 ON CONFLICT(id) DO UPDATE SET
			   label = excluded.label,
			   status = excluded.status,
			   session_file = excluded.session_file,
			   pane_id = excluded.pane_id,
			   started_at = excluded.started_at,
			   finished_at = excluded.finished_at,
			   result = excluded.result,
			   error = excluded.error,
			   payload = excluded.payload
			 WHERE NOT (
			   runs.status IN ('completed', 'failed', 'cancelled')
			   AND excluded.status IN ('queued', 'running')
			 )`,
		)
		.run(
			job.id,
			job.label,
			job.task,
			job.cwd,
			job.status,
			job.sessionDir,
			job.sessionFile,
			job.paneId,
			groupOf(job),
			job.createdAt,
			job.startedAt,
			job.finishedAt,
			job.result,
			job.error,
			payload,
		);
	return Number(result.changes) > 0;
}

/**
 * Read the runs of the database.
 *
 * A run that was active when the previous process ended is alive only when
 * its pane exists. A run without a pane has nothing that could be picked up
 * again, so it is history.
 *
 * A run of the removed backend is always history. The extension can no
 * longer attach to it, so it never becomes alive. A run of a backend that is
 * not implemented is history too, because no launch of it exists.
 */
export function loadRuns(db: LifecycleDb, snapshots?: RunSnapshots): RunRows {
	const rows = db.handle.prepare("SELECT id, status, payload FROM runs ORDER BY created_at").all() as Array<{
		id: string;
		status: string;
		payload: string | null;
	}>;
	const alive: Job[] = [];
	const finished: Job[] = [];
	for (const row of rows) {
		const job = jobOf(row);
		if (!job) continue;
		/* A run of the removed backend never runs again. The status becomes
		   the status of an ended run, so the status tool lists it as history. */
		job.status = removedRunStatus(job);
		/* A run of a backend that is not implemented never runs again. */
		job.status = unimplementedRunStatus(job);
		snapshots?.set(job, JSON.stringify(job));
		const active = job.status === "running" || job.status === "queued";
		if (active && job.paneId !== null && !isRemovedBackend(job) && !isUnimplementedBackend(job)) {
			alive.push(job);
		} else finished.push(job);
	}
	return { alive, finished };
}

/**
 * Read only the active runs of the database.
 *
 * Uses a status filter so callers that count active workers do not scan
 * finished history. Applies the same pane and backend filters as `loadRuns`.
 */
export function loadActiveRuns(db: LifecycleDb): Job[] {
	const rows = db.handle
		.prepare("SELECT id, status, payload FROM runs WHERE status IN ('running', 'queued') ORDER BY created_at")
		.all() as Array<{
		id: string;
		status: string;
		payload: string | null;
	}>;
	const alive: Job[] = [];
	for (const row of rows) {
		const job = jobOf(row);
		if (!job) continue;
		job.status = removedRunStatus(job);
		job.status = unimplementedRunStatus(job);
		const active = job.status === "running" || job.status === "queued";
		if (active && job.paneId !== null && !isRemovedBackend(job) && !isUnimplementedBackend(job)) {
			alive.push(job);
		}
	}
	return alive;
}

/**
 * Read specific runs by id from the database.
 *
 * Used to verify whether a locally cached active job has already transitioned
 * to a finished status in the database without scanning the whole table.
 */
export function loadRunsByIds(db: LifecycleDb, ids: readonly string[]): Job[] {
	if (ids.length === 0) return [];
	const placeholders = ids.map(() => "?").join(", ");
	const rows = db.handle
		.prepare(`SELECT id, status, payload FROM runs WHERE id IN (${placeholders})`)
		.all(...ids) as Array<{
		id: string;
		status: string;
		payload: string | null;
	}>;
	const found: Job[] = [];
	for (const row of rows) {
		const job = jobOf(row);
		if (!job) continue;
		job.status = removedRunStatus(job);
		job.status = unimplementedRunStatus(job);
		found.push(job);
	}
	return found;
}

/**
 * The resource group of a run.
 *
 * The group id names the shared resources of the task. A run that has no
 * group has no shared resources.
 */
function groupOf(job: Job): string | null {
	const payload = job as Job & { resourceGroup?: string };
	return typeof payload.resourceGroup === "string" ? payload.resourceGroup : null;
}

/**
 * The job of a database row.
 *
 * The payload holds the whole job. A row without a payload or with a
 * malformed one is skipped.
 */
function jobOf(row: { id: string; status: string; payload: string | null }): Job | null {
	if (!row.payload) return null;
	try {
		const parsed = JSON.parse(row.payload) as Job;
		if (!parsed || typeof parsed !== "object") return null;
		if (parsed.id !== row.id) return null;
		// The column holds the status of the last write. The payload holds the
		// state of that write too, but the column is the authority.
		parsed.status = row.status as JobStatus;
		return parsed;
	} catch {
		return null;
	}
}

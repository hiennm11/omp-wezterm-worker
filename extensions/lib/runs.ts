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

/**
 * Write the runs of this process into the database.
 *
 * A session writes the row of a run only when it holds the authority of the
 * task of that run. The check and the write run in one transaction, so a
 * session that lost the task writes nothing. A run without an ownership row
 * gets its first row. A session without an identity writes as it did before.
 *
 * A run that the database holds already is not written again. A finished run
 * keeps its finished status, so a stale copy of a run cannot revive it. The
 * other fields of a finished run still change, because a reader needs the
 * new flag of a closed pane and the new result.
 */
export function persistRuns(db: LifecycleDb, sessionId: string | null, jobs: Iterable<Job>): void {
	db.write(() => {
		for (const job of jobs) {
			const owner = readOwnership(db, taskKey(job.id)).owner;
			if (controlRefusal(owner, sessionId, job.id)) continue;
			writeRun(db, job);
		}
	});
}

/**
 * Write the row of one run.
 *
 * A finished run keeps its finished status, so a stale copy of a run cannot
 * revive it. The other fields of a finished run still change.
 */
function writeRun(db: LifecycleDb, job: Job): void {
	db.handle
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
			JSON.stringify(job),
		);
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
export function loadRuns(db: LifecycleDb): RunRows {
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
		const active = job.status === "running" || job.status === "queued";
		if (active && job.paneId !== null && !isRemovedBackend(job) && !isUnimplementedBackend(job)) {
			alive.push(job);
		} else finished.push(job);
	}
	return { alive, finished };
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

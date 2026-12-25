/**
 * Launch reservations in the lifecycle database.
 *
 * A reservation holds a slot between `admitLaunch` and the end of the launch.
 * It lives in `launch_reservations`, not `launch_attempts`, so recovery in
 * another tab never treats an in-flight launch as a crash.
 */

import type { LifecycleDb } from "./db.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { runWriteStep } from "./write-retry.ts";

/** One in-flight launch reservation. */
export interface LaunchReservation {
	jobId: string;
	processId: number;
	processStartedAt: string | null;
	createdAt: number;
}

/** The result of probing one process id with `readProcessStart`. */
export type ProcessProbe = { ok: true; startedAt: string | null } | { ok: false };

/** Identity of the current process. */
export interface OwnProcess {
	processId: number;
	processStartedAt: string | null;
}

/**
 * Decide which reservations count toward `maxActiveWorkers` and which are stale.
 *
 * Pure function of the stored reservations, the current process identity, and
 * the process probes. A foreign process that does not exist or has a different
 * start time is stale and does not count. An unreadable or unprobed foreign
 * process is unknown and still counts.
 */
export function classifyReservations(
	reservations: readonly LaunchReservation[],
	own: OwnProcess,
	probes: ReadonlyMap<number, ProcessProbe>,
): { activeIds: string[]; staleIds: string[] } {
	const activeIds: string[] = [];
	const staleIds: string[] = [];
	for (const reservation of reservations) {
		if (reservation.processId === own.processId) {
			if (
				reservation.processStartedAt !== null &&
				own.processStartedAt !== null &&
				reservation.processStartedAt !== own.processStartedAt
			) {
				staleIds.push(reservation.jobId);
			} else {
				activeIds.push(reservation.jobId);
			}
			continue;
		}
		const probe = probes.get(reservation.processId);
		if (!probe?.ok) {
			activeIds.push(reservation.jobId);
			continue;
		}
		if (probe.startedAt === null) {
			staleIds.push(reservation.jobId);
			continue;
		}
		if (reservation.processStartedAt !== null && probe.startedAt !== reservation.processStartedAt) {
			staleIds.push(reservation.jobId);
			continue;
		}
		activeIds.push(reservation.jobId);
	}
	return { activeIds, staleIds };
}

/** Read all current launch reservations. */
export function loadLaunchReservations(db: LifecycleDb): LaunchReservation[] {
	const rows = db.handle
		.prepare(
			"SELECT job_id, process_id, process_started_at, created_at FROM launch_reservations ORDER BY created_at",
		)
		.all() as Record<string, unknown>[];
	return rows.map((row) => ({
		jobId: String(row.job_id),
		processId: Number(row.process_id),
		processStartedAt: row.process_started_at === null ? null : String(row.process_started_at),
		createdAt: Number(row.created_at),
	}));
}

/** Insert one launch reservation row. */
export function insertLaunchReservation(db: LifecycleDb, reservation: LaunchReservation): void {
	db.write(() => {
		db.handle
			.prepare(
				`INSERT INTO launch_reservations (job_id, process_id, process_started_at, created_at)
				 VALUES (?, ?, ?, ?)`,
			)
			.run(reservation.jobId, reservation.processId, reservation.processStartedAt, reservation.createdAt);
	});
}

/** Delete one launch reservation row. */
export function deleteLaunchReservation(db: LifecycleDb, jobId: string): void {
	db.write(() => {
		db.handle.prepare("DELETE FROM launch_reservations WHERE job_id = ?").run(jobId);
	});
}

/**
 * End a launch reservation after the launch starts, fails, or returns early.
 *
 * Deletes the database row through `runWriteStep` so a transient database lock
 * retries instead of leaking a slot. Also removes the id from
 * `rt.requestLaunches` when no job with that id was created.
 */
export function releaseLaunchReservation(rt: WorkerRuntime, jobId: string): void {
	if (!rt.jobs.has(jobId)) {
		rt.requestLaunches = rt.requestLaunches.filter((id) => id !== jobId);
	}
	if (rt.config.maxActiveWorkers > 0 || rt.db !== null) {
		runWriteStep(rt, `launch-reservation:${jobId}`, () => {
			deleteLaunchReservation(rt.openDb(), jobId);
		});
	}
}

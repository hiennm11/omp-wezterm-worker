/**
 * The launch limits.
 *
 * `countActiveWorkers` and `launchRefusal` are pure decisions. `admitLaunch`
 * reads the database and the pane list first, then runs the check and reserves
 * the job id in one synchronous step.
 */

import type { WorkerConfig } from "./config.ts";
import type { LifecycleDb } from "./db.ts";
import { isActive, type Job } from "./job.ts";
import {
	classifyReservations,
	deleteLaunchReservation,
	insertLaunchReservation,
	loadLaunchReservations,
	type ProcessProbe,
} from "./launch-reservations.ts";
import { ensureOwnProcessStart } from "./owner.ts";
import { type PaneState, paneStatesOf } from "./pane.ts";
import { readProcessStart } from "./process-table.ts";
import { loadActiveRuns, loadRunsByIds } from "./runs.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** A worker transcript lives in <stateDir>/sessions/<jobId>/<file>.jsonl. */
const WORKER_SESSION = /[\\/]sessions[\\/]wz-[0-9a-z]+-[0-9a-z]+[\\/][^\\/]+\.jsonl$/i;

/** True when this session file belongs to a worker that this extension started. */
export function isWorkerSession(sessionFile: string | null | undefined): boolean {
	return typeof sessionFile === "string" && WORKER_SESSION.test(sessionFile);
}

export type LimitRule = "nestedWorker" | "maxActiveWorkers" | "maxLaunchesPerRequest";

export interface Refusal {
	rule: LimitRule;
	message: string;
}

/**
 * The candidate active jobs before checking the pane list.
 *
 * Combines the local runtime map and the database rows by id. A local finished
 * status is final, a local launch without a pane id always counts, and the
 * database column is the authority for a local active job that has a row.
 */
function activeCandidates(local: ReadonlyMap<string, Job>, stored: readonly Job[]): Job[] {
	const storedById = new Map<string, Job>();
	for (const job of stored) storedById.set(job.id, job);

	const ids = new Set<string>([...local.keys(), ...storedById.keys()]);
	const candidates: Job[] = [];
	for (const id of ids) {
		const localJob = local.get(id);
		const storedJob = storedById.get(id);
		if (localJob) {
			if (!isActive(localJob)) continue;
			if (localJob.paneId === null) {
				candidates.push(localJob);
				continue;
			}
			if (storedJob) {
				if (!isActive(storedJob)) continue;
				candidates.push(localJob);
			} else {
				candidates.push(localJob);
			}
		} else if (storedJob && isActive(storedJob)) {
			candidates.push(storedJob);
		}
	}
	return candidates;
}

/**
 * The ids of the workers that count toward `maxActiveWorkers`.
 *
 * Pure function of the local jobs, stored rows, and pane states. A pane state
 * of "gone" removes the job from the count; "present" and "unknown" keep it so
 * an unreadable pane list never frees a slot.
 */
export function countActiveWorkers(
	local: ReadonlyMap<string, Job>,
	stored: readonly Job[],
	panes: ReadonlyMap<string, PaneState>,
): string[] {
	return activeCandidates(local, stored)
		.filter((job) => job.paneId === null || panes.get(job.id) !== "gone")
		.map((job) => job.id);
}

/** The reason a launch is refused now, or null when it is allowed. */
export function launchRefusal(
	jobs: ReadonlyMap<string, Job>,
	requestLaunches: readonly string[],
	config: Pick<WorkerConfig, "maxActiveWorkers" | "maxLaunchesPerRequest">,
	sessionFile: string | null | undefined,
	activeIds: readonly string[],
): Refusal | null {
	if (isWorkerSession(sessionFile)) {
		return {
			rule: "nestedWorker",
			message: `This process is a worker (${sessionFile}). A worker cannot launch another worker. Report your result instead.`,
		};
	}

	const max = config.maxActiveWorkers;
	if (max > 0 && activeIds.length >= max) {
		return {
			rule: "maxActiveWorkers",
			message: `${activeIds.length} worker(s) are active (${activeIds.join(", ")}). The limit is ${max} (maxActiveWorkers). Wait for a worker to finish, or cancel one, then try again.`,
		};
	}

	const maxLaunches = config.maxLaunchesPerRequest;
	if (maxLaunches > 0) {
		// A launch that failed before its pane existed did not use a pane.
		const launched = requestLaunches.filter((id) => {
			const job = jobs.get(id);
			return !job || isActive(job) || job.startedAt !== null;
		}).length;
		if (launched >= maxLaunches) {
			return {
				rule: "maxLaunchesPerRequest",
				message: `This request already launched ${launched} worker(s). The limit is ${maxLaunches} (maxLaunchesPerRequest). The next user prompt resets the count.`,
			};
		}
	}
	return null;
}

function loadStoredForActiveCount(db: LifecycleDb, local: ReadonlyMap<string, Job>): Job[] {
	const activeStored = loadActiveRuns(db);
	const storedIds = new Set(activeStored.map((job) => job.id));
	const missingLocalIds = [...local.values()]
		.filter((job) => isActive(job) && job.paneId !== null && !storedIds.has(job.id))
		.map((job) => job.id);
	const localStored = missingLocalIds.length > 0 ? loadRunsByIds(db, missingLocalIds) : [];
	return [...activeStored, ...localStored];
}

/**
 * Check the limits and reserve a job id.
 *
 * When `maxActiveWorkers` is positive, reads the runs, panes, and reservations
 * first, probes foreign reservation processes, then runs the final check and
 * inserts the reservation row inside one synchronous write transaction.
 */
export async function admitLaunch(
	rt: WorkerRuntime,
	sessionFile: string | null | undefined,
): Promise<{ jobId: string } | { refusal: Refusal }> {
	if (rt.config.maxActiveWorkers <= 0 || isWorkerSession(sessionFile)) {
		const refusal = launchRefusal(rt.jobs, rt.requestLaunches, rt.config, sessionFile, []);
		if (refusal) return { refusal };
		const jobId = rt.nextJobId();
		rt.requestLaunches.push(jobId);
		return { jobId };
	}

	const db = rt.openDb();
	const initialStored = loadStoredForActiveCount(db, rt.jobs);
	const withPanes = activeCandidates(rt.jobs, initialStored).filter((job) => job.paneId !== null);
	const panes = withPanes.length > 0 ? await paneStatesOf(rt, withPanes) : new Map<string, PaneState>();

	await ensureOwnProcessStart(rt);
	const initialReservations = loadLaunchReservations(db);
	const probes = new Map<number, ProcessProbe>();
	for (const reservation of initialReservations) {
		if (reservation.processId === rt.processId || probes.has(reservation.processId)) continue;
		probes.set(reservation.processId, await readProcessStart(rt, reservation.processId));
	}

	return db.write(() => {
		const stored = loadStoredForActiveCount(db, rt.jobs);
		const reservations = loadLaunchReservations(db);
		const { activeIds: reservationIds, staleIds } = classifyReservations(
			reservations,
			{ processId: rt.processId, processStartedAt: rt.processStartedAt },
			probes,
		);
		for (const staleJobId of staleIds) {
			deleteLaunchReservation(db, staleJobId);
		}
		const activeIds = [...new Set([...countActiveWorkers(rt.jobs, stored, panes), ...reservationIds])];
		const refusal = launchRefusal(rt.jobs, rt.requestLaunches, rt.config, sessionFile, activeIds);
		if (refusal) return { refusal };
		const jobId = rt.nextJobId();
		insertLaunchReservation(db, {
			jobId,
			processId: rt.processId,
			processStartedAt: rt.processStartedAt,
			createdAt: Date.now(),
		});
		db.onCommit(() => {
			rt.requestLaunches.push(jobId);
		});
		return { jobId };
	});
}

/** A user prompt starts a new request. */
export function startRequest(rt: WorkerRuntime): void {
	rt.requestLaunches = [];
}

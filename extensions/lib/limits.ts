/**
 * The launch limits.
 *
 * `countActiveWorkers` and `launchRefusal` are pure decisions. `admitLaunch`
 * reads the database and the pane list first, then runs the check and reserves
 * the job id in one synchronous step.
 */

import type { WorkerConfig } from "./config.ts";
import { isActive, type Job } from "./job.ts";
import { type PaneState, paneStatesOf } from "./pane.ts";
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
		.filter((job) => job.paneId === null || panes.get(job.paneId) !== "gone")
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

/**
 * Check the limits and reserve a job id.
 *
 * Reads the database and pane states first when `maxActiveWorkers` is positive,
 * then runs the limit check and id reservation in one synchronous step.
 */
export async function admitLaunch(
	rt: WorkerRuntime,
	sessionFile: string | null | undefined,
): Promise<{ jobId: string } | { refusal: Refusal }> {
	let stored: Job[] = [];
	let panes = new Map<string, PaneState>();
	if (rt.config.maxActiveWorkers > 0 && !isWorkerSession(sessionFile)) {
		const db = rt.openDb();
		const activeStored = loadActiveRuns(db);
		const storedIds = new Set(activeStored.map((job) => job.id));
		const missingLocalIds = [...rt.jobs.values()]
			.filter((job) => isActive(job) && job.paneId !== null && !storedIds.has(job.id))
			.map((job) => job.id);
		const localStored = missingLocalIds.length > 0 ? loadRunsByIds(db, missingLocalIds) : [];
		stored = [...activeStored, ...localStored];
		const withPanes = activeCandidates(rt.jobs, stored).filter((job) => job.paneId !== null);
		if (withPanes.length > 0) {
			panes = await paneStatesOf(rt, withPanes);
		}
	}
	const activeIds = rt.config.maxActiveWorkers > 0 ? countActiveWorkers(rt.jobs, stored, panes) : [];
	const refusal = launchRefusal(rt.jobs, rt.requestLaunches, rt.config, sessionFile, activeIds);
	if (refusal) return { refusal };
	const jobId = rt.nextJobId();
	rt.requestLaunches.push(jobId);
	return { jobId };
}

/** A user prompt starts a new request. */
export function startRequest(rt: WorkerRuntime): void {
	rt.requestLaunches = [];
}

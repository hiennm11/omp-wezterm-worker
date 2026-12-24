/**
 * The decision that a closing session releases its running tasks.
 *
 * A main session that closes must give up the tasks that it still supervises.
 * The next process of the same session then adopts the running worker through
 * the existing path of a released row. See
 * docs/adr/0019-a-closing-session-releases-its-running-tasks.md.
 *
 * The decision is a pure function of the ownership row, the job list, the
 * session id, the process id and the process start time. It reads no
 * database and starts no program, so a test can prove it without a pane.
 */

import { isDatabaseLockedError } from "./db.ts";
import { taskKey } from "./owner.ts";
import { readOwnership, releaseOwnership } from "./ownership.ts";
import { releaseRunState } from "./release-state.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { scheduleWriteStep, stopWriteRetryTimer } from "./write-retry.ts";

/** Build the write-retry step name for a deferred session release. */
function releaseWriteStepName(jobId: string, sessionId: string, generation: number): string {
	return `release:${encodeURIComponent(sessionId)}:${jobId}:${generation}`;
}

/** Remove waiting deferred release steps that belong to `sessionId`, keeping all other sessions. */
export function clearPendingReleasesForSession(rt: WorkerRuntime, sessionId: string | null): void {
	if (!sessionId) return;
	const prefix = `release:${encodeURIComponent(sessionId)}:`;
	for (const key of [...rt.pendingWrites.keys()]) {
		if (key.startsWith(prefix)) rt.pendingWrites.delete(key);
	}
	if (rt.pendingWrites.size === 0) stopWriteRetryTimer(rt);
}

/** The longest wait for the external actions that already started. */
export const RELEASE_WAIT_MS = 1000;

/** The state of a worker that the runtime holds. */
export interface ReleaseJob {
	/** The id of the worker. */
	id: string;
	/** The status of the worker. */
	status: string;
}

/** The ownership row of one task. */
export interface ReleaseOwner {
	/** The session that owns the task. */
	sessionId: string;
	/** The process that owns the task. */
	processId: number | null;
	/** The start time of the process that owns the task. */
	processStartedAt: string | null;
	/** The phase of the row. */
	phase: string;
}

/** The ownership rows of the tasks, indexed by the id of the worker. */
export type ReleaseOwners = Record<string, ReleaseOwner>;

/**
 * Whether the ownership row names this process and this session.
 *
 * A row of another process stays as it is. A row of another session stays as
 * it is. A row that is not active holds no authority to give away.
 */
export function belongsToThisProcess(
	owner: ReleaseOwner,
	sessionId: string | null,
	processId: number,
	processStartedAt: string | null,
): boolean {
	if (sessionId === null) return false;
	if (owner.phase !== "active") return false;
	if (owner.sessionId !== sessionId) return false;
	if (owner.processId !== processId) return false;
	return owner.processStartedAt === processStartedAt;
}

/**
 * The ids of the tasks that the closing session releases.
 *
 * A row is released only when all three conditions hold. The session id
 * matches. The process id and the process start time match this process. The
 * job is still active.
 *
 * A row of a run that ended stays as it is. A row of another process stays as
 * it is. The row of another session stays as it is.
 */
export function releaseableJobIds(
	owners: ReleaseOwners,
	jobs: readonly ReleaseJob[],
	sessionId: string | null,
	processId: number,
	processStartedAt: string | null,
): string[] {
	const released: string[] = [];
	for (const job of jobs) {
		if (job.status !== "running" && job.status !== "queued") continue;
		if (!Object.hasOwn(owners, job.id)) continue;
		const owner = owners[job.id];
		if (!belongsToThisProcess(owner, sessionId, processId, processStartedAt)) continue;
		released.push(job.id);
	}
	return released;
}

/**
 * Wait for the external actions that already started.
 *
 * The wait ends when every action settled or when the limit passed. The
 * names of the actions that did not settle are returned, so the caller can
 * report them.
 */
export async function awaitSettledActions(rt: WorkerRuntime, limitMs: number): Promise<string[]> {
	const deadline = Date.now() + limitMs;
	while (rt.pendingActions.size > 0 && Date.now() < deadline) {
		const { promise, resolve } = Promise.withResolvers<void>();
		setTimeout(resolve, 25);
		await promise;
	}
	return [...rt.pendingActions];
}

/** Result of releasing the running tasks of a session. */
export interface ReleaseSessionOutcome {
	/** Task ids whose ownership row moved to `released`. */
	released: string[];
	/** Task ids whose release hit a lock (deferred on switch, skipped on shutdown). */
	deferred: string[];
	/** All task ids that belonged to this session and were targeted for release. */
	targeted: string[];
	/** True when a database lock error interrupted the release loop. */
	locked: boolean;
}

/**
 * Select the active task ids currently owned by this session and process.
 *
 * Uses read-only database queries so it works while another process holds the
 * write lock. Shared by `releaseSessionTasks` and `releaseOwnedRunStates`.
 */
export function selectReleasableJobIds(rt: WorkerRuntime): string[] {
	const db = rt.openDb();
	const jobs = [...rt.jobs.values()];
	const owners: ReleaseOwners = {};
	for (const job of jobs) {
		const owner = readOwnership(db, taskKey(job.id)).owner;
		if (!owner) continue;
		owners[job.id] = {
			sessionId: owner.sessionId,
			processId: owner.processId,
			processStartedAt: owner.processStartedAt,
			phase: owner.phase,
		};
	}
	return releaseableJobIds(owners, jobs, rt.sessionId, rt.processId, rt.processStartedAt);
}

/**
 * Close bridges and clear handovers only for tasks owned by this session and process.
 *
 * Called when shutdown hits a database lock before `releaseSessionTasks` runs.
 */
export async function releaseOwnedRunStates(rt: WorkerRuntime): Promise<void> {
	const ids = selectReleasableJobIds(rt);
	for (const id of ids) {
		const job = rt.jobs.get(id);
		if (!job) continue;
		try {
			await releaseRunState(rt, job);
		} catch (e) {
			rt.errors.push(
				`The local release of worker ${id} failed: ${e instanceof Error ? e.message : String(e)}`,
			);
		}
	}
}

/**
 * Release the running tasks of this session.
 *
 * Each row moves directly to `released` in one transaction after external
 * actions settle, so a lock can never leave a row at `releasing`. A non-lock
 * failure on one worker does not stop the release of the next worker. After
 * the first lock error, no further database writes run, while every targeted
 * worker still closes its bridge and clears its handover.
 *
 * When `deferOnLock` is true (session switch), each locked release is queued
 * on `write-retry.ts` pinned to the old session id and generation.
 */
export async function releaseSessionTasks(
	rt: WorkerRuntime,
	options: { deferOnLock?: boolean } = {},
): Promise<ReleaseSessionOutcome> {
	const ids = selectReleasableJobIds(rt);
	if (ids.length === 0) return { released: [], deferred: [], targeted: [], locked: false };
	const db = rt.openDb();

	const unsettled = await awaitSettledActions(rt, RELEASE_WAIT_MS);
	if (unsettled.length > 0) {
		rt.errors.push(
			`The release of ${ids.length} task(s) went on with ${unsettled.length} action(s) that did not settle: ${unsettled.join(", ")}.`,
		);
	}

	const released: string[] = [];
	const deferred: string[] = [];
	let locked = false;

	const enqueueDeferred = (id: string, sessionId: string, generation: number): void => {
		deferred.push(id);
		if (!options.deferOnLock) return;
		scheduleWriteStep(
			rt,
			releaseWriteStepName(id, sessionId, generation),
			() => {
				releaseOwnership(rt.openDb(), taskKey(id), sessionId, generation, Date.now());
			},
			"db",
		);
	};

	for (const id of ids) {
		const owner = readOwnership(db, taskKey(id)).owner;
		if (!owner) continue;
		const key = taskKey(id);
		if (locked) {
			enqueueDeferred(id, owner.sessionId, owner.generation);
		} else {
			try {
				const outcome = releaseOwnership(db, key, owner.sessionId, owner.generation, Date.now());
				if (!outcome.ok) {
					rt.errors.push(`The release of worker ${id} failed: ${outcome.reason}`);
					continue;
				}
				released.push(id);
			} catch (e) {
				if (isDatabaseLockedError(e)) {
					locked = true;
					if (options.deferOnLock) rt.pausePolls();
					enqueueDeferred(id, owner.sessionId, owner.generation);
				} else {
					rt.errors.push(`The release of worker ${id} failed: ${e instanceof Error ? e.message : String(e)}`);
					continue;
				}
			}
		}
		const job = rt.jobs.get(id);
		if (job) {
			try {
				await releaseRunState(rt, job);
			} catch (e) {
				rt.errors.push(
					`The local release of worker ${id} failed: ${e instanceof Error ? e.message : String(e)}`,
				);
			}
		}
	}
	return { released, deferred, targeted: ids, locked };
}

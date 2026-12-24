/**
 * Resilient session recovery for `session_start`, `session_switch` and `session_branch`.
 *
 * Each recovery step and each worker attachment runs separately. A non-lock
 * error goes to `rt.errors` and the remaining steps continue. A database lock
 * error stops the current pass after one lock wait and retries every
 * `RECOVERY_RETRY_MS` until the recovery finishes, switches, or shuts down.
 */

import { attachWorker } from "./attach.ts";
import { databaseFile, isDatabaseLockedError } from "./db.ts";
import { replayEvents } from "./event-wake.ts";
import { releaseEndedGroups } from "./group-recovery.ts";
import { isActive, type Job } from "./job.ts";
import { migrateRegistry } from "./migrate.ts";
import { acquireTask, maySupervise, taskKey } from "./owner.ts";
import { readOwnership } from "./ownership.ts";
import { findLiveWorkers } from "./process-table.ts";
import { recoverTask } from "./recover-task.ts";
import { reconcileAttempts } from "./recovery.ts";
import { loadRunsByIds } from "./runs.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { clearPendingReleasesForSession } from "./session-release.ts";
import { reconcileStopIntents } from "./stop-reconcile.ts";
import { leaseAnswerText } from "./supervision.ts";

/** How often a waiting recovery pass retries after a database lock error. */
export const RECOVERY_RETRY_MS = 5000;

type RecoveryStep =
	| { kind: "registry" }
	| { kind: "migrate" }
	| { kind: "attempts" }
	| { kind: "attach"; jobId: string }
	| { kind: "stop-intents" }
	| { kind: "groups" }
	| { kind: "results" }
	| { kind: "events" };

export interface SessionRecoveryOptions {
	deliver: (job: Job) => void;
	mode: "start" | "switch";
	eventName?: string;
	logInfo?: (message: string) => void;
	logWarn?: (message: string) => void;
	logError?: (message: string) => void;
}

interface RecoveryPlan {
	readonly epoch: number;
	readonly startedAt: number;
	readonly options: SessionRecoveryOptions;
	steps: RecoveryStep[];
	waited: boolean;
}

export interface SessionRecoveryState {
	registryLoaded: boolean;
	registryStateDir: string | null;
	boundStateDir: string | null;
	restoredAlive: Job[];
	timer: NodeJS.Timeout | null;
	runningEpoch: number | null;
	inFlight: Promise<void> | null;
	epoch: number;
	plan: RecoveryPlan | null;
}

export function createSessionRecoveryState(): SessionRecoveryState {
	return {
		registryLoaded: false,
		registryStateDir: null,
		boundStateDir: null,
		restoredAlive: [],
		timer: null,
		runningEpoch: null,
		inFlight: null,
		epoch: 0,
		plan: null,
	};
}

/** True when the registry has been loaded for the current state directory. */
export function isRegistryLoaded(rt: WorkerRuntime): boolean {
	return rt.recovery.registryLoaded && rt.recovery.registryStateDir === rt.config.stateDir;
}

/** Format a database access error so it always names the database file. */
export function formatDatabaseAccessError(rt: WorkerRuntime, error: unknown): string {
	const file = databaseFile(rt.config.stateDir);
	const message = error instanceof Error ? error.message : String(error);
	if (message.includes(file)) return message;
	return `Database ${file} is unavailable: ${message}`;
}

/**
 * Load the registry into `rt.jobs` once for the current state directory.
 *
 * A late read never replaces a job that is already in `rt.jobs`, such as a
 * worker that this session started after a failed initial load. An initial
 * factory load on a new state directory passes `replace: true` so stale jobs
 * from a previous test state directory do not shadow the new database.
 */
export function ensureRegistryLoaded(rt: WorkerRuntime, options: { replace?: boolean } = {}): void {
	if (isRegistryLoaded(rt)) return;
	const restored = rt.readRegistry();
	for (const job of [...restored.finished, ...restored.alive]) {
		if (options.replace || !rt.jobs.has(job.id)) rt.jobs.set(job.id, job);
	}
	rt.recovery.restoredAlive = restored.alive;
	rt.recovery.registryLoaded = true;
	rt.recovery.registryStateDir = rt.config.stateDir;
}

/** Stop any active recovery retry timer and invalidate in-flight passes. */
export function stopSessionRecovery(rt: WorkerRuntime): void {
	rt.recovery.epoch += 1;
	if (rt.recovery.timer !== null) {
		clearInterval(rt.recovery.timer);
		rt.recovery.timer = null;
	}
	rt.recovery.plan = null;
}

function drainErrorsTo(rt: WorkerRuntime, logError?: (message: string) => void): void {
	if (!logError) return;
	for (const message of rt.errors.splice(0)) logError(`[wezterm-worker] ${message}`);
}

function attachCandidateIds(rt: WorkerRuntime, mode: "start" | "switch"): string[] {
	if (mode === "start") return rt.recovery.restoredAlive.map((job) => job.id);
	const ids = new Set<string>();
	for (const job of rt.jobs.values()) if (job.status === "running") ids.add(job.id);
	for (const job of rt.recovery.restoredAlive) if (job.status === "running") ids.add(job.id);
	return [...ids];
}

function buildSteps(rt: WorkerRuntime, mode: "start" | "switch"): RecoveryStep[] {
	const loaded = isRegistryLoaded(rt);
	const steps: RecoveryStep[] = loaded ? [] : [{ kind: "registry" }];
	steps.push({ kind: "migrate" }, { kind: "attempts" });
	if (loaded) {
		for (const jobId of attachCandidateIds(rt, mode)) steps.push({ kind: "attach", jobId });
	}
	steps.push({ kind: "stop-intents" }, { kind: "groups" }, { kind: "results" }, { kind: "events" });
	return steps;
}

async function runAttachStep(rt: WorkerRuntime, plan: RecoveryPlan, jobId: string): Promise<void> {
	const { epoch, startedAt, options } = plan;
	const job = rt.jobs.get(jobId);
	if (!job || !isActive(job)) return;
	if (rt.monitors.has(job.id)) return;

	const db = rt.openDb();
	const stored = loadRunsByIds(db, [jobId])[0];
	if (stored && !isActive(stored)) return;

	// If the user explicitly released this worker after recovery began, do not re-acquire it.
	const owner = readOwnership(db, taskKey(job.id)).owner;
	if (owner && owner.phase === "released" && owner.updatedAt > startedAt) return;

	const acquisition = await acquireTask(rt, job.id);
	if (rt.recovery.epoch !== epoch) return;

	if (!maySupervise(acquisition)) {
		if (options.mode === "switch") {
			if (!acquisition.acquired) {
				options.logInfo?.(
					`[wezterm-worker] ${options.eventName ?? "session_switch"} skipped task ${job.id}: ${acquisition.reason}.`,
				);
			}
			return;
		}
		options.logWarn?.(
			`[wezterm-worker] Worker ${job.id} stays read-only: ${acquisition.acquired ? "" : acquisition.reason}`,
		);
		if (!acquisition.acquired && acquisition.lease !== undefined) {
			options.logWarn?.(
				`[wezterm-worker] The lease of session ${rt.sessionId ?? "unknown"} is ` +
					`${leaseAnswerText(acquisition.lease)}. Worker ${job.id} stays read-only.`,
			);
		}
		return;
	}
	if (options.mode === "switch" && acquisition.acquired) {
		options.logInfo?.(
			`[wezterm-worker] ${options.eventName ?? "session_switch"} acquired task ${job.id}, generation ${acquisition.generation}.`,
		);
	}
	// Re-check live state after `await` in case the user cancelled or attached meanwhile.
	if (!isActive(job) || rt.monitors.has(job.id)) return;
	await attachWorker(rt, job, options.deliver);
}

async function runSingleStep(rt: WorkerRuntime, plan: RecoveryPlan, step: RecoveryStep): Promise<void> {
	const { epoch, startedAt, options } = plan;
	if (step.kind === "registry") {
		ensureRegistryLoaded(rt);
		const attachSteps: RecoveryStep[] = attachCandidateIds(rt, options.mode).map((jobId) => ({
			kind: "attach",
			jobId,
		}));
		const stopIdx = plan.steps.findIndex((s) => s.kind === "stop-intents");
		if (stopIdx >= 0 && attachSteps.length > 0) {
			plan.steps.splice(stopIdx, 0, ...attachSteps);
		}
		return;
	}
	if (step.kind === "migrate") {
		const db = rt.openDb();
		const migration = migrateRegistry(db, rt.config.stateDir, 0);
		if (migration.failure?.kind === "malformed") {
			options.logError?.(`[wezterm-worker] The registry file was not migrated: ${migration.failure.detail}`);
		}
		return;
	}
	if (step.kind === "attempts") {
		const workers = await findLiveWorkers(rt);
		if (rt.recovery.epoch !== epoch) return;
		reconcileAttempts(rt, workers, rt.sessionId, Date.now(), undefined, startedAt);
		return;
	}
	if (step.kind === "attach") {
		await runAttachStep(rt, plan, step.jobId);
		return;
	}
	if (step.kind === "stop-intents") {
		const intents = await reconcileStopIntents(rt, [...rt.jobs.values()], Date.now(), startedAt);
		if (rt.recovery.epoch !== epoch) return;
		if (intents.confirmed.length > 0 || intents.failed.length > 0) {
			options.logInfo?.(
				`[wezterm-worker] The startup recovery settled ${intents.confirmed.length} confirmed and ` +
					`${intents.failed.length} failed stop intent(s).`,
			);
		}
		return;
	}
	if (step.kind === "groups") {
		const freed = await releaseEndedGroups(rt, [...rt.jobs.values()], Date.now());
		if (rt.recovery.epoch !== epoch) return;
		if (freed.length > 0) {
			options.logInfo?.(`[wezterm-worker] The startup recovery freed ${freed.length} resource group(s).`);
		}
		return;
	}
	if (step.kind === "results") {
		const replayed = recoverTask(rt, [...rt.jobs.values()], options.deliver, Date.now(), startedAt);
		if (options.mode === "switch" && replayed.length > 0) {
			options.logInfo?.(
				`[wezterm-worker] ${options.eventName ?? "session_switch"} recovered ${replayed.length} result(s): ` +
					`${replayed.map((job) => job.id).join(", ")}.`,
			);
		}
		return;
	}
	if (step.kind === "events") {
		const woken = replayEvents(rt, Date.now());
		if (woken.length > 0) {
			options.logInfo?.(
				`[wezterm-worker] The startup recovery woke the session for ${woken.length} event(s).`,
			);
		}
	}
}

/** Run one recovery pass; called immediately on start/switch and on each retry tick. */
export async function runRecoveryPass(rt: WorkerRuntime): Promise<void> {
	const plan = rt.recovery.plan;
	if (!plan) return;
	const epoch = plan.epoch;

	// Never run two passes concurrently. A retry for the same epoch skips if
	// already running; a newer plan waits for the old pass to unwind first.
	while (rt.recovery.inFlight !== null) {
		if (rt.recovery.runningEpoch === epoch) return;
		await rt.recovery.inFlight;
		if (rt.recovery.epoch !== epoch || rt.recovery.plan !== plan) return;
	}

	const done = Promise.withResolvers<void>();
	rt.recovery.inFlight = done.promise;
	rt.recovery.runningEpoch = epoch;
	try {
		while (plan.steps.length > 0) {
			if (rt.recovery.epoch !== epoch) return;
			const step = plan.steps[0];
			try {
				await runSingleStep(rt, plan, step);
				if (rt.recovery.epoch !== epoch) return;
				plan.steps.shift();
			} catch (e) {
				if (rt.recovery.epoch !== epoch) return;
				const message = e instanceof Error ? e.message : String(e);
				if (isDatabaseLockedError(e)) {
					plan.waited = true;
					rt.errors.push(`Recovery step ${step.kind} waited on a database lock: ${message}`);
					if (rt.recovery.timer === null) {
						rt.recovery.timer = rt.timers.setInterval(() => {
							void runRecoveryPass(rt);
						}, RECOVERY_RETRY_MS);
					}
					break;
				}
				rt.errors.push(`Recovery step ${step.kind} failed: ${message}`);
				plan.steps.shift();
			}
		}
		if (rt.recovery.epoch === epoch && plan.steps.length === 0) {
			if (rt.recovery.timer !== null) {
				clearInterval(rt.recovery.timer);
				rt.recovery.timer = null;
			}
			if (plan.waited) {
				plan.options.logInfo?.(
					"[wezterm-worker] Session recovery completed after waiting for the database lock.",
				);
			}
			rt.recovery.plan = null;
		}
	} finally {
		if (rt.recovery.inFlight === done.promise) {
			rt.recovery.inFlight = null;
			rt.recovery.runningEpoch = null;
		}
		if (rt.recovery.epoch === epoch) drainErrorsTo(rt, plan.options.logError);
		done.resolve();
	}
}

/** Start a fresh session recovery and run its first pass. */
export async function startSessionRecovery(
	rt: WorkerRuntime,
	options: SessionRecoveryOptions,
): Promise<void> {
	stopSessionRecovery(rt);
	// Drop any deferred switch-release steps queued for this same session so
	// they cannot release tasks after the session switched back.
	clearPendingReleasesForSession(rt, rt.sessionId);
	const epoch = rt.recovery.epoch;
	rt.recovery.plan = {
		epoch,
		startedAt: Date.now(),
		options,
		steps: buildSteps(rt, options.mode),
		waited: false,
	};
	await runRecoveryPass(rt);
}

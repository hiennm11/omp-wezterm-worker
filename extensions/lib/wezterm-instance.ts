/**
 * WezTerm GUI instance scoping (ADR 0063).
 *
 * Each WezTerm GUI process sets WEZTERM_UNIX_SOCKET ending with
 * `gui-sock-<pid>`, and a new instance restarts pane numbers from 0.
 * Recording the socket, process id and process start time prevents a pane
 * command from acting on a reused pane id in a different instance.
 */

import type { Job } from "./job.ts";
import { readProcessStart } from "./process-table.ts";
import type { WorkerRuntime } from "./runtime.ts";

/** The WezTerm GUI instance that owns a worker pane. */
export interface WeztermInstance {
	/** Value of WEZTERM_UNIX_SOCKET at launch, or null when the variable was absent. */
	socket: string | null;
	/** Process id parsed from `gui-sock-<pid>`, or null when the socket names no pid. */
	processId: number | null;
	/** UTC ISO start time of that process at launch, or null when unavailable or no pid. */
	processStartedAt: string | null;
}

/** Result of probing the recorded WezTerm GUI process. */
export type InstanceProbe =
	| { kind: "skipped" }
	| { kind: "dead" }
	| { kind: "alive_verified" }
	| { kind: "alive_started"; startedAt: string | null }
	| { kind: "unreadable" };

/** Decision on whether a WezTerm command may target a job's recorded instance. */
export type InstanceDecision =
	| { state: "live"; env: NodeJS.ProcessEnv | undefined }
	| { state: "gone"; reason: string }
	| { state: "unknown"; reason: string };

const GUI_SOCK_PID = /(?:^|[\\/])gui-sock-(\d+)$/;

/** Parse the GUI process id from a WEZTERM_UNIX_SOCKET path, or null when absent. */
export function parseWeztermSocketPid(socket: string): number | null {
	const match = GUI_SOCK_PID.exec(socket.trim());
	if (!match) return null;
	const pid = Number(match[1]);
	if (!Number.isSafeInteger(pid) || pid <= 0) return null;
	return pid;
}

/** Read WEZTERM_UNIX_SOCKET from explicit launch env or the current process env. */
export function readWeztermSocket(env?: NodeJS.ProcessEnv): string | null {
	const raw = env && "WEZTERM_UNIX_SOCKET" in env ? env.WEZTERM_UNIX_SOCKET : process.env.WEZTERM_UNIX_SOCKET;
	const trimmed = raw?.trim() ?? "";
	return trimmed.length > 0 ? trimmed : null;
}

/** Check whether a process id currently exists without sending a signal. */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** Build the environment override for a recorded WezTerm socket, or undefined when unscoped. */
export function weztermSocketEnv(
	instance: WeztermInstance | null | undefined,
): NodeJS.ProcessEnv | undefined {
	if (!instance?.socket) return undefined;
	return { WEZTERM_UNIX_SOCKET: instance.socket };
}

/**
 * Pure decision on whether a WezTerm command may run for the recorded instance.
 *
 * A job without a record is `unknown`. A record with `socket: null` marks a
 * launch without WEZTERM_UNIX_SOCKET and keeps the unscoped behavior. A
 * socket without a pid uses the socket and skips the process check.
 */
export function decideWeztermInstance(
	instance: WeztermInstance | null | undefined,
	probe: InstanceProbe,
	jobId?: string,
): InstanceDecision {
	const id = jobId ?? "this worker";
	if (!instance) {
		return { state: "unknown", reason: `The WezTerm instance of worker ${id} is unknown.` };
	}
	if (instance.socket === null) {
		return { state: "live", env: undefined };
	}
	const env: NodeJS.ProcessEnv = { WEZTERM_UNIX_SOCKET: instance.socket };
	if (instance.processId === null) {
		return { state: "live", env };
	}
	if (probe.kind === "dead") {
		return {
			state: "gone",
			reason: `The WezTerm instance (pid ${instance.processId}) of worker ${id} is no longer running.`,
		};
	}
	if (probe.kind === "unreadable") {
		return {
			state: "unknown",
			reason: `The start time of the WezTerm instance (pid ${instance.processId}) of worker ${id} cannot be read.`,
		};
	}
	if (probe.kind === "alive_verified") {
		return { state: "live", env };
	}
	if (probe.kind === "alive_started") {
		if (probe.startedAt === null) {
			return {
				state: "gone",
				reason: `The WezTerm instance (pid ${instance.processId}) of worker ${id} is no longer running.`,
			};
		}
		if (instance.processStartedAt === null) {
			return {
				state: "unknown",
				reason: `The start time of the WezTerm instance (pid ${instance.processId}) of worker ${id} is unknown.`,
			};
		}
		if (probe.startedAt !== instance.processStartedAt) {
			return {
				state: "gone",
				reason: `The WezTerm instance (pid ${instance.processId}) of worker ${id} ended and its process id was reused.`,
			};
		}
		return { state: "live", env };
	}
	return { state: "unknown", reason: `The WezTerm instance of worker ${id} is unknown.` };
}

function verificationKey(jobId: string, instance: WeztermInstance): string {
	return `${jobId}:${instance.processId}:${instance.processStartedAt}`;
}

/** Record the current WezTerm instance on a job during launch. */
export async function recordWeztermInstance(
	rt: WorkerRuntime,
	job: Job,
	env?: NodeJS.ProcessEnv,
): Promise<WeztermInstance> {
	const socket = readWeztermSocket(env);
	if (socket === null) {
		const record: WeztermInstance = { socket: null, processId: null, processStartedAt: null };
		job.weztermInstance = record;
		return record;
	}
	const processId = parseWeztermSocketPid(socket);
	if (processId === null) {
		const record: WeztermInstance = { socket, processId: null, processStartedAt: null };
		job.weztermInstance = record;
		return record;
	}
	const start = await readProcessStart(rt, processId);
	const processStartedAt = start.ok ? start.startedAt : null;
	const record: WeztermInstance = { socket, processId, processStartedAt };
	job.weztermInstance = record;
	if (processStartedAt !== null) {
		rt.verifiedWeztermJobs.add(verificationKey(job.id, record));
	}
	return record;
}

/**
 * Check whether the WezTerm instance recorded on a job is still live.
 *
 * Reads the process start time at most once per job in one OMP process, then
 * uses `rt.isProcessAlive` on later calls.
 */
export async function checkWeztermInstance(rt: WorkerRuntime, job: Job): Promise<InstanceDecision> {
	const instance = job.weztermInstance;
	if (!instance || instance.socket === null || instance.processId === null) {
		return decideWeztermInstance(instance, { kind: "skipped" }, job.id);
	}
	if (!rt.isProcessAlive(instance.processId)) {
		return decideWeztermInstance(instance, { kind: "dead" }, job.id);
	}
	if (instance.processStartedAt === null) {
		return decideWeztermInstance(instance, { kind: "unreadable" }, job.id);
	}
	const key = verificationKey(job.id, instance);
	if (rt.verifiedWeztermJobs.has(key)) {
		return decideWeztermInstance(instance, { kind: "alive_verified" }, job.id);
	}
	const start = await readProcessStart(rt, instance.processId);
	if (!start.ok) {
		return decideWeztermInstance(instance, { kind: "unreadable" }, job.id);
	}
	const decision = decideWeztermInstance(
		instance,
		{ kind: "alive_started", startedAt: start.startedAt },
		job.id,
	);
	if (decision.state === "live") {
		rt.verifiedWeztermJobs.add(key);
	}
	return decision;
}

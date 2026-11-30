/**
 * The backend of a worker.
 *
 * A worker runs in the CLI that the user selected. The OMP backend keeps the
 * current behavior. The Claude backend runs a real Claude Code session in a
 * pane. The Antigravity CLI backend runs a real Antigravity CLI session in a
 * pane. The Codex backend was removed. See ADR 0026 and ADR 0038.
 *
 * A run that the database holds without a backend field is an OMP run. The
 * migration never guesses a different backend.
 */

import type { JobStatus } from "./job.ts";

/** The CLI that executes a worker. */
export type WorkerBackend = "omp" | "claude" | "agy";

/** The value that a run of the removed backend still holds. */
export const REMOVED_BACKEND = "codex";

/**
 * The value that the column `payload` of a run row holds.
 *
 * The value `codex` names a backend that no longer exists. A run row that
 * holds it must still load, and it must never look like a run of OMP.
 */
export type RunBackend = WorkerBackend | typeof REMOVED_BACKEND;

/** The backends that the extension can start today. */
export const IMPLEMENTED_BACKENDS: WorkerBackend[] = ["omp", "claude", "agy"];

/** The backends that a spawn may name. */
export const KNOWN_BACKENDS: WorkerBackend[] = ["omp", "claude", "agy"];

/**
 * The backend of a run.
 *
 * A missing value means OMP. A value that the extension does not know is
 * read as OMP too, because the old run was an OMP run. The value `codex`
 * stays, because a run of the removed backend must never look like a run of
 * OMP.
 */
export function readBackend(job: { backend?: unknown }): RunBackend {
	const value = job.backend;
	if (value === "claude") return "claude";
	if (value === "agy") return "agy";
	if (value === REMOVED_BACKEND) return REMOVED_BACKEND;
	return "omp";
}

/** True when the run used the backend that was removed. */
export function isRemovedBackend(job: { backend?: unknown }): boolean {
	return job.backend === REMOVED_BACKEND;
}

/** The name of a backend, for the messages of the tools. */
export function backendLabel(backend: RunBackend): string {
	if (backend === "claude") return "Claude Code";
	if (backend === "agy") return "Antigravity CLI";
	if (backend === REMOVED_BACKEND) return "Codex";
	return "OMP";
}

/**
 * The reason that a backend cannot start, or null when it can.
 *
 * A run that names a backend that is not implemented is refused. The
 * extension never falls back to OMP, because a silent fallback would run a
 * different program than the user asked for.
 */
export function backendRefusal(backend: WorkerBackend): string | null {
	if (IMPLEMENTED_BACKENDS.includes(backend)) return null;
	return unimplementedRefusal(backend);
}

/**
 * The message that refuses a backend that the extension cannot start.
 *
 * The message names the backend. The extension never falls back to OMP or to
 * Claude Code, because a silent fallback would run a different program than
 * the user asked for.
 */
export function unimplementedRefusal(backend: WorkerBackend): string {
	return (
		`The backend '${backend}' is not implemented. ` +
		`Use one of: ${IMPLEMENTED_BACKENDS.join(", ")}. The extension never falls back to another backend.`
	);
}

/** True when the value names a backend that a spawn may name. */
function isWorkerBackend(value: unknown): value is WorkerBackend {
	return typeof value === "string" && KNOWN_BACKENDS.some((backend) => backend === value);
}

/**
 * True when the run used a backend that the extension cannot start.
 *
 * A run of the Antigravity CLI has no launch yet. The extension never runs
 * it as OMP and never runs it as Claude Code.
 */
export function isUnimplementedBackend(job: { backend?: unknown }): boolean {
	return unimplementedBackendOf(job) !== null;
}

/** The backend of a run that the extension cannot start, or null when it can start it. */
function unimplementedBackendOf(job: { backend?: unknown }): WorkerBackend | null {
	const value = job.backend;
	if (!isWorkerBackend(value)) return null;
	if (IMPLEMENTED_BACKENDS.includes(value)) return null;
	return value;
}

/**
 * The reason that a run of a backend that is not implemented cannot act, or
 * null when the run can act.
 *
 * A run of the Antigravity CLI has no launch yet. The extension never runs
 * it as OMP and never runs it as Claude Code. The refusal names the backend.
 */
export function unimplementedRunRefusal(job: { backend?: unknown }): string | null {
	const backend = unimplementedBackendOf(job);
	if (backend === null) return null;
	return unimplementedRefusal(backend);
}

/**
 * The status of a run of a backend that is not implemented.
 *
 * The extension can no longer attach to such a run, because no launch
 * exists. A run that was active is history, and the status is the status of
 * an ended run. A run that already ended keeps its status.
 */
export function unimplementedRunStatus(job: { backend?: unknown; status: JobStatus }): JobStatus {
	if (!isUnimplementedBackend(job)) return job.status;
	if (job.status === "running" || job.status === "queued") return "cancelled";
	return job.status;
}

/**
 * Read-only data collection for a handoff note.
 *
 * Opens the lifecycle database with `readOnly: true` and never calls
 * `openDatabase`, because `openDatabase` writes the schema.
 */

import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { readBackend } from "./backend.ts";
import { readChannelNotes } from "./channel-store.ts";
import { databaseFile } from "./db.ts";
import { toEvent, type WorkerEvent } from "./events.ts";
import { readPromotedFacts } from "./facts-store.ts";
import {
	type HandoffChannelEntry,
	type HandoffChannelNote,
	type HandoffData,
	type HandoffWorker,
	MAX_CHANNEL_NOTES,
} from "./handoff-note.ts";
import { isActive, type Job, type JobStatus } from "./job.ts";
import { summarizeSession } from "./transcript.ts";

const ACTIVITY_WINDOW_MS = 24 * 60 * 60 * 1000;
const LOCK_RETRIES = 2;
const LOCK_RETRY_DELAY_MS = 100;
const TASK_KEY_PREFIX = "task-";

export interface HandoffSourceOptions {
	stateDir: string;
	sessionsDir?: string;
	sessionId?: string;
	rulesFile?: string;
	now?: number;
}

export class CandidateSessionsError extends Error {
	readonly candidates: string[];

	constructor(candidates: string[]) {
		super(
			`Multiple owner sessions had activity in the last 24 hours. Pass --session <id>:\n${candidates.map((id) => `- ${id}`).join("\n")}`,
		);
		this.name = "CandidateSessionsError";
		this.candidates = candidates;
	}
}

export function defaultSessionsDir(): string {
	return join(homedir(), ".omp", "agent", "sessions");
}

export function defaultSuccessorRulesFile(): string {
	return join(import.meta.dirname, "..", "..", "docs", "successor-rules.md");
}

function isDatabaseLockedError(error: unknown): boolean {
	if (!error || typeof error !== "object") return false;
	const err = error as { message?: string; errcode?: number; code?: string };
	const message = typeof err.message === "string" ? err.message.toLowerCase() : "";
	return (
		message.includes("database is locked") || message.includes("sqlite_busy") || err.code === "SQLITE_BUSY"
	);
}

function pauseSync(ms: number): void {
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function openReadOnlyDatabase(file: string): DatabaseSync {
	return new DatabaseSync(file, { readOnly: true });
}

function withReadOnlyDb<T>(file: string, fn: (handle: DatabaseSync) => T): T {
	if (!existsSync(file)) {
		throw new Error(`Lifecycle database not found: ${file}`);
	}
	let lastError: unknown;
	for (let attempt = 0; attempt <= LOCK_RETRIES; attempt += 1) {
		let handle: DatabaseSync | null = null;
		try {
			handle = openReadOnlyDatabase(file);
			return fn(handle);
		} catch (error) {
			if (!isDatabaseLockedError(error)) throw error;
			lastError = error;
			if (attempt < LOCK_RETRIES) pauseSync(LOCK_RETRY_DELAY_MS);
		} finally {
			handle?.close();
		}
	}
	const detail = lastError instanceof Error ? lastError.message : String(lastError);
	throw new Error(`Lifecycle database is locked after ${LOCK_RETRIES} retries (${file}): ${detail}`);
}

function jobIdFromTaskKey(key: string): string | null {
	return key.startsWith(TASK_KEY_PREFIX) ? key.slice(TASK_KEY_PREFIX.length) : null;
}

function chooseSession(handle: DatabaseSync, explicit: string | undefined, now: number): string {
	if (explicit) return explicit;
	const ownerRows = handle.prepare("SELECT task_key, session_id, updated_at FROM ownership").all() as Array<{
		task_key: string;
		session_id: string;
		updated_at: number;
	}>;

	if (ownerRows.length === 0) {
		throw new Error("No owner session exists in the lifecycle database. Pass --session <id> to choose one.");
	}

	const sessionByJob = new Map<string, string>();
	const lastActivityBySession = new Map<string, number>();
	const recordActivity = (sessionId: string, at: number | null) => {
		if (at === null || !Number.isFinite(at)) return;
		const prev = lastActivityBySession.get(sessionId) ?? -Infinity;
		if (at > prev) lastActivityBySession.set(sessionId, at);
	};

	for (const row of ownerRows) {
		const sid = String(row.session_id);
		recordActivity(sid, Number(row.updated_at));
		const jobId = jobIdFromTaskKey(String(row.task_key));
		if (jobId) sessionByJob.set(jobId, sid);
	}

	const runRows = handle.prepare("SELECT id, created_at, started_at, finished_at FROM runs").all() as Array<{
		id: string;
		created_at: number;
		started_at: number | null;
		finished_at: number | null;
	}>;
	for (const row of runRows) {
		const sid = sessionByJob.get(String(row.id));
		if (!sid) continue;
		recordActivity(sid, Number(row.created_at));
		if (row.started_at !== null) recordActivity(sid, Number(row.started_at));
		if (row.finished_at !== null) recordActivity(sid, Number(row.finished_at));
	}

	const eventRows = handle.prepare("SELECT run_id, created_at FROM events").all() as Array<{
		run_id: string | null;
		created_at: number;
	}>;
	for (const row of eventRows) {
		if (row.run_id === null) continue;
		const sid = sessionByJob.get(String(row.run_id));
		if (sid) recordActivity(sid, Number(row.created_at));
	}

	const cutoff = now - ACTIVITY_WINDOW_MS;
	const candidates = [...lastActivityBySession.entries()]
		.filter(([, at]) => at >= cutoff)
		.sort((a, b) => b[1] - a[1])
		.map(([sid]) => sid);

	if (candidates.length === 0) {
		throw new Error("No owner session had activity in the last 24 hours. Pass --session <id> to choose one.");
	}
	if (candidates.length > 1) {
		throw new CandidateSessionsError(candidates);
	}
	return candidates[0];
}

function parseJobRow(row: { id: string; status: string; payload: string | null }): Job | null {
	if (!row.payload) return null;
	try {
		const parsed = JSON.parse(row.payload) as Job;
		if (!parsed || typeof parsed !== "object" || parsed.id !== row.id) return null;
		parsed.status = row.status as JobStatus;
		return parsed;
	} catch {
		return null;
	}
}

function toHandoffWorker(job: Job): HandoffWorker {
	let lastTranscriptWriteAt: number | null = null;
	if (job.sessionFile && existsSync(job.sessionFile)) {
		try {
			lastTranscriptWriteAt = statSync(job.sessionFile).mtimeMs;
		} catch {
			lastTranscriptWriteAt = null;
		}
	}
	return {
		id: job.id,
		label: job.label,
		backend: readBackend(job),
		task: job.task,
		status: job.status,
		cwd: job.cwd,
		worktreePath: job.worktreePath,
		worktreeBranch: job.worktreeBranch,
		sessionDir: job.sessionDir,
		sessionFile: job.sessionFile,
		lastTranscriptWriteAt,
		result: job.result,
		createdAt: job.createdAt,
		finishedAt: job.finishedAt,
	};
}

export function findSessionTranscript(sessionsDir: string, sessionId: string): string | null {
	if (!existsSync(sessionsDir)) return null;
	const suffix = `_${sessionId}.jsonl`;
	const matches: string[] = [];
	const walk = (dir: string) => {
		let entries: Dirent[];
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(dir, String(entry.name));
			if (entry.isDirectory()) walk(full);
			else if (String(entry.name).endsWith(suffix)) matches.push(full);
		}
	};
	walk(sessionsDir);
	if (matches.length === 0) return null;
	matches.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
	return matches[0];
}

function readWorkerChannelNotes(worker: HandoffWorker): HandoffChannelEntry {
	const mainNotes: HandoffChannelNote[] = readChannelNotes(worker.sessionDir, "main").map((n) => ({
		side: "main",
		seq: n.seq,
		text: n.text,
		at: n.at,
	}));
	const workerNotes: HandoffChannelNote[] = readChannelNotes(worker.sessionDir, "worker").map((n) => ({
		side: "worker",
		seq: n.seq,
		text: n.text,
		at: n.at,
	}));
	const merged = [...mainNotes, ...workerNotes]
		.sort((a, b) => a.at - b.at || a.seq - b.seq)
		.slice(-MAX_CHANNEL_NOTES);
	return { workerId: worker.id, label: worker.label, notes: merged };
}

export function collectHandoffData(options: HandoffSourceOptions): HandoffData {
	const now = options.now ?? Date.now();
	const rulesPath = options.rulesFile ?? defaultSuccessorRulesFile();
	if (!existsSync(rulesPath)) {
		throw new Error(`Required successor rules file is missing: ${rulesPath}`);
	}
	const successorRules = readFileSync(rulesPath, "utf8");

	const dbData = withReadOnlyDb(databaseFile(options.stateDir), (handle) => {
		const sessionId = chooseSession(handle, options.sessionId, now);
		const ownerRows = handle
			.prepare("SELECT task_key FROM ownership WHERE session_id = ?")
			.all(sessionId) as Array<{ task_key: string }>;
		const ownedJobIds = new Set<string>();
		for (const row of ownerRows) {
			const jobId = jobIdFromTaskKey(String(row.task_key));
			if (jobId) ownedJobIds.add(jobId);
		}

		const runRows = handle
			.prepare("SELECT id, status, payload FROM runs ORDER BY created_at")
			.all() as Array<{ id: string; status: string; payload: string | null }>;
		const ownedJobs: Job[] = [];
		for (const row of runRows) {
			if (!ownedJobIds.has(String(row.id))) continue;
			const job = parseJobRow(row);
			if (job) ownedJobs.push(job);
		}

		const pendingRows = handle
			.prepare(
				`SELECT e.id, e.run_id, e.kind, e.condition, e.payload, e.actionable, e.created_at
				 FROM events e
				 LEFT JOIN event_handling h ON h.event_id = e.id
				 WHERE h.event_id IS NULL
				 ORDER BY e.created_at`,
			)
			.all() as Record<string, unknown>[];
		const pendingEvents: WorkerEvent[] = pendingRows
			.map(toEvent)
			.filter((ev) => ev.runId !== null && ownedJobIds.has(ev.runId));

		return { sessionId, ownedJobs, pendingEvents };
	});

	const pendingRunIds = new Set(
		dbData.pendingEvents.map((ev) => ev.runId).filter((id): id is string => id !== null),
	);

	const runningWorkers: HandoffWorker[] = [];
	const unacknowledgedFinishedWorkers: HandoffWorker[] = [];
	const acknowledgedWorkers: HandoffWorker[] = [];

	for (const job of dbData.ownedJobs) {
		const worker = toHandoffWorker(job);
		if (isActive(job)) {
			runningWorkers.push(worker);
		} else if (pendingRunIds.has(job.id)) {
			unacknowledgedFinishedWorkers.push(worker);
		} else {
			acknowledgedWorkers.push(worker);
		}
	}

	const promotedFacts = readPromotedFacts(options.stateDir, dbData.sessionId).filter(
		(fact) => fact.state === "promoted",
	);
	const channelNotes = runningWorkers.map(readWorkerChannelNotes);

	const sessionsDir = options.sessionsDir ?? defaultSessionsDir();
	const transcriptPath = findSessionTranscript(sessionsDir, dbData.sessionId);
	const userMessages = transcriptPath ? summarizeSession(transcriptPath).userMessages : null;

	return {
		sessionId: dbData.sessionId,
		transcriptPath,
		successorRules,
		pendingEvents: dbData.pendingEvents,
		runningWorkers,
		unacknowledgedFinishedWorkers,
		acknowledgedWorkers,
		promotedFacts,
		channelNotes,
		userMessages,
	};
}

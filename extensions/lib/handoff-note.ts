/**
 * Pure renderer for a handoff note.
 *
 * The renderer takes plain data and a clock value. It reads no file and no
 * database, so tests can verify every section and limit deterministically.
 */

import type { WorkerEvent } from "./events.ts";
import type { Fact } from "./facts-model.ts";

export const MAX_RESULT_CHARS = 8000;
export const MAX_USER_MESSAGE_CHARS = 2000;
export const MAX_ACKNOWLEDGED_WORKERS = 10;
export const MAX_CHANNEL_NOTES = 10;
export const MAX_USER_MESSAGES = 5;

export interface HandoffWorker {
	id: string;
	label: string;
	backend: string;
	task: string;
	status: string;
	cwd: string;
	worktreePath: string | null;
	worktreeBranch: string | null;
	sessionDir: string;
	sessionFile: string | null;
	lastTranscriptWriteAt: number | null;
	result: string | null;
	createdAt: number;
	finishedAt: number | null;
}

export interface HandoffChannelNote {
	side: "main" | "worker";
	seq: number;
	text: string;
	at: number;
}

export interface HandoffChannelEntry {
	workerId: string;
	label: string;
	notes: HandoffChannelNote[];
}

export interface HandoffData {
	sessionId: string;
	transcriptPath: string | null;
	successorRules: string;
	pendingEvents: WorkerEvent[];
	runningWorkers: HandoffWorker[];
	unacknowledgedFinishedWorkers: HandoffWorker[];
	acknowledgedWorkers: HandoffWorker[];
	promotedFacts: Fact[];
	channelNotes: HandoffChannelEntry[];
	userMessages: string[] | null;
}

function isoTime(ms: number): string {
	return new Date(ms).toISOString();
}

function transcriptWriteLine(worker: HandoffWorker, now: number): string {
	if (worker.lastTranscriptWriteAt === null) {
		return "- no transcript file recorded";
	}
	const seconds = Math.max(0, Math.round((now - worker.lastTranscriptWriteAt) / 1000));
	return `- last transcript write: ${isoTime(worker.lastTranscriptWriteAt)} (${seconds} s before this note)`;
}

function renderWorkerBlock(worker: HandoffWorker, now: number, includeResult: boolean): string {
	const lines = [
		`### ${worker.id} (${worker.label})`,
		`- id: ${worker.id}`,
		`- label: ${worker.label}`,
		`- backend: ${worker.backend}`,
		`- task: ${worker.task}`,
		`- status: ${worker.status}`,
		`- cwd: ${worker.cwd}`,
		`- worktree path: ${worker.worktreePath ?? "none"}`,
		`- branch: ${worker.worktreeBranch ?? "none"}`,
		`- session directory: ${worker.sessionDir}`,
		transcriptWriteLine(worker, now),
	];
	if (includeResult) {
		if (worker.result === null) {
			lines.push("- result: none");
		} else {
			const cut = worker.result.slice(0, MAX_RESULT_CHARS);
			lines.push("- result:");
			lines.push("```text");
			lines.push(cut);
			lines.push("```");
		}
		lines.push(`- transcript: ${worker.sessionFile ?? "no transcript file recorded"}`);
	}
	return lines.join("\n");
}

function renderPending(events: WorkerEvent[]): string {
	if (events.length === 0) return "none";
	return events
		.map((ev) => {
			const base = `- ${ev.id} | condition: ${ev.condition} | kind: ${ev.kind} | run: ${ev.runId ?? "none"} | created: ${isoTime(ev.createdAt)}`;
			return ev.payload ? `${base} | payload: ${ev.payload}` : base;
		})
		.join("\n");
}

function renderAcknowledged(workers: HandoffWorker[]): string {
	if (workers.length === 0) return "none";
	const newest = [...workers]
		.sort((a, b) => (b.finishedAt ?? b.createdAt) - (a.finishedAt ?? a.createdAt))
		.slice(0, MAX_ACKNOWLEDGED_WORKERS);
	return newest.map((w) => `- ${w.id} | ${w.label} | ${w.status} | ${w.worktreeBranch ?? "none"}`).join("\n");
}

function renderFacts(facts: Fact[]): string {
	if (facts.length === 0) return "none";
	return facts.map((fact) => `- ${fact.key} (${fact.writer}): ${fact.text}`).join("\n");
}

function renderChannelNotes(entries: HandoffChannelEntry[]): string {
	const nonEmpty = entries.filter((entry) => entry.notes.length > 0);
	if (nonEmpty.length === 0) return "none";
	return nonEmpty
		.map((entry) => {
			const recent = entry.notes.slice(-MAX_CHANNEL_NOTES);
			const lines = recent.map((note) => `- [${note.side} #${note.seq} ${isoTime(note.at)}] ${note.text}`);
			return `### ${entry.workerId} (${entry.label})\n${lines.join("\n")}`;
		})
		.join("\n\n");
}

export function isAutomaticMessage(text: string): boolean {
	return text.startsWith("Async worker ") || text.startsWith("<system-notice>");
}

function renderUserMessages(messages: string[] | null): string {
	if (messages === null) return "transcript not found";
	if (messages.length === 0) return "none";
	const typed = messages
		.map((text, index) => ({ text, index }))
		.filter((entry) => !isAutomaticMessage(entry.text));
	const shown = typed.slice(-MAX_USER_MESSAGES);
	const omitted =
		shown.length > 0
			? messages.filter((text, index) => index > shown[0].index && isAutomaticMessage(text)).length
			: messages.filter((text) => isAutomaticMessage(text)).length;

	const parts = ["This text is not filtered for secrets."];
	if (omitted > 0) parts.push(`${omitted} automatic worker messages are omitted.`);
	if (shown.length === 0) {
		parts.push("none");
	} else {
		for (let i = 0; i < shown.length; i += 1) {
			parts.push(`### Message ${i + 1}\n${shown[i].text.slice(0, MAX_USER_MESSAGE_CHARS)}`);
		}
	}
	return parts.join("\n\n");
}

export function renderHandoffNote(data: HandoffData, now: number): string {
	const header = [
		`- Time: ${isoTime(now)}`,
		`- Session: ${data.sessionId}`,
		`- Transcript: ${data.transcriptPath ?? "transcript not found"}`,
		"",
		"State comes from the database at this time. It is not checked against live panes.",
	].join("\n");

	const rules = data.successorRules.trim() || "none";
	const running =
		data.runningWorkers.length === 0
			? "none"
			: data.runningWorkers.map((w) => renderWorkerBlock(w, now, false)).join("\n\n");
	const finishedUnack =
		data.unacknowledgedFinishedWorkers.length === 0
			? "none"
			: data.unacknowledgedFinishedWorkers.map((w) => renderWorkerBlock(w, now, true)).join("\n\n");

	return [
		"# Handoff note",
		"",
		"## Header",
		header,
		"",
		"## Rules for the successor",
		rules,
		"",
		"## Pending",
		renderPending(data.pendingEvents),
		"",
		"## Running workers",
		running,
		"",
		"## Finished workers whose events are not acknowledged",
		finishedUnack,
		"",
		"## Acknowledged workers",
		renderAcknowledged(data.acknowledgedWorkers),
		"",
		"## Promoted facts",
		renderFacts(data.promotedFacts),
		"",
		"## Channel notes",
		renderChannelNotes(data.channelNotes),
		"",
		"## Recent user messages",
		renderUserMessages(data.userMessages),
		"",
	].join("\n");
}

/**
 * The calls of a worker transcript.
 *
 * The transcript holds one JSONL file per session. A `toolCall` block holds
 * the id of the call. A `toolResult` message holds the id of the call that it
 * settles. The parser pairs them by value.
 *
 * A call that starts a background job names the job in the details of its
 * result. The transcript names the end of the job in an `async-result` entry,
 * in the result of the tool `wait`, in the result of a read of `proc://bg_N`
 * or in the result of a kill of that job. Every name settles the job.
 */

import { readFileSync } from "node:fs";

import {
	type BackgroundResult,
	backgroundResultsOf,
	callResultsOf,
	procResultsOf,
	waitResultsOf,
} from "./background-jobs.ts";

export { type BackgroundResult, SETTLED_JOB_STATUSES } from "./background-jobs.ts";

/** One tool call in a transcript. */
export interface ObservedCall {
	/** The id of the call. The result of this call carries the same id. */
	callId: string;
	/** The name of the tool. */
	name: string;
	/** The number of the assistant message that issued the call. */
	turn: number;
	/** True when the transcript holds a result for this call. */
	settled: boolean;
	/** The job id of a background call, when the result names one. */
	jobId: string | null;
	/** The command that the call ran, when the call names one. */
	command: string | null;
}

/** The calls of one transcript, in the order they appear. */
export interface CallLedger {
	calls: ObservedCall[];
	/** The background jobs that the transcript reports as finished. */
	backgroundResults: BackgroundResult[];
	/** The number of assistant messages in the transcript. */
	turns: number;
	/** The number of user messages in the transcript. */
	userMessages: number;
	/** The id of the last user message entry, when the transcript holds one. */
	lastUserEntryId: string | null;
	/** The text of the last user message entry, when the transcript holds one. */
	lastUserText: string | null;
	/**
	 * The time of the last user message entry, in epoch milliseconds.
	 *
	 * The value is the start of the current instruction cycle. It is null
	 * when the entry holds no valid timestamp.
	 */
	lastUserEntryAt: number | null;
	/** The id of the session header, when the transcript holds one. */
	sessionId: string | null;
	/** True when the last assistant message ended its turn with text and held no tool call. */
	lastAssistantEndedTurn: boolean;
	/** True when a tool result follows the last assistant message. */
	toolResultAfterLastAssistant: boolean;
	/** The id of the last transcript entry. */
	lastEntryId: string | null;
	/** The timestamp of the last transcript entry, when available. */
	lastEntryAt: number | null;
}

/** The fields of a transcript entry that the parser reads. */
interface Entry {
	type?: string;
	id?: string;
	parentId?: string | null;
	timestamp?: string | number;
	customType?: string;
	details?: unknown;
	message?: {
		role?: string;
		content?: unknown;
		toolCallId?: string;
		toolName?: string;
		details?: unknown;
	};
}

/** A content block of a transcript message. */
interface Block {
	type?: string;
	id?: string;
	name?: string;
	arguments?: unknown;
	text?: string;
}

/** An empty call ledger for a missing or unreadable transcript. */
export function emptyCallLedger(): CallLedger {
	return {
		calls: [],
		backgroundResults: [],
		turns: 0,
		userMessages: 0,
		lastUserEntryId: null,
		lastUserText: null,
		lastUserEntryAt: null,
		sessionId: null,
		lastAssistantEndedTurn: false,
		toolResultAfterLastAssistant: false,
		lastEntryId: null,
		lastEntryAt: null,
	};
}

/** Incremental collector that builds a `CallLedger` one parsed entry at a time. */
export interface CallLedgerCollector {
	push: (entry: unknown) => void;
	result: () => CallLedger;
}

/** Create a collector that folds parsed transcript entries into one `CallLedger`. */
export function createCallLedgerCollector(): CallLedgerCollector {
	const ledger = emptyCallLedger();
	const byCallId = new Map<string, ObservedCall>();
	return {
		push(rawEntry: unknown) {
			if (!rawEntry || typeof rawEntry !== "object") return;
			const entry = rawEntry as Entry;
			ledger.lastEntryId = typeof entry.id === "string" ? entry.id : ledger.lastEntryId;
			const entryAt = entryAtOf(entry);
			if (typeof entry.timestamp === "number" || typeof entry.timestamp === "string") {
				ledger.lastEntryAt = entryAt;
			}
			if (entry.type === "session" && typeof entry.id === "string") {
				ledger.sessionId = entry.id;
				return;
			}
			if (entry.type === "custom_message" && entry.customType === "async-result") {
				ledger.backgroundResults.push(...backgroundResultsOf(entry.details));
				return;
			}
			if (entry.type !== "message" || !entry.message) return;
			const message = entry.message;
			if (message.role === "user") {
				ledger.userMessages += 1;
				ledger.lastUserEntryId = entry.id ?? null;
				ledger.lastUserText = userTextOf(message.content);
				ledger.lastUserEntryAt = entryAt;
				return;
			}
			if (message.role === "assistant") {
				ledger.turns += 1;
				const blocks = Array.isArray(message.content) ? (message.content as Block[]) : [];
				let hasText = false;
				let hasToolCall = false;
				for (const block of blocks) {
					if (block.type === "text") hasText = true;
					if (block.type === "toolCall") hasToolCall = true;
					if (block.type !== "toolCall" || !block.id) continue;
					const call: ObservedCall = {
						callId: block.id,
						name: block.name ?? "?",
						turn: ledger.turns,
						settled: false,
						jobId: null,
						command: commandOf(block.arguments),
					};
					ledger.calls.push(call);
					byCallId.set(block.id, call);
				}
				// A turn ends at a text block that holds no tool call. A turn that
				// holds a tool call continues after the result of that call.
				ledger.lastAssistantEndedTurn = hasText && !hasToolCall;
				ledger.toolResultAfterLastAssistant = false;
				return;
			}
			if (message.role === "toolResult") {
				// The model thinks after the result of a call. The result is the
				// last entry of the transcript while the model thinks.
				if (ledger.turns > 0) ledger.toolResultAfterLastAssistant = true;
				if (message.toolName === "wait") {
					ledger.backgroundResults.push(...waitResultsOf(message.details));
				}
				// A read or a kill of a background job names the status of that
				// job. A result of any other tool names no job.
				ledger.backgroundResults.push(...procResultsOf(message.details));
				if (!message.toolCallId) return;
				const call = byCallId.get(message.toolCallId);
				if (!call) return;
				call.settled = true;
				call.jobId = backgroundJobId(message.details);
				// The result of the call that started a job names the end of that
				// job when the call already returned.
				ledger.backgroundResults.push(...callResultsOf(message.details));
			}
		},
		result() {
			return ledger;
		},
	};
}

/**
 * Read the calls of one transcript file.
 *
 * A file that cannot be read gives an empty ledger. A line that is not valid
 * JSON is skipped, because the file is written while it is read.
 */
export function readCallLedger(file: string): CallLedger {
	const collector = createCallLedgerCollector();
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return collector.result();
	}
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		collector.push(entry);
	}
	return collector.result();
}

/**
 * The text of a user message, or null when the content holds no text.
 *
 * A transcript stores user content as a string or as a list of content blocks.
 */
function userTextOf(content: unknown): string | null {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return null;
	const parts: string[] = [];
	for (const block of content as Block[]) {
		if (block && block.type === "text" && typeof block.text === "string") {
			parts.push(block.text);
		}
	}
	return parts.length > 0 ? parts.join("\n") : null;
}

/**
 * The time of one transcript entry, in epoch milliseconds.
 *
 * The entry holds a number of milliseconds or a date string. An entry with
 * no valid time gives null.
 */
function entryAtOf(entry: Entry): number | null {
	if (typeof entry.timestamp === "number") return entry.timestamp;
	if (typeof entry.timestamp !== "string") return null;
	const parsed = Date.parse(entry.timestamp);
	return Number.isNaN(parsed) ? null : parsed;
}

/**
 * The job id of a result that starts a background job.
 *
 * The details of the result hold the job id. A result of any other tool
 * holds no job, so it returns null.
 */
function backgroundJobId(details: unknown): string | null {
	if (!details || typeof details !== "object") return null;
	const async = (details as Record<string, unknown>).async;
	if (!async || typeof async !== "object") return null;
	const jobId = (async as Record<string, unknown>).jobId;
	return typeof jobId === "string" ? jobId : null;
}

/**
 * The command that a call names in its arguments.
 *
 * The arguments of a call hold the command under the key `command`. A call
 * of another tool names no command, so it returns null.
 */
function commandOf(args: unknown): string | null {
	if (!args || typeof args !== "object") return null;
	const command = (args as Record<string, unknown>).command;
	return typeof command === "string" ? command : null;
}

/**
 * The calls of one run that no result settles.
 *
 * A call without a result is outstanding. It blocks a completion report.
 */
export function unsettledCalls(ledger: CallLedger): ObservedCall[] {
	return ledger.calls.filter((call) => !call.settled);
}

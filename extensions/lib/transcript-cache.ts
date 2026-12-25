/**
 * Single-pass transcript parsing and stat-keyed cache.
 *
 * The transcript and report timers poll the same JSONL file. Parsing the file
 * once into both `SessionSummary` and `CallLedger`, and caching the result by
 * `(size, mtimeMs)` on `WorkerRuntime`, avoids repeated full-file reads while
 * the file is unchanged and cuts changed-file polls to a single pass.
 */

import { readFileSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";

import { type CallLedger, createCallLedgerCollector, emptyCallLedger } from "./calls.ts";
import { createSummaryCollector, emptySummary, type SessionSummary } from "./transcript.ts";

/** Parsed views of one transcript file. */
export interface TranscriptSnapshot {
	summary: SessionSummary;
	ledger: CallLedger;
	/** File size in bytes when read succeeded, or null when stat/read failed. */
	size: number | null;
}

/** One cached transcript entry keyed by file path. */
export interface TranscriptCacheEntry extends TranscriptSnapshot {
	size: number;
	mtimeMs: number;
}

/** Cache of parsed transcripts, owned by `WorkerRuntime`. */
export type TranscriptCache = Map<string, TranscriptCacheEntry>;

/** Filesystem seam for testing cache hits, misses and stat-before-read ordering. */
export interface TranscriptFs {
	stat: (file: string) => { size: number; mtimeMs: number };
	read: (file: string) => string;
}

/** Parse raw JSONL text once and feed both summary and call-ledger collectors. */
export function parseTranscript(raw: string): { summary: SessionSummary; ledger: CallLedger } {
	const summary = createSummaryCollector();
	const ledger = createCallLedgerCollector();
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let entry: unknown;
		try {
			entry = JSON.parse(line);
		} catch {
			continue;
		}
		summary.push(entry);
		ledger.push(entry);
	}
	return { summary: summary.result(), ledger: ledger.result() };
}

/** Read a transcript file once, parse each line once, and return both views. */
export function readTranscriptFile(
	file: string,
	read: (path: string) => string = (path) => readFileSync(path, "utf8"),
): { summary: SessionSummary; ledger: CallLedger } {
	let raw: string;
	try {
		raw = read(file);
	} catch {
		return { summary: emptySummary(), ledger: emptyCallLedger() };
	}
	return parseTranscript(raw);
}

/**
 * Read a transcript through the runtime cache.
 *
 * `stat` runs before `read` so a file that grows mid-read stores the pre-read
 * metadata and triggers a fresh parse on the next poll. Failures are never
 * cached and return the same empty values as direct readers.
 */
export function readTranscriptCached(
	cache: TranscriptCache,
	file: string,
	fs?: TranscriptFs,
): TranscriptSnapshot {
	const stat = fs?.stat ?? statSync;
	const read = fs?.read ?? ((path: string) => readFileSync(path, "utf8"));
	let size: number;
	let mtimeMs: number;
	try {
		const info = stat(file);
		size = info.size;
		mtimeMs = info.mtimeMs;
	} catch {
		cache.delete(file);
		return { summary: emptySummary(), ledger: emptyCallLedger(), size: null };
	}
	const cached = cache.get(file);
	if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
		return cached;
	}
	let raw: string;
	try {
		raw = read(file);
	} catch {
		return { summary: emptySummary(), ledger: emptyCallLedger(), size: null };
	}
	const { summary, ledger } = parseTranscript(raw);
	const entry: TranscriptCacheEntry = { size, mtimeMs, summary, ledger };
	cache.set(file, entry);
	return entry;
}

/** Remove all cached transcript entries belonging to one worker run. */
export function evictJobTranscripts(
	cache: TranscriptCache,
	job: { sessionFile: string | null; sessionDir: string } | undefined,
): void {
	if (!job) return;
	if (job.sessionFile) cache.delete(job.sessionFile);
	if (cache.size === 0) return;
	const dir = resolve(job.sessionDir);
	for (const key of cache.keys()) {
		if (resolve(dirname(key)) === dir) cache.delete(key);
	}
}

/**
 * The instruction cycle of a worker of the Antigravity CLI.
 *
 * The program of this backend has no OMP transcript. The cycle lives in the
 * file `.wezterm-worker-cycle.json` of the session directory of the worker.
 * The hook of the session writes that file, and the MCP server of the
 * session reads it, so a report binds to the cycle that was open when the
 * worker sent it. The owner reads the same file, so a run that a restart
 * restored knows its cycle.
 *
 * The cycle starts at the first `SessionStart` or `PreInvocation` hook that
 * holds the accepted text in the field `lastUserInput`. The cycle ends at a
 * `Stop` hook with the field `fullyIdle` and the value true. A `Stop` hook
 * with another value leaves the cycle open.
 *
 * A turn that carries a note of the main session is not an instruction
 * cycle, so it opens no cycle. The label of a note names that turn.
 */

import { readFileSync } from "node:fs";

/** The name of the file that holds the instruction cycle of a run. */
export const AGY_CYCLE_FILE = ".wezterm-worker-cycle.json";

/** The instruction cycle of a run, as the file of the session holds it. */
export interface AgyCycle {
	/** The id of the cycle. The report of the worker names it. */
	cycleId: string;
	/** The time when the cycle started, in epoch milliseconds. */
	startedAt: number;
	/** The time when the cycle ended, or null while the cycle is open. */
	closedAt: number | null;
	/** The text of the accepted input that opened the cycle. */
	input: string;
	/** True when the cycle opened with a note of the main session. */
	note: boolean;
}

/**
 * Read the instruction cycle of a session directory.
 *
 * A missing file or a malformed file gives null. The caller then treats the
 * run as a run without a cycle.
 */
export function readAgyCycle(sessionDir: string): AgyCycle | null {
	let raw: string;
	try {
		raw = readFileSync(`${sessionDir}/${AGY_CYCLE_FILE}`, "utf8");
	} catch {
		return null;
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return null;
	}
	if (!parsed || typeof parsed !== "object") return null;
	const value = parsed as Partial<AgyCycle>;
	if (typeof value.cycleId !== "string" || !value.cycleId) return null;
	return {
		cycleId: value.cycleId,
		startedAt: typeof value.startedAt === "number" ? value.startedAt : 0,
		closedAt: typeof value.closedAt === "number" ? value.closedAt : null,
		input: typeof value.input === "string" ? value.input : "",
		note: value.note === true,
	};
}

/**
 * The cycle that an accepted input opens.
 *
 * The same text opens no second cycle, so the hook of the start of a session
 * and the hook of the first invocation keep one cycle. A different text opens
 * a new cycle. A text that repeats after the cycle closed opens a new cycle
 * too.
 *
 * The function is a pure function of the cycle and the text, so a test can
 * check it without a pane.
 */
export function cycleForInput(current: AgyCycle | null, text: string, now: number): AgyCycle {
	if (current && current.input === text && current.closedAt === null) return current;
	return {
		cycleId: `${now.toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		startedAt: now,
		closedAt: null,
		input: text,
		note: false,
	};
}

/**
 * The cycle that a stop hook ends.
 *
 * The cycle ends only when the field `fullyIdle` holds the value true. A
 * `Stop` hook with another value leaves the cycle open.
 */
export function closedCycle(current: AgyCycle | null, fullyIdle: unknown, now: number): AgyCycle | null {
	if (!current || current.closedAt !== null) return current;
	if (fullyIdle !== true) return current;
	return { ...current, closedAt: now };
}

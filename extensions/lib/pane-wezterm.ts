/**
 * The WezTerm panes.
 *
 * Every function here touches only the pane ids it is given, scoped to the
 * recorded WezTerm GUI instance (ADR 0063). No function lists panes to act on
 * them, so a pane that belongs to the user is never touched.
 *
 * The pane id of a job is a string. The CLI of WezTerm names its panes with
 * a number, so the functions here convert the number at the boundary.
 */

import type { Job } from "./job.ts";
import type { PaneState } from "./pane-herdr.ts";
import { weztermPaneNumber } from "./pane-id.ts";
import { delay, describeFailure } from "./process.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { checkWeztermInstance } from "./wezterm-instance.ts";

/**
 * The pane ids of a pane list, or null when the list cannot be read.
 *
 * The reply of `wezterm cli list --format json` is a list of panes. Every
 * pane has the id `pane_id`.
 */
function parsePaneIds(stdout: string): Set<string> | null {
	const panes = parseJson(stdout);
	if (!Array.isArray(panes)) return null;
	const ids = new Set<string>();
	for (const entry of panes) {
		if (typeof entry !== "object" || entry === null) continue;
		const paneId = memberOf(entry, "pane_id");
		if (typeof paneId !== "number") continue;
		ids.add(String(paneId));
	}
	return ids;
}

/** The parsed JSON of a reply, or null when the reply is not JSON. */
function parseJson(stdout: string): unknown {
	try {
		return JSON.parse(stdout);
	} catch {
		return null;
	}
}

/** A member of a parsed reply, or null when it is not there. */
function memberOf(value: unknown, key: string): unknown {
	if (typeof value !== "object" || value === null) return null;
	if (!(key in value)) return null;
	return (value as Record<string, unknown>)[key];
}

/** An unreadable pane list is "unknown", never "gone": a broken CLI must not look like a closed pane. */
export async function weztermPaneState(rt: WorkerRuntime, job: Job): Promise<PaneState> {
	if (job.paneId === null) return "gone";
	const check = await checkWeztermInstance(rt, job);
	if (check.state !== "live") return check.state;
	const listing = await rt.wezterm(["list", "--format", "json"], check.env);
	if (listing.code !== 0) return "unknown";
	const ids = parsePaneIds(listing.stdout);
	if (ids === null) return "unknown";
	return ids.has(job.paneId) ? "present" : "gone";
}

/**
 * The state of every given WezTerm job.
 *
 * Reads the pane list once per distinct live socket. A gone or unknown
 * instance sends no CLI call.
 */
export async function weztermPaneStatesOf(
	rt: WorkerRuntime,
	jobs: readonly Job[],
): Promise<Map<string, PaneState>> {
	const states = new Map<string, PaneState>();
	if (jobs.length === 0) return states;
	const groups = new Map<
		string,
		{ env: NodeJS.ProcessEnv | undefined; entries: Array<{ jobId: string; paneId: string }> }
	>();
	for (const job of jobs) {
		if (job.paneId === null) continue;
		const check = await checkWeztermInstance(rt, job);
		if (check.state !== "live") {
			states.set(job.id, check.state);
			continue;
		}
		const key = check.env?.WEZTERM_UNIX_SOCKET ?? "";
		let group = groups.get(key);
		if (!group) {
			group = { env: check.env, entries: [] };
			groups.set(key, group);
		}
		group.entries.push({ jobId: job.id, paneId: job.paneId });
	}
	for (const group of groups.values()) {
		const listing = await rt.wezterm(["list", "--format", "json"], group.env);
		const ids = listing.code === 0 ? parsePaneIds(listing.stdout) : null;
		for (const { jobId, paneId } of group.entries) {
			if (ids === null) states.set(jobId, "unknown");
			else states.set(jobId, ids.has(paneId) ? "present" : "gone");
		}
	}
	return states;
}

/**
 * Send text into a running worker's composer and submit it.
 *
 * `wezterm cli send-text` pastes by default, and a pasted block never submits
 * in the OMP TUI: the text lands in the composer but the Enter key does not
 * arrive, so the worker sits there waiting.
 *
 * `--no-paste` sends the bytes as individual key events instead of a
 * bracketed paste, so the trailing "\r" is delivered as a real Enter and the
 * composer submits. The "\r" is appended here, never by the caller.
 */
export async function weztermSendToPane(
	rt: WorkerRuntime,
	job: Job,
	text: string,
): Promise<{ ok: boolean; error: string | null }> {
	if (job.paneId === null) return { ok: false, error: `Worker ${job.id} has no pane.` };
	const number = weztermPaneNumber(job.paneId);
	if (number === null) return { ok: false, error: `The pane id ${job.paneId} is not a WezTerm pane id.` };
	const check = await checkWeztermInstance(rt, job);
	if (check.state !== "live") return { ok: false, error: check.reason };
	const res = await rt.wezterm(
		["send-text", "--no-paste", "--pane-id", String(number), `${text}\r`],
		check.env,
	);
	if (res.code !== 0) return { ok: false, error: describeFailure(res) };
	return { ok: true, error: null };
}

/**
 * Send the Enter key into a pane.
 *
 * WezTerm has no verb for a key press. The Enter travels as a carriage
 * return at the end of a text, so the function sends it with the same verb
 * that sends a text. The function returns the reason of the refusal, or null
 * when WezTerm accepted the text.
 */
export async function weztermSendEnter(rt: WorkerRuntime, job: Job): Promise<string | null> {
	if (job.paneId === null) return `Worker ${job.id} has no pane, so the Enter key went nowhere.`;
	const number = weztermPaneNumber(job.paneId);
	if (number === null) return `The pane id ${job.paneId} is not a WezTerm pane id.`;
	const check = await checkWeztermInstance(rt, job);
	if (check.state !== "live") return check.reason;
	const res = await rt.wezterm(["send-text", "--no-paste", "--pane-id", String(number), "\r"], check.env);
	return res.code === 0 ? null : describeFailure(res);
}

/**
 * Read the last few visible lines of a pane.
 *
 * This is a debug aid for a stalled worker, never a result source: the
 * worker's transcript stays the only authority on what the worker produced.
 */
export async function weztermPaneTail(rt: WorkerRuntime, job: Job, lines: number): Promise<string> {
	if (job.paneId === null) return "";
	const number = weztermPaneNumber(job.paneId);
	if (number === null) return "";
	const check = await checkWeztermInstance(rt, job);
	if (check.state !== "live") return "";
	const res = await rt.wezterm(["get-text", "--pane-id", String(number)], check.env);
	if (res.code !== 0) return "";
	const rows = res.stdout.split("\n").filter((l) => l.trim());
	return rows.slice(-lines).join("\n");
}

/** Ask WezTerm to close one pane. Returns null when accepted or when the instance is gone. */
export async function weztermKillPane(rt: WorkerRuntime, job: Job): Promise<string | null> {
	if (job.paneId === null) return null;
	const number = weztermPaneNumber(job.paneId);
	if (number === null) return `The pane id ${job.paneId} is not a WezTerm pane id.`;
	const check = await checkWeztermInstance(rt, job);
	if (check.state === "gone") return null;
	if (check.state === "unknown") return check.reason;
	const res = await rt.wezterm(["kill-pane", "--pane-id", String(number)], check.env);
	return res.code === 0 ? null : describeFailure(res);
}

/**
 * Close one pane and wait until the pane list shows it is gone.
 *
 * Returns null when the close is confirmed (including when the recorded
 * instance is already gone), else the reason.
 */
export async function weztermClosePaneConfirmed(rt: WorkerRuntime, job: Job): Promise<string | null> {
	if (job.paneId === null) return null;
	const check = await checkWeztermInstance(rt, job);
	if (check.state === "gone") return null;
	if (check.state === "unknown") return check.reason;
	const killFailure = await weztermKillPane(rt, job);
	const { attempts, intervalMs } = rt.stopConfirm;
	let last: PaneState = "present";
	for (let attempt = 0; attempt < attempts; attempt++) {
		last = await weztermPaneState(rt, job);
		if (last === "gone") return null;
		if (attempt < attempts - 1) await delay(intervalMs);
	}
	if (killFailure !== null) return `WezTerm refused to close pane ${job.paneId}: ${killFailure}`;
	if (last === "unknown")
		return `The WezTerm pane list cannot be read, so the close of pane ${job.paneId} is not confirmed.`;
	return `Pane ${job.paneId} is still open after the close request.`;
}

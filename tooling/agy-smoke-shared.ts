/**
 * The shared parts of the smoke test of the Antigravity CLI backend.
 *
 * The script runs the real extension through its own tools against the real
 * Antigravity CLI program and the real Herdr. It proves what the extension
 * does.
 *
 * The script never touches the checkout of the user. It uses a temporary
 * state directory and a temporary folder. It closes only the panes and the
 * processes that it created. A pane or a process of the user is never
 * closed, and the script never ends a process by its name alone.
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { createHost, type TestHost } from "../tests/harness.ts";
import {
	agyProcessRows,
	herdrClosePane,
	herdrPaneIds,
	type ProcessRow,
	processRowsOf,
	runProgram,
	weztermClosePane,
} from "./agy-smoke-machine.ts";
import type { GeminiHomeHashes, StepLine, StepOutcome } from "./agy-smoke-rules.ts";
import type { AgyObservation } from "./agy-smoke-rules-run.ts";

/** The result of a tool call of the host. */
export interface ToolResult {
	content: Array<{ type: string; text: string }>;
	details?: unknown;
	isError?: boolean;
}

/** The state that the smoke test shares between its steps. */
export interface SmokeState {
	/** The host that holds the extension. */
	host: TestHost;
	/** The folder that holds the state of the smoke test. */
	stateDir: string;
	/** The folder that holds the temporary fixture of the smoke test. */
	fixture: string;
	/** The folder that holds the temporary Git repository. */
	repo: string;
	/** The pane ids that a tool of the smoke test returned. */
	ownPanes: string[];
	/** The ids of the workers that the smoke test started. */
	ownWorkers: string[];
	/** The session directory of every worker that the smoke test started. */
	sessionDirs: Map<string, string>;
	/** The lines of the report of the smoke test. */
	lines: StepLine[];
	/** The hashes of the home folder of the Antigravity CLI before the run. */
	homeBefore: GeminiHomeHashes;
	/** The pane ids of the user before the run. */
	userPanesBefore: string[];
	/** The id of the worker of the spawn step. */
	firstWorkerId: string | null;
	/** The id of the conversation of the worker of the spawn step. */
	firstConversationId: string | null;
	/** True when a step stopped at the trust dialog of the program. */
	stoppedAtTrustDialog: boolean;
	/** The text of the trust dialog of the program. */
	trustDialogText: string;
}

/**
 * Print one line of the report.
 *
 * The line names the verdict of the step, the check and the evidence.
 */
export function report(state: SmokeState, outcome: StepOutcome, what: string, evidence: string): void {
	state.lines.push({ outcome, what, evidence });
	const prefix =
		outcome === "pass" ? "PASS" : outcome === "fail" ? "FAIL" : outcome === "stopped" ? "STOPPED" : "NOT RUN";
	console.log(`${prefix}: ${what} (${evidence})`);
}

/** Wait for a number of milliseconds. */
export function delay(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

/**
 * Build the temporary Git repository of the smoke test.
 *
 * The repository sits in a new folder under the temporary folder of the
 * machine, so the smoke test never writes into a checkout of the user.
 */
export function makeRepo(parent: string): string {
	const dir = join(parent, "run");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "baseline.txt"), "BASELINE\n", "utf8");
	execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.name", "Smoke"], { cwd: dir });
	execFileSync("git", ["config", "user.email", "smoke@example.invalid"], { cwd: dir });
	execFileSync("git", ["add", "-A"], { cwd: dir });
	execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
	return dir;
}

/**
 * The text of a tool result.
 *
 * The host holds a helper of the same name. The script uses this one so
 * that a result of a step never depends on the host of a test.
 */
export function textOf(result: ToolResult): string {
	return result.content.map((part) => part.text).join("\n");
}

/**
 * Record a pane that a tool of the smoke test returned.
 *
 * The function records only a pane that a tool returned. A pane that the
 * smoke test did not create never reaches this list, so the cleanup can
 * never close it.
 */
export function recordPane(state: SmokeState, paneId: unknown): void {
	if (typeof paneId !== "string" || paneId.length === 0) return;
	if (state.ownPanes.includes(paneId)) return;
	state.ownPanes.push(paneId);
}

/**
 * Remember a worker that the smoke test started.
 *
 * The cleanup cancels the workers of the smoke test through the tool, so it
 * never ends a process by its name alone.
 */
export function rememberWorker(state: SmokeState, workerId: unknown): void {
	if (typeof workerId !== "string" || workerId.length === 0) return;
	if (state.ownWorkers.includes(workerId)) return;
	state.ownWorkers.push(workerId);
}

/**
 * Remember the session directory of a worker.
 *
 * A resumed run shares the session directory of its source run. The map
 * holds the directory of every run, so a step reads the observations of the
 * run that it names.
 */
export function rememberSessionDir(state: SmokeState, workerId: string, sessionDir: string): void {
	state.sessionDirs.set(workerId, sessionDir);
}

/**
 * The session directory of a run, or null when the run has none.
 *
 * The function reads the map of the smoke test and then the state
 * directory. A run that the map holds no entry for uses its own folder.
 */
export function sessionDirOf(state: SmokeState, workerId: string): string {
	const known = state.sessionDirs.get(workerId);
	if (known) return known;
	return join(state.stateDir, "sessions", workerId);
}

/**
 * Write the config file of the smoke test.
 *
 * The file raises the limits of the launches. The smoke test starts more
 * workers than one request allows, because every step starts its own
 * worker. The file lives in the temporary state directory, so the limits of
 * the user stay as they are.
 */
export function writeSmokeConfig(stateDir: string, runtime: string): void {
	const file = join(stateDir, "wezterm-worker.json");
	writeFileSync(
		file,
		JSON.stringify({ maxActiveWorkers: 0, maxLaunchesPerRequest: 0, runtime }, null, "\t"),
		"utf8",
	);
}

/**
 * Build the host of the smoke test.
 *
 * The host loads the real extension. The state directory is temporary, so
 * the smoke test never touches the state of the user.
 */
export function makeHost(stateDir: string, repo: string, sessionId: string): TestHost {
	return createHost({ stateDir, cwd: repo, sessionId });
}

/**
 * The observations of a run, read from the bridge log of the session.
 *
 * The bridge log of the session directory holds the observations of every
 * run of that session. A resumed run shares the session directory of its
 * source run, so the log holds the observations of both. Every observation
 * names its run, so the function keeps the observations of the run that the
 * caller names.
 *
 * The file of the observations of one run holds the same facts, but only the
 * Claude Code mod writes it. The smoke reads the log of the session, so it
 * works for every backend.
 */
export function observationsOf(sessionDir: string, workerId: string): AgyObservation[] {
	const file = join(sessionDir, ".wezterm-worker-bridge.jsonl");
	let raw: string;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return [];
	}
	const found: AgyObservation[] = [];
	for (const line of raw.split("\n")) {
		if (!line.trim()) continue;
		let parsed: AgyObservation & { runId?: unknown };
		try {
			parsed = JSON.parse(line) as AgyObservation & { runId?: unknown };
		} catch {
			continue;
		}
		if (!parsed || typeof parsed.source !== "string") continue;
		if (typeof parsed.runId === "string" && parsed.runId !== workerId) continue;
		found.push(parsed);
	}
	return found;
}

/**
 * The text of the report file of a run.
 *
 * The report file of a run sits in the session directory of the run. The
 * file name carries the run id.
 */
export function reportTextOf(sessionDir: string): string {
	let names: string[];
	try {
		names = readdirSync(sessionDir);
	} catch {
		return "";
	}
	const name = names.find((entry) => entry.startsWith(".wezterm-worker-reports") && entry.endsWith(".jsonl"));
	if (!name) return "";
	try {
		return readFileSync(join(sessionDir, name), "utf8");
	} catch {
		return "";
	}
}

/**
 * Close the panes and the workers that the smoke test created.
 *
 * The function ends only what the smoke test started. It closes a pane only
 * when the pane id is one that a tool returned. It ends a process only when
 * the process id is one that the smoke test recorded.
 */
export async function cleanUp(state: SmokeState): Promise<void> {
	for (const workerId of state.ownWorkers) {
		await state.host.call("wezterm_worker_cancel", { workerId }).catch(() => undefined);
	}
	state.ownWorkers = [];
	for (const pane of state.ownPanes) {
		await herdrClosePane(pane).catch(() => undefined);
		await weztermClosePane(pane).catch(() => undefined);
	}
	/* A process of the Antigravity CLI that names the state directory of the
	   smoke test belongs to the smoke test. The cleanup ends those only. */
	const rows = await agyProcessRows();
	for (const row of rows) {
		if (!row.commandLine.toLowerCase().includes(state.stateDir.toLowerCase())) continue;
		await runProgram("taskkill", ["/PID", String(row.processId), "/T", "/F"]).catch(() => undefined);
	}
}

/**
 * The pane ids of the user before the run.
 *
 * The function reads the pane list of Herdr once. A list that cannot be
 * read gives an empty list, and the smoke test then checks no pane.
 */
export async function userPanesBefore(): Promise<string[]> {
	return (await herdrPaneIds()) ?? [];
}

/**
 * The rows of the process table that carry the name of a program.
 *
 * The module gives the function to the steps that must read the table.
 */
export function rowsOfProgram(name: string): Promise<ProcessRow[]> {
	return processRowsOf(name);
}

/**
 * The runtime helpers of the smoke test of the Antigravity CLI backend.
 *
 * A step of the smoke test acts on a worker through the tools of the
 * extension. The helpers here wait for the state of a worker and read the
 * text of a pane.
 *
 * The helpers never answer the trust dialog of the program. A pane that
 * waits at that dialog gets no key.
 */

import {
	herdrPaneState,
	herdrPaneText,
	type ProgramResult,
	runProgram,
	weztermPaneState,
	weztermPaneText,
} from "./agy-smoke-machine.ts";
import { sendAllowed, trustDialogIn } from "./agy-smoke-rules.ts";
import { conversationIdOf, conversationRestored } from "./agy-smoke-rules-run.ts";
import { delay, observationsOf, type SmokeState, textOf } from "./agy-smoke-shared.ts";

/** The pane runtime that a step acts on. */
export type SmokeRuntime = "herdr" | "wezterm";

/** The result of one wait for a text. */
export interface WaitResult {
	/** True when the text appeared. */
	found: boolean;
	/** The text of the pane at the end of the wait. */
	text: string;
	/** True when the pane waits at the trust dialog of the program. */
	trustDialog: boolean;
}

/**
 * The text of a pane of a runtime.
 *
 * The function reads the pane and never sends a key.
 */
export async function paneTextOf(runtime: SmokeRuntime, paneId: string): Promise<string> {
	return runtime === "wezterm" ? weztermPaneText(paneId) : herdrPaneText(paneId);
}

/**
 * The state of a pane of a runtime.
 *
 * A list that cannot be read gives unknown, and unknown is never a closed
 * pane.
 */
export async function paneStateOf(
	runtime: SmokeRuntime,
	paneId: string,
): Promise<"present" | "gone" | "unknown"> {
	return runtime === "wezterm" ? weztermPaneState(paneId) : herdrPaneState(paneId);
}

/**
 * Wait until a pane holds a text.
 *
 * The wait stops early when the pane waits at the trust dialog of the
 * program, because that dialog never closes by itself. The wait returns
 * then, and the step reports the stop.
 */
export async function waitForPaneText(
	runtime: SmokeRuntime,
	paneId: string,
	needle: string,
	timeoutMs = 120_000,
): Promise<WaitResult> {
	const deadline = Date.now() + timeoutMs;
	let text = await paneTextOf(runtime, paneId);
	while (Date.now() < deadline) {
		if (trustDialogIn(text)) return { found: false, text, trustDialog: true };
		if (text.includes(needle)) return { found: true, text, trustDialog: false };
		await delay(2000);
		text = await paneTextOf(runtime, paneId);
	}
	return { found: text.includes(needle), text, trustDialog: trustDialogIn(text) };
}

/**
 * Send text into a pane of a runtime.
 *
 * The function refuses to send anything into a pane that waits at the trust
 * dialog of the program. The person answers that dialog.
 */
export async function sendTextToPane(
	runtime: SmokeRuntime,
	paneId: string,
	text: string,
): Promise<{ ok: boolean; error: string | null }> {
	const current = await paneTextOf(runtime, paneId);
	if (!sendAllowed(current)) {
		return { ok: false, error: "the pane waits at the trust dialog of the program" };
	}
	if (runtime === "wezterm") {
		const result = await runProgram("wezterm", [
			"cli",
			"send-text",
			"--no-paste",
			"--pane-id",
			paneId,
			`${text}\r`,
		]);
		return result.code === 0 ? { ok: true, error: null } : { ok: false, error: result.stderr };
	}
	const result = await runProgram("herdr", ["agent", "prompt", paneId, text]);
	return result.code === 0 ? { ok: true, error: null } : { ok: false, error: result.stderr };
}

/**
 * Wait until the observations of a run name a conversation.
 *
 * The extension writes the bridge log of a run when the run ends. The
 * status of the worker shows the end before the log is written, so a reader
 * must wait for the log.
 */
export async function waitForConversation(
	sessionDir: string,
	workerId: string,
	timeoutMs = 60_000,
): Promise<string | null> {
	const deadline = Date.now() + timeoutMs;
	let found = conversationIdOf(observationsOf(sessionDir, workerId));
	while (Date.now() < deadline && found === null) {
		await delay(2000);
		found = conversationIdOf(observationsOf(sessionDir, workerId));
	}
	return found;
}

/**
 * Wait until a hook of a run names the conversation of the run.
 *
 * The extension writes the bridge log of a run when the run ends. The
 * status of the worker shows the end before the log is written, so a reader
 * must wait for the log.
 */
export async function waitForRestoredConversation(
	sessionDir: string,
	workerId: string,
	conversationId: string,
	timeoutMs = 60_000,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	let restored = conversationRestored(observationsOf(sessionDir, workerId), conversationId);
	while (Date.now() < deadline && !restored) {
		await delay(2000);
		restored = conversationRestored(observationsOf(sessionDir, workerId), conversationId);
	}
	return restored;
}

/**
 * The status of a worker, read through the status tool.
 *
 * The function reads the status of one worker. A worker that the tool does
 * not name gives an empty text.
 */
export async function statusText(state: SmokeState, workerId: string): Promise<string> {
	const result = await state.host.call("wezterm_worker_status", { workerId });
	return textOf(result as never);
}

/**
 * Wait until the status of a worker shows a text.
 *
 * The wait gives the text at the end, so the step can use it as evidence.
 */
export async function waitForStatus(
	state: SmokeState,
	workerId: string,
	needle: string,
	timeoutMs = 240_000,
): Promise<{ text: string; found: boolean }> {
	const deadline = Date.now() + timeoutMs;
	let text = await statusText(state, workerId);
	while (Date.now() < deadline) {
		if (text.includes(needle)) return { text, found: true };
		await delay(2000);
		text = await statusText(state, workerId);
	}
	return { text, found: text.includes(needle) };
}

/**
 * Wait until the status of a worker names a final state.
 *
 * The function gives the text at the end. A worker that never ends gives
 * the last text of the wait.
 */
export async function waitForFinalStatus(
	state: SmokeState,
	workerId: string,
	timeoutMs = 240_000,
): Promise<{ text: string; found: boolean }> {
	const finals = ["COMPLETED", "FAILED", "CANCELLED"];
	return waitForStatus(state, workerId, finals.join("|"), timeoutMs).then(async (result) => ({
		text: result.text,
		found: finals.some((name) => result.text.includes(name)),
	}));
}

/**
 * The ids that a spawn tool returns.
 *
 * The spawn tool names the id of the run, the id of the pane and the id of
 * the tab.
 */
export interface SpawnIds {
	/** The id of the run. */
	workerId: string | null;
	/** The id of the pane that the run opened. */
	paneId: string | null;
	/** The session directory of the run. */
	sessionDir: string | null;
}

/** Read the ids of a spawn result. */
export function spawnIds(result: { details?: unknown }): SpawnIds {
	const details = result.details as
		| { workerId?: unknown; paneId?: unknown; transcriptDir?: unknown }
		| undefined;
	return {
		workerId: typeof details?.workerId === "string" ? details.workerId : null,
		paneId: typeof details?.paneId === "string" ? details.paneId : null,
		sessionDir: typeof details?.transcriptDir === "string" ? details.transcriptDir : null,
	};
}

/**
 * The result of a program run, for the steps that read a program.
 *
 * The function gives the result of a run to the caller. It exists so that
 * the steps do not import the machine module.
 */
export function programResult(result: ProgramResult): string {
	return `${result.code}: ${result.stdout}${result.stderr}`;
}

/** The result of a wait for the report of a worker. */
export interface PaneWait {
	/** True when the step must stop the run. */
	stopped: boolean;
	/** The text of the pane at the end of the wait. */
	text: string;
	/** The reason that the step stopped. */
	reason: string;
}

/**
 * Wait for the text of a pane, and stop at the trust dialog.
 *
 * The function never sends a key. A pane that waits at the trust dialog
 * stops the step, because the person answers that dialog.
 */
export async function waitForPaneResult(paneId: string, needle: string): Promise<PaneWait> {
	const deadline = Date.now() + 120_000;
	let text = await herdrPaneText(paneId);
	while (Date.now() < deadline) {
		if (text.includes("Do you trust the contents of this project?")) {
			return {
				stopped: true,
				text,
				reason: "the pane waits at the trust dialog of the program, and the smoke test never answers it",
			};
		}
		if (text.includes(needle)) return { stopped: false, text, reason: "" };
		await delay(2000);
		text = await herdrPaneText(paneId);
	}
	return { stopped: false, text, reason: "" };
}

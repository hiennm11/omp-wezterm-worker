/**
 * The proof that a worker took its task.
 *
 * A launch must prove that the task reached the worker. The OMP TUI renders
 * a long multi-line task as a pasted block in the composer. The Enter of the
 * agent prompt does not submit that block. The worker never starts then, and
 * the launch has no evidence for its success message.
 *
 * The proof waits for the evidence. The evidence of a spawn is one of two
 * facts:
 *
 * - a session file that the send created;
 * - a transcript that grew past the size that it had before the send.
 *
 * The evidence of a resume is the text of its message. A resume shares the
 * transcript of its source run, so the size of that transcript proves
 * nothing about the delivery.
 *
 * The launch sends one Enter when the evidence stays absent. The Enter
 * submits the pasted block. It is not a second instruction, so the task text
 * is never sent twice.
 *
 * The check of the evidence is a pure function of the session directory and
 * of the clock. A test needs no pane.
 */

import { statSync } from "node:fs";

import type { Job } from "./job.ts";
import { deliveryMarkerMatches, readDeliveryMarkerHashes } from "./omp-delivery-hook.ts";
import { sendEnter } from "./pane.ts";
import { delay } from "./process.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { listSessionFiles } from "./transcript.ts";
import { freshMessages, recordedUserMessages } from "./transcript-messages.ts";

/** How long the launch waits between two polls of the evidence. */
export const DELIVERY_POLL_MS = 1000;

/** How many polls the launch makes before the Enter and after it. */
export const DELIVERY_ATTEMPTS = 30;

/** The bound of the wait for the evidence. */
export interface DeliveryBound {
	/** The wait between two polls, in ms. */
	intervalMs: number;
	/** The number of polls before the Enter and after it. */
	attempts: number;
}

/** The default bound of the wait for the evidence. */
export const DEFAULT_DELIVERY_BOUND: DeliveryBound = {
	intervalMs: DELIVERY_POLL_MS,
	attempts: DELIVERY_ATTEMPTS,
};

/** The state of the session directory before the send of the task. */
export interface DeliveryBaseline {
	/** The size of every transcript that the session directory held before the send. */
	readonly sizes: ReadonlyMap<string, number>;
}

/** The result of the wait for the evidence. */
export interface DeliveryResult {
	/** True when the worker took the task. */
	delivered: boolean;
	/** The reason that the task was not delivered, or null. */
	error: string | null;
}

/**
 * The proof that a worker took its task.
 *
 * The OMP backend proves it with its transcript. The Claude Code backend
 * proves it with the submit that its mod reports to the bridge.
 */
export type DeliveryProof = () => boolean;

/**
 * The proof that a program accepts an instruction.
 *
 * A program that shows a startup question holds no composer yet. A send that
 * arrives in that state goes nowhere, because the program gives the text to
 * the question and not to the composer. The proof answers true when the
 * program takes an instruction. The proof may read a pane, so it is async.
 */
export type ReadyProof = () => Promise<boolean>;

/** The action that the launch takes after a poll that found no evidence. */
export type DeliveryAction = "wait" | "enter" | "fail";

/** The result of the wait for a program that accepts an instruction. */
export interface ReadyResult {
	/** True when the program takes an instruction. */
	ready: boolean;
	/** The reason that the program takes no instruction, or null. */
	error: string | null;
}

/** The size of a file, or zero when the file cannot be read. */
function sizeOf(file: string): number {
	try {
		return statSync(file).size;
	} catch {
		return 0;
	}
}

/**
 * The state of the session directory before the send of the task.
 *
 * A resume shares its session directory with the run that it resumes. The
 * size of the old transcript must be known before the send, because the old
 * transcript proves nothing about the delivery of the task.
 */
export function deliveryBaseline(sessionDir: string): DeliveryBaseline {
	const sizes = new Map<string, number>();
	for (const file of listSessionFiles(sessionDir)) sizes.set(file, sizeOf(file));
	return { sizes };
}

/**
 * The evidence that the worker took the task.
 *
 * The function checks two facts in this order. A session file that the send
 * created proves the delivery. A transcript that grew past the size that it
 * had before the send proves it too.
 */
export function deliveryEvidence(sessionDir: string, baseline: DeliveryBaseline): boolean {
	const files = listSessionFiles(sessionDir);
	if (files.some((file) => !baseline.sizes.has(file))) return true;
	return files.some((file) => sizeOf(file) > (baseline.sizes.get(file) ?? 0));
}

/**
 * The proof of an OMP worker: a matching delivery marker or the transcript
 * evidence of its session directory.
 *
 * The function takes both baselines when it runs, so the caller must run it
 * before the send of the task.
 */
export function sessionEvidence(sessionDir: string, task?: string): DeliveryProof {
	const baseline = deliveryBaseline(sessionDir);
	const markerBaseline = task !== undefined ? readDeliveryMarkerHashes(sessionDir).length : 0;
	return () =>
		(task !== undefined && deliveryMarkerMatches(sessionDir, task, markerBaseline)) ||
		deliveryEvidence(sessionDir, baseline);
}

/**
 * The proof that a resume delivered its message.
 *
 * A resume shares the transcript of its source run. The size of that
 * transcript proves nothing about the delivery, because the memory plugin
 * appends an entry at the start of every session. The proof of a resume is
 * therefore the text of the message. The proof is true only when the
 * transcript records a user message whose trimmed text equals the trimmed
 * message, and the baseline did not hold that message.
 *
 * The function takes the baseline when it runs, so the caller must run it
 * before the send of the message.
 */
export function resumeEvidence(sessionDir: string, message: string): DeliveryProof {
	const wanted = message.trim();
	const before = recordedUserMessages(sessionDir);
	return () => freshMessages(before, recordedUserMessages(sessionDir)).includes(wanted);
}

/**
 * The action that the launch takes after a poll that found no evidence.
 *
 * The function is a pure function of the polls, of the Enter, and of the
 * bound. The launch waits for the evidence, then sends one Enter, then waits
 * again. A launch that finds no evidence after the Enter fails.
 */
export function deliveryAction(
	polls: number,
	entered: boolean,
	bound: DeliveryBound = DEFAULT_DELIVERY_BOUND,
): DeliveryAction {
	if (entered) return polls >= bound.attempts ? "fail" : "wait";
	return polls >= bound.attempts ? "enter" : "wait";
}

/** The reason that the task did not reach the worker. */
function notDelivered(job: Job, detail: string | null): string {
	const pane = job.paneId ?? "(none)";
	const reason = `The task was not delivered to the worker in pane ${pane}.`;
	return detail ? `${reason} ${detail}` : reason;
}

/**
 * Wait for a program that accepts an instruction.
 *
 * A program that shows a startup question takes no instruction. The send of
 * the task goes nowhere then, and the launch waits for the program instead.
 * The function never sends the task text, so it never sends a second
 * instruction.
 */
export async function awaitReady(
	job: Job,
	ready: ReadyProof,
	bound: DeliveryBound = DEFAULT_DELIVERY_BOUND,
): Promise<ReadyResult> {
	for (let poll = 0; poll <= bound.attempts; poll += 1) {
		if (await ready()) return { ready: true, error: null };
		await delay(bound.intervalMs);
	}
	const pane = job.paneId ?? "(none)";
	return {
		ready: false,
		error: `The worker in pane ${pane} does not accept an instruction yet, so the task was not sent.`,
	};
}

/**
 * Wait for the evidence that the worker took its task, without any key.
 *
 * The Antigravity CLI worker proves its delivery with a hook that holds the
 * text of the task in the field `lastUserInput`. The key of the pane must
 * stay untouched, because a key can submit an empty instruction.
 */
export async function awaitEvidence(
	job: Job,
	found: DeliveryProof,
	bound: DeliveryBound = DEFAULT_DELIVERY_BOUND,
): Promise<DeliveryResult> {
	for (let poll = 0; poll <= bound.attempts; poll += 1) {
		if (found()) return { delivered: true, error: null };
		await delay(bound.intervalMs);
	}
	return { delivered: false, error: notDelivered(job, null) };
}

/**
 * Wait for the evidence that the worker took its task.
 *
 * The function sends one Enter when the evidence stays absent. It never
 * sends the task text again. The Enter submits the pasted block of the
 * composer, so it is not a second instruction.
 */
export async function awaitDelivery(
	rt: WorkerRuntime,
	job: Job,
	found: DeliveryProof,
	bound: DeliveryBound = DEFAULT_DELIVERY_BOUND,
): Promise<DeliveryResult> {
	let polls = 0;
	let entered = false;
	for (;;) {
		if (found()) return { delivered: true, error: null };
		const action = deliveryAction(polls, entered, bound);
		if (action === "fail") {
			return { delivered: false, error: notDelivered(job, null) };
		}
		if (action === "enter") {
			const failure = await sendEnter(rt, job);
			if (failure !== null) {
				return { delivered: false, error: notDelivered(job, failure) };
			}
			entered = true;
			polls = 0;
			continue;
		}
		polls += 1;
		await delay(bound.intervalMs);
	}
}

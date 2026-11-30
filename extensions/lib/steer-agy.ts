/**
 * Steering a worker of the Antigravity CLI.
 *
 * The program of this backend reports no state to Herdr. The flag `--wait`
 * of the command `herdr agent prompt` never matches `working`, so the
 * extension never uses it.
 *
 * The proof of the delivery of a steering text is that text in the field
 * `lastUserInput` of a hook. The extension sends the text into the composer
 * of the program and waits for the evidence. The state of the agent in Herdr
 * proves nothing for this backend.
 */

import { delay } from "./process.ts";

/** The number of checks of the evidence after one send. */
const CONFIRM_POLLS = 60;

/** The wait between two checks of the evidence, in ms. */
const CONFIRM_STEP_MS = 500;

/** The options of one steering call. A test sets a short wait. */
export interface AgySteerOptions {
	/** The wait between two checks of the evidence, in ms. */
	confirmDelayMs?: number;
}

/** The outcome of one steering call. */
export interface AgySteerOutcome {
	/** True when the evidence holds the text of the instruction. */
	ok: boolean;
	/** The reason that the delivery failed, or null when it succeeded. */
	error: string | null;
	/** The number of sends. The extension sends the text one time. */
	attempts: number;
}

/**
 * The text of the accepted input that a hook of the session holds.
 *
 * The function reads the observations of the run. An observation of the hook
 * of the session carries the text in the field `lastUserInput`.
 */
export function agyAcceptedInput(observations: readonly { source: string; payload: unknown }[]): string[] {
	const texts: string[] = [];
	for (const observation of observations) {
		if (!observation.source.startsWith("agy.")) continue;
		const payload = observation.payload as { lastUserInput?: unknown } | null;
		if (!payload || typeof payload !== "object") continue;
		const text = payload.lastUserInput;
		if (typeof text === "string" && text) texts.push(text);
	}
	return texts;
}

/**
 * True when the evidence holds the text of the instruction.
 *
 * The function is a pure function of the observations and the text, so a test
 * can check it without a pane.
 */
export function agySteerProven(
	observations: readonly { source: string; payload: unknown }[],
	text: string,
): boolean {
	return agyAcceptedInput(observations).some((accepted) => accepted.includes(text));
}

/**
 * Steer a worker of the Antigravity CLI and prove the delivery.
 *
 * The extension sends the instruction once. It then waits for the evidence
 * that the program took it. A send that the evidence does not confirm stays
 * unconfirmed, and the extension never sends the instruction again.
 */
export async function steerAgyWorker(
	send: (text: string) => Promise<{ ok: boolean; error: string | null }>,
	observations: () => readonly { source: string; payload: unknown }[],
	text: string,
	options: AgySteerOptions = {},
): Promise<AgySteerOutcome> {
	const wanted = text.trim();
	const sent = await send(wanted);
	if (!sent.ok) {
		return {
			ok: false,
			error: sent.error ?? "the pane runtime refused the text",
			attempts: 1,
		};
	}
	const step = options.confirmDelayMs ?? CONFIRM_STEP_MS;
	for (let poll = 0; poll < CONFIRM_POLLS; poll++) {
		await delay(step);
		if (agySteerProven(observations(), wanted)) {
			return { ok: true, error: null, attempts: 1 };
		}
	}
	return {
		ok: false,
		error:
			"The pane runtime accepted the text, but no hook of the session holds it in the field `lastUserInput`. " +
			"The delivery is unconfirmed.",
		attempts: 1,
	};
}

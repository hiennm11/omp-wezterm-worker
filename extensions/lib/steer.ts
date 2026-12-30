/**
 * Steering a running worker.
 *
 * A steer call sends one instruction into the pane of a running worker. The
 * extension never sends that instruction twice. A fresh matching delivery
 * marker or the transcript proves that the worker took the instruction,
 * because Herdr accepts the keystrokes without knowing what the worker does
 * with them.
 */

import type { Job } from "./job.ts";
import { readDeliveryMarkerHashes, steerMarkerMatches } from "./omp-delivery-hook.ts";
import { sendToPane } from "./pane.ts";
import { delay } from "./process.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { freshMessages, recordedUserMessages } from "./transcript-messages.ts";

/** The number of checks of the transcript after one send. */
const CONFIRM_POLLS = 60;
/** The wait between two checks of the transcript. */
const CONFIRM_STEP_MS = 500;

/** The options of one steering call. A test sets a short wait. */
export interface SteerOptions {
	/** The wait between two checks of the transcript, in ms. */
	confirmDelayMs?: number;
}

/**
 * The outcome of one steering call.
 *
 * `ok` is true only when a fresh delivery marker or the transcript records
 * the requested text. A false `ok` means that the delivery is not confirmed.
 * The error names the reason.
 */
export interface SteerOutcome {
	ok: boolean;
	error: string | null;
	attempts: number;
}

/**
 * Steer a worker and confirm the message.
 *
 * The extension sends the instruction once. A worker needs a few seconds to
 * start its interface, so the keystrokes can reach the pane before the
 * worker takes them. After the send, the extension checks for a fresh
 * matching delivery marker or a new matching user message in the transcript.
 *
 * A send that neither proof confirms stays unconfirmed. The extension never
 * sends the instruction again, because a second copy of the same instruction
 * reaches the worker as a second instruction.
 */
export async function steerWorker(
	rt: WorkerRuntime,
	job: Job,
	paneId: string,
	message: string,
	options: SteerOptions = {},
): Promise<SteerOutcome> {
	const wanted = message.trim();
	const before = recordedUserMessages(job.sessionDir);
	const markerBaseline = readDeliveryMarkerHashes(job.sessionDir).length;
	const sent = await sendToPane(rt, job, message);
	if (!sent.ok) {
		return {
			ok: false,
			error:
				`The pane runtime refused to send the text into pane ${paneId}: ${sent.error}. ` +
				"The worker did not receive the instruction.",
			attempts: 1,
		};
	}
	const step = options.confirmDelayMs ?? CONFIRM_STEP_MS;
	for (let poll = 0; poll < CONFIRM_POLLS; poll++) {
		await delay(step);
		if (steerMarkerMatches(job.sessionDir, message, markerBaseline)) {
			return { ok: true, error: null, attempts: 1 };
		}
		const after = recordedUserMessages(job.sessionDir);
		if (freshMessages(before, after).includes(wanted)) {
			return { ok: true, error: null, attempts: 1 };
		}
	}
	return {
		ok: false,
		error:
			`The pane runtime accepted the text for pane ${paneId}, but the worker's transcript does not record the instruction. ` +
			"The delivery is unconfirmed.",
		attempts: 1,
	};
}

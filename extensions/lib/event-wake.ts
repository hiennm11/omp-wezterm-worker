/**
 * The wake of the main session for an actionable event.
 *
 * A monitor writes an event into the database. The main session learns of the
 * event only when it calls the status tool. The wake puts the event into the
 * session as a user message and starts a turn, so the owner acts on the event
 * at once.
 *
 * The wake uses the channel of the delivery of a result:
 * `pi.sendUserMessage(text, { triggerTurn: true })`. See docs/adr/0004.
 *
 * The wake happens once per event. The delivery row of the event holds the
 * state `sent`, so a later poll and a later restart send no second message.
 * The event stays in the list of the pending events, so it still blocks the
 * cleanup until the owner handles it.
 */

import { formatRateLimit } from "./claude-rate-limit.ts";
import { isDatabaseLockedError, type LifecycleDb } from "./db.ts";
import { beginDelivery, deliveriesOfEvent, markSent, markUncertain } from "./delivery.ts";
import {
	createEvent,
	type EventCondition,
	findEventByKey,
	pendingEvents,
	readEvent,
	readHandling,
	resultEventId,
	resultEventKey,
	type WorkerEvent,
} from "./events.ts";
import { generationOf } from "./owner.ts";
import { formatCompletionBlocked } from "./report-decision.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { writeUnderAuthority } from "./write-authority.ts";
import { hasPendingWrite, isPollPaused, runWriteStep, scheduleWriteStep } from "./write-retry.ts";

/** The named write-retry step key for waking the session or marking the wake sent. */
export function wakeWriteStepName(eventId: string): string {
	return `wake:${eventId}`;
}

/** The event that a caller raises. */
export interface NewEvent {
	id: string;
	key: string;
	runId: string;
	kind: string;
	condition: EventCondition;
	payload: string | null;
	actionable: boolean;
}

/** The worker that an event names. */
export interface EventWorker {
	id: string;
	label: string;
	startedAt: number;
}

/**
 * The conditions that never wake the main session.
 *
 * A result has its own delivery.
 */
const SILENT_CONDITIONS: EventCondition[] = ["result"];

/** The meta key that holds the oldest timestamp eligible for startup replay. */
const REPLAY_MARK = "delivery_replay_since";

/** Describe the lost calls of an `execution_loss` event. */
function formatExecutionLoss(payload: string | null): string {
	if (payload !== null) {
		try {
			const parsed = JSON.parse(payload) as { count?: unknown };
			if (typeof parsed.count === "number" && Number.isFinite(parsed.count) && parsed.count > 0) {
				return `The worker stopped with ${parsed.count} lost call(s).`;
			}
		} catch {
			/* fall through to the generic line */
		}
	}
	return "The worker stopped with lost calls.";
}

/** Extract the dialog label and trailing pane lines of a `dialog_stall` event, or null. */
function formatDialogStall(payload: string | null): string | null {
	if (payload === null) return null;
	try {
		const parsed = JSON.parse(payload) as { dialog?: unknown; tail?: unknown };
		const dialog =
			typeof parsed.dialog === "string" && parsed.dialog.trim().length > 0 ? parsed.dialog : null;
		const tail = typeof parsed.tail === "string" && parsed.tail.trim().length > 0 ? parsed.tail : null;
		if (dialog !== null && tail !== null) return `The pane shows a dialog (${dialog}):\n${tail}`;
		if (tail !== null) return `The pane shows a question dialog:\n${tail}`;
		if (dialog !== null) return `The worker waits at a dialog (${dialog}).`;
	} catch {
		/* fall through */
	}
	return null;
}

/**
 * The worker that a run names.
 *
 * A run that this session does not know names itself. The label of such a
 * worker is the id of the run.
 */
export function workerFor(rt: WorkerRuntime, runId: string, now: number): EventWorker {
	const job = rt.jobs.get(runId);
	if (!job) return { id: runId, label: runId, startedAt: now };
	return { id: job.id, label: job.label, startedAt: job.startedAt ?? job.createdAt };
}

/**
 * True when an event must wake the main session.
 *
 * An event that nobody can act on wakes nobody.
 */
export function wakesMainSession(event: WorkerEvent): boolean {
	if (!event.actionable) return false;
	return !SILENT_CONDITIONS.includes(event.condition);
}

/**
 * The text of a wake.
 *
 * The text names the worker, the condition, the run time and the event id. It
 * names the tools that the owner can use. It holds no result text, and it
 * never tells the worker to continue.
 */
export function formatWake(event: WorkerEvent, worker: EventWorker, now: number): string {
	const seconds = Math.max(0, Math.round((now - worker.startedAt) / 1000));
	const lines = [
		`Worker ${worker.id} (${worker.label}) needs your attention.`,
		`The condition is ${event.condition}. The run time is ${seconds} seconds. The event id is ${event.id}.`,
	];
	if (event.condition === "rate_limited") lines.push(formatRateLimit(event.payload));
	if (event.condition === "completion_blocked") lines.push(formatCompletionBlocked(event.payload));
	if (event.condition === "execution_loss") lines.push(formatExecutionLoss(event.payload));
	if (event.condition === "dialog_stall") {
		const dialog = formatDialogStall(event.payload);
		if (dialog !== null) lines.push(dialog);
	}
	lines.push(
		"Read the worker with wezterm_worker_peek.",
		"Steer the worker with wezterm_worker_steer.",
		"Record the handling with wezterm_worker_ack.",
	);
	return lines.join("\n");
}

/**
 * Record an event and report whether the event was created.
 *
 * The caller that needs the event and another write in one transaction uses
 * this function. The wake then runs after the transaction, so no message
 * goes out while a transaction is open.
 */
export function recordEvent(
	db: LifecycleDb,
	event: NewEvent,
	now: number,
): { event: WorkerEvent; created: boolean } {
	return createEvent(
		db,
		event.id,
		event.key,
		event.runId,
		event.kind,
		event.condition,
		event.payload,
		event.actionable,
		now,
	);
}

/**
 * Raise an event and wake the main session when the event is actionable.
 */
export function raiseEvent(rt: WorkerRuntime, event: NewEvent, now: number): WorkerEvent {
	const created = recordEvent(rt.openDb(), event, now);
	wakeCreated(rt, created, now);
	return created.event;
}

/**
 * Wake the main session for a new event after its transaction commits.
 */
export function wakeCreated(
	rt: WorkerRuntime,
	created: { event: WorkerEvent; created: boolean },
	now: number,
): void {
	if (!created.created) return;
	wakeEvent(rt, created.event, workerFor(rt, created.event.runId ?? "", now), now);
}

/** True when a run already delivered its result under its run id or its result event id. */
function hasDeliveredResult(db: LifecycleDb, runId: string): boolean {
	if (hasSentDelivery(db, runId)) return true;
	const resultEvent = findEventByKey(db, resultEventKey(runId));
	return hasSentDelivery(db, resultEvent?.id ?? resultEventId(runId));
}

/** True when an event still needs a wake from this session. */
function canWakeEvent(rt: WorkerRuntime, db: LifecycleDb, event: WorkerEvent): boolean {
	if (!wakesMainSession(event)) return false;
	const runId = event.runId;
	if (runId === null) return false;
	if (generationOf(rt, runId) === null) return false;
	if (readHandling(db, event.id) !== null) return false;
	if (hasDeliveredResult(db, runId)) return false;
	if (hasSentDelivery(db, event.id)) return false;
	return true;
}

/** Re-read an event on retry and wake the session only if it still needs a wake. */
function retryWakeEvent(rt: WorkerRuntime, eventId: string, fallbackWorker: EventWorker): void {
	const db = rt.openDb();
	const event = readEvent(db, eventId);
	if (!event || !canWakeEvent(rt, db, event)) return;
	const now = Date.now();
	const runId = event.runId ?? fallbackWorker.id;
	const worker = rt.jobs.has(runId) ? workerFor(rt, runId, now) : fallbackWorker;
	sendWake(rt, db, event, worker, now, true);
}

function sendWake(
	rt: WorkerRuntime,
	db: LifecycleDb,
	event: WorkerEvent,
	worker: EventWorker,
	now: number,
	fromRetry: boolean,
): boolean {
	const stepName = wakeWriteStepName(event.id);
	let attempt: ReturnType<typeof writeUnderAuthority<ReturnType<typeof beginDelivery>>>;
	try {
		attempt = writeUnderAuthority(db, rt.sessionId, worker.id, () =>
			beginDelivery(db, event.id, event.id, generationOf(rt, worker.id) ?? 0, now),
		);
	} catch (e) {
		if (isDatabaseLockedError(e)) {
			if (fromRetry) throw e;
			rt.pausePolls();
			scheduleWriteStep(rt, stepName, () => retryWakeEvent(rt, event.id, worker), "deliver");
			return false;
		}
		throw e;
	}
	if (attempt.refused) {
		rt.errors.push(`The wake for the event ${event.id} was refused: ${attempt.refusal}`);
		return false;
	}
	let channel: "sendUserMessage" | "sendMessage" | "none";
	try {
		channel = rt.sendToMainSession(formatWake(event, worker, now));
	} catch (e) {
		const detail = e instanceof Error ? e.message : String(e);
		runWriteStep(
			rt,
			`wake-uncertain:${event.id}`,
			() => {
				markUncertain(rt.openDb(), event.id, detail, Date.now());
			},
			"db",
		);
		rt.errors.push(`The wake for the event ${event.id} failed: ${detail}`);
		return false;
	}
	// A runtime without a host has no channel. The attempt stays
	// unsettled, and a later startup sends the message again.
	if (channel === "none") return false;
	const markSentStep = () => {
		markSent(rt.openDb(), event.id, channel, Date.now());
	};
	if (fromRetry) {
		try {
			markSentStep();
		} catch (e) {
			if (isDatabaseLockedError(e)) {
				rt.pausePolls();
				scheduleWriteStep(rt, stepName, markSentStep, "db");
				throw e;
			}
			rt.errors.push(e instanceof Error ? e.message : String(e));
		}
		return true;
	}
	runWriteStep(rt, stepName, markSentStep, "db");
	return true;
}

/**
 * Wake the main session for one event.
 *
 * Only the owner of the task of the event may wake the session. The attempt
 * is recorded before the message goes out, and the key of the attempt is the
 * id of the event. A run id would mark the result of the run as sent.
 */
export function wakeEvent(rt: WorkerRuntime, event: WorkerEvent, worker: EventWorker, now: number): boolean {
	if (!wakesMainSession(event)) return false;
	const stepName = wakeWriteStepName(event.id);
	if (hasPendingWrite(rt, stepName)) return false;
	if (isPollPaused(rt)) {
		scheduleWriteStep(rt, stepName, () => retryWakeEvent(rt, event.id, worker), "deliver");
		return false;
	}
	const db = rt.openDb();
	if (hasSentDelivery(db, event.id)) return false;
	return sendWake(rt, db, event, worker, now, false);
}

/**
 * True when a message for the given key already reached the main session.
 */
export function hasSentDelivery(db: LifecycleDb, key: string): boolean {
	return deliveriesOfEvent(db, key).some((attempt) => attempt.state === "sent");
}

/**
 * Wake the main session for the events that no owner handled.
 *
 * A restart can lose the wake of an event. The replay sends the message again
 * for every event that this session owns, that nobody handled, and that never
 * reached the main session.
 *
 * The events of a run that ended and delivered its result stay out. The
 * owner knows that run already.
 */
export function replayEvents(rt: WorkerRuntime, now: number): WorkerEvent[] {
	const db = rt.openDb();
	const mark = db.meta(REPLAY_MARK);
	const stored = mark === null ? null : Number(mark);
	const since = stored !== null && Number.isFinite(stored) ? stored : null;
	const woken: WorkerEvent[] = [];
	for (const event of pendingEvents(db)) {
		if (since !== null && event.createdAt < since) continue;
		if (hasPendingWrite(rt, wakeWriteStepName(event.id))) continue;
		if (!canWakeEvent(rt, db, event)) continue;
		const runId = event.runId;
		if (runId === null) continue;
		if (wakeEvent(rt, event, workerFor(rt, runId, now), now)) woken.push(event);
	}
	return woken;
}

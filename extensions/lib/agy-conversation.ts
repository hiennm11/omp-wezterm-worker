/**
 * The conversation id of a run of the Antigravity CLI.
 *
 * The program of the backend reports the id of its conversation in the
 * payload of the `SessionStart` hook. A resume starts the program with the
 * flag `--conversation` and that id, so the worker comes back with the
 * history of its conversation.
 *
 * The id lives on the job of the run. The job is written to the database, so
 * a run that a restart restored still knows its conversation.
 */

import type { Job } from "./job.ts";

/**
 * The conversation id that an observation names, or null.
 *
 * Only the hooks of the program of this backend name a conversation. An
 * observation of another backend names none.
 */
export function conversationIdOf(observation: { source: string; payload: unknown }): string | null {
	if (!observation.source.startsWith("agy.")) return null;
	const payload = observation.payload as { conversationId?: unknown } | null;
	if (!payload || typeof payload !== "object") return null;
	const id = payload.conversationId;
	return typeof id === "string" && id.length > 0 ? id : null;
}

/**
 * Keep the conversation id of a run on its job.
 *
 * The function returns true when it changed the job. The caller then saves
 * the run, so the id survives a restart of the owner.
 */
export function rememberConversation(job: Job, observation: { source: string; payload: unknown }): boolean {
	const id = conversationIdOf(observation);
	if (id === null) return false;
	if (job.nativeSessionId === id) return false;
	job.nativeSessionId = id;
	return true;
}

/**
 * True when a session named the conversation of a resumed run.
 *
 * The proof of a resume without a message is that the resumed session named
 * the conversation of its source run. A session that named another
 * conversation did not restore the history of the run.
 */
export function conversationResumed(
	observations: readonly { source: string; payload: unknown }[],
	conversationId: string,
): boolean {
	return observations.some((observation) => conversationIdOf(observation) === conversationId);
}

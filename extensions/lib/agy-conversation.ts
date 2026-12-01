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
 * True when the session of a resumed run named the conversation of its
 * source run.
 *
 * The proof of a resume without a message is a hook of the resumed session
 * that names the conversation that the program restored. The program fires no
 * hook of the start when it resumes a conversation, so the hook of the
 * invocation is the one that names it.
 *
 * The proof takes the observations of the resumed run only. The program of
 * the source run shares the session directory of the resume, so its hooks
 * reach the bridge of the resume. Those hooks name the conversation of the
 * source run, and they prove nothing about the resume.
 */
export function conversationResumed(
	observations: readonly { source: string; payload: unknown; runId?: string | null }[],
	conversationId: string,
	runId: string,
): boolean {
	return observations.some(
		(observation) =>
			observation.runId === runId &&
			observation.source === "agy.preinvocation" &&
			conversationIdOf(observation) === conversationId,
	);
}

/**
 * True when a hook of the resumed session holds the text of the follow-up
 * message and names the conversation of the source run.
 *
 * The proof of a resume with a message is the text of the message in the
 * field `lastUserInput` of a hook, as ADR 0030 and ADR 0038 decide. The
 * same hook must name the conversation of the source run, because a session
 * that restored another conversation did not resume the run.
 *
 * The proof takes the observations of the resumed run only. The hooks of the
 * source run reach the bridge of the resume, because both runs share the
 * session directory.
 */
export function resumeDelivered(
	observations: readonly { source: string; payload: unknown; runId?: string | null }[],
	message: string,
	conversationId: string,
	runId: string,
): boolean {
	if (!message) return false;
	return observations.some((observation) => {
		if (observation.runId !== runId) return false;
		if (!observation.source.startsWith("agy.")) return false;
		const payload = observation.payload as { lastUserInput?: unknown; conversationId?: unknown } | null;
		if (!payload || typeof payload !== "object") return false;
		const accepted = payload.lastUserInput;
		if (typeof accepted !== "string" || !accepted.includes(message)) return false;
		return payload.conversationId === conversationId;
	});
}

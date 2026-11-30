/**
 * The delivery proof of a worker of the Antigravity CLI.
 *
 * The program of this backend reports no state to Herdr. The proof of a
 * delivery is a hook of the session that holds the text of the accepted
 * input in the field `lastUserInput`, as ADR 0030 and ADR 0038 decide.
 *
 * The functions are pure. They take the observations of the run and the
 * text, so a test needs no pane.
 */

/**
 * True when a hook of the session holds the text of the accepted input.
 *
 * The proof is the text of the task, of a follow-up message or of a
 * steering text. The function looks at every hook of the session, because
 * the hook of the start and the hook of the first invocation both carry the
 * text of the first input.
 */
export function inputDelivered(
	observations: readonly { source: string; payload: unknown }[],
	text: string,
): boolean {
	if (!text) return false;
	return observations.some((observation) => {
		if (!observation.source.startsWith("agy.")) return false;
		const payload = observation.payload as { lastUserInput?: unknown } | null;
		if (!payload || typeof payload !== "object") return false;
		const accepted = payload.lastUserInput;
		return typeof accepted === "string" && accepted.includes(text);
	});
}

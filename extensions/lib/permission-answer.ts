/**
 * Pure decisions for answering a permission box of an agy or claude worker.
 *
 * A real pane cuts a long command at a column, which can drop a space at the
 * wrap point. The command comparison strips all whitespace from both strings
 * so a cut command still matches while a different command is refused.
 */

import type { PaneRuntime } from "./pane-runtime.ts";

/** The decision that the orchestrator can pass to answer a permission box. */
export type PermissionDecision = "allow_once" | "deny";

/** The key to press for a decision, or the refusal for an unknown decision. */
export type PermissionKeyResult = { ok: true; key: string } | { ok: false; refusal: string };

/** Refusal when the orchestrator tries to steer an agy worker with an open permission box. */
export const STEER_OPEN_PERMISSION_REFUSAL =
	"The worker has an open permission request. Answer it with wezterm_worker_answer_permission first.";

/** Remove every whitespace character from a command string. */
export function stripWhitespace(text: string): string {
	return text.replace(/\s+/g, "");
}

/** Whether the pane command and the given command match after removing all whitespace. */
export function permissionCommandsMatch(paneCommand: string, givenText: string): boolean {
	const left = stripWhitespace(paneCommand);
	const right = stripWhitespace(givenText);
	return left.length > 0 && left === right;
}

/**
 * The key to send for a permission decision.
 *
 * `allow_once` sends `enter` (item 1). `deny` sends `4` (item 4, "No, cancel").
 * A real box of Antigravity CLI 1.5.28 proved both keys. No decision ever
 * selects item 2 or item 3.
 */
export function keyForPermissionDecision(decision: string): PermissionKeyResult {
	if (decision === "allow_once") return { ok: true, key: "enter" };
	if (decision === "deny") return { ok: true, key: "4" };
	return {
		ok: false,
		refusal: `Unknown permission decision: ${decision}. Use allow_once or deny.`,
	};
}

/** Refusal when the worker does not run the agy or claude backend. */
export function permissionBackendRefusal(backend: string, workerId: string): string | null {
	if (backend === "agy" || backend === "claude") return null;
	return `Worker ${workerId} uses backend ${backend}. This tool answers a permission box of an agy or claude worker only. A person answers in the pane.`;
}

/** Refusal when the worker does not run on Herdr. */
export function permissionRuntimeRefusal(runtime: PaneRuntime | null, workerId: string): string | null {
	if (runtime === "herdr") return null;
	if (runtime === "wezterm") {
		return `Worker ${workerId} runs on WezTerm. This tool answers a permission box on Herdr only. A person answers in the pane.`;
	}
	return `The runtime of worker ${workerId} is unknown. This tool answers a permission box on Herdr only. A person answers in the pane.`;
}

/** Refusal when the pane holds no permission box or holds a different command. */
export function permissionBoxMismatchRefusal(
	workerId: string,
	paneCommand: string | null,
	givenText: string,
): string | null {
	if (paneCommand === null) {
		return `Worker ${workerId} has no open permission box in its pane.`;
	}
	if (!permissionCommandsMatch(paneCommand, givenText)) {
		return (
			`The permission box of worker ${workerId} shows a different command than the given text. ` +
			`Pane command: ${paneCommand}`
		);
	}
	return null;
}

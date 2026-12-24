/**
 * Release the previous session, then restore supervision for the new one.
 */

import type { attachWorker } from "./attach.ts";
import type { EventCtx } from "./host.ts";
import { bindSession } from "./owner.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { startSessionRecovery, stopSessionRecovery } from "./session-recovery.ts";
import { releaseSessionTasks } from "./session-release.ts";
import { isSubagent } from "./subagent.ts";

/** Move supervision from the previous main session to the new main session. */
export async function switchSession(
	rt: WorkerRuntime,
	ctx: EventCtx,
	notify: Parameters<typeof attachWorker>[2],
	logger?: (message: string) => void,
	eventName = "session_switch",
	errorLogger?: (message: string) => void,
): Promise<void> {
	if (isSubagent(ctx)) return;
	stopSessionRecovery(rt);
	const previousSessionId = rt.sessionId;
	const nextSessionId = ctx.sessionManager?.getSessionId?.() ?? null;
	logger?.(
		`[wezterm-worker] ${eventName} started: old session ${previousSessionId ?? "unknown"}, ` +
			`new session ${nextSessionId ?? "unknown"}, ${rt.jobs.size} task(s).`,
	);

	let released: string[] = [];
	try {
		const outcome = await releaseSessionTasks(rt, { deferOnLock: true });
		released = outcome.released;
	} catch (e) {
		rt.errors.push(`The release during ${eventName} failed: ${e instanceof Error ? e.message : String(e)}`);
	}

	// Always stop the monitors of the old session even when release met a lock or failed.
	for (const timer of rt.monitors.values()) clearInterval(timer);
	rt.monitors.clear();

	bindSession(rt, ctx.sessionManager);
	logger?.(
		`[wezterm-worker] ${eventName} released ${released.length} task(s): ${released.join(", ") || "none"}; ` +
			`session ${rt.sessionId ?? "unknown"} is bound.`,
	);

	await startSessionRecovery(rt, {
		deliver: notify,
		mode: "switch",
		eventName,
		logInfo: logger,
		logWarn: logger,
		logError: errorLogger ?? logger,
	});
}

/**
 * wezterm-worker — spawn an OMP worker session inside a WezTerm pane or tab and
 * let the user watch it live while the main agent keeps working.
 *
 * Verified against omp 18.12.3 on Windows native.
 *
 * Mechanism boundary (three distinct things, deliberately not conflated):
 *
 *  - native subagent : the `task` tool. In-process child session, no pane,
 *                       visible in the Agent Hub. Managed and result-delivered
 *                       by OMP core.
 *  - this worker     : a SEPARATE `omp` PROCESS running in a WezTerm pane, with
 *                       its own model, tools and session file. It does not
 *                       inherit the main conversation.
 *  - pane transcript : `wezterm cli get-text` only reads rendered screen text.
 *                       It is a read-only view, never used as a result source.
 *
 * The worker result comes from the worker's own session JSONL, which is the
 * authoritative artifact — not from scraping pane text.
 *
 * This file only wires the parts together. The behaviour lives in `lib/`
 * (the worker lifecycle) and `worker-tools/` (one module per tool).
 */

import { mkdirSync } from "node:fs";

import { lastGuidance, loadConfig } from "./lib/config.ts";
import { createDeliver } from "./lib/deliver.ts";
import type { ExtensionAPI } from "./lib/host.ts";
import { startRequest } from "./lib/limits.ts";
import { bindSession } from "./lib/owner.ts";
import { detectRole, ownSessionDir } from "./lib/role.ts";
import { bindPaneRuntime, createRuntime } from "./lib/runtime.ts";
import { endSession } from "./lib/session-end.ts";
import { createLeaseProbe } from "./lib/session-lease.ts";
import {
	ensureRegistryLoaded,
	formatDatabaseAccessError,
	startSessionRecovery,
} from "./lib/session-recovery.ts";
import { switchSession } from "./lib/session-switch.ts";
import { isSubagent, sessionStartLine } from "./lib/subagent.ts";
import { registerWorkerBootstrap } from "./lib/worker-bootstrap.ts";
import { registerAckTool } from "./worker-tools/ack.ts";
import { registerAnswerPermissionTool } from "./worker-tools/answer-permission.ts";
import { registerCancelTool } from "./worker-tools/cancel.ts";
import { registerCleanupTool } from "./worker-tools/cleanup.ts";
import { registerFactsTool } from "./worker-tools/facts.ts";
import { registerNoteToMainTool } from "./worker-tools/note-to-main.ts";
import { registerNoteToWorkerTool } from "./worker-tools/note-to-worker.ts";
import { registerNotesFromMainTool } from "./worker-tools/notes-from-main.ts";
import { registerNotesFromWorkerTool } from "./worker-tools/notes-from-worker.ts";
import { registerPeekTool } from "./worker-tools/peek.ts";
import { registerPruneTool } from "./worker-tools/prune.ts";
import { registerReleaseTool } from "./worker-tools/release.ts";
import { registerReportTool } from "./worker-tools/report.ts";
import { registerResolveTool } from "./worker-tools/resolve.ts";
import { registerResultTool } from "./worker-tools/result.ts";
import { registerResumeTool } from "./worker-tools/resume.ts";
import { registerRosterCommand } from "./worker-tools/roster.ts";
import { registerSpawnTool } from "./worker-tools/spawn.ts";
import { registerStatusTool } from "./worker-tools/status.ts";
import { registerSteerTool } from "./worker-tools/steer.ts";
import { registerTakeoverTool } from "./worker-tools/takeover.ts";

/**
 * The runtime lives at module scope. Child sessions rebind the factory but
 * must observe the same job registry.
 *
 * The export gives a test the runtime of the loaded extension, so the test
 * can put an error in it.
 */
export const RUNTIME = createRuntime();

export default function weztermWorkerExtension(pi: ExtensionAPI) {
	const rt = RUNTIME;
	rt.config = loadConfig();
	bindPaneRuntime(rt);
	rt.sessionLeaseHeld = createLeaseProbe(pi);
	mkdirSync(rt.config.stateDir, { recursive: true });
	pi.setLabel?.("WezTerm Workers");

	// Temporary, for issue 128: names the factory run that owns a log line.
	const loadId = Math.random().toString(36).slice(2, 7);

	// A setting that the new release refuses must not pass without a word.
	if (lastGuidance) pi.logger?.warn?.(`[wezterm-worker] ${lastGuidance}`);

	// The worker bootstrap decides the role of this process. A worker loads
	// the same extension, so the extension must give it only the report tool.
	// The role comes from the session directory of the process.
	const sessionDir = ownSessionDir();
	const role = detectRole(sessionDir);

	if (role.role === "worker") {
		// The worker gets the report tool and the channel tools, and nothing
		// else. The bootstrap exposes the tools that the worker modules
		// registered.
		registerReportTool({ pi, rt, deliver: () => {} });
		registerNoteToMainTool({ pi, rt, deliver: () => {} });
		registerNotesFromMainTool({ pi, rt, deliver: () => {} });
		registerWorkerBootstrap(rt, pi);
		return;
	}

	const deps = { pi, rt, deliver: createDeliver(rt) };

	// The registry is read eagerly, because the status tool must list the
	// finished workers straight away. Re-attaching the running ones waits for
	// `session_start`: the host throws `ExtensionRuntimeNotInitializedError`
	// when an action method is called during extension load (docs/adr/0005).
	// A failed read is logged and retried at session start or on tool calls so
	// every tool still registers.
	// Only a change of state directory may replace existing jobs in `rt.jobs`.
	// A second load on the same state directory (e.g. a subagent) never
	// replaces live job objects after an earlier load failed.
	const stateDirChanged =
		rt.recovery.boundStateDir !== null && rt.recovery.boundStateDir !== rt.config.stateDir;
	rt.recovery.boundStateDir = rt.config.stateDir;
	try {
		ensureRegistryLoaded(rt, { replace: stateDirChanged });
	} catch (e) {
		pi.logger?.error?.(`[wezterm-worker] ${formatDatabaseAccessError(rt, e)}`);
	}

	pi.on("session_start", async (_event, ctx) => {
		pi.logger?.info?.(`${sessionStartLine(ctx)} load=${loadId}`);

		/* OMP loads the extension again for a subagent in the same process.
		   The runtime lives at module scope, so the second load shares it. A
		   subagent must not take the authority of the main session, so it
		   binds nothing, recovers nothing and attaches no monitor. */
		if (isSubagent(ctx)) return;
		// The main session owns the shared channel for wakes and deliveries.
		rt.sendToMainSession = (text: string) => {
			pi.logger?.info?.(`[wezterm-worker] diag128 send: load=${loadId} chars=${text.length}`);
			if (typeof pi.sendUserMessage === "function") {
				pi.sendUserMessage(text, { triggerTurn: true });
				return "sendUserMessage";
			}
			pi.sendMessage(text, { deliverAs: "steer", triggerTurn: true, attribution: "agent" });
			return "sendMessage";
		};
		pi.logger?.info?.(`[wezterm-worker] diag128 channel assigned: load=${loadId}`);

		// Managed timers: a poll that throws must not tear the session down.
		rt.timers = {
			setInterval: (fn, ms) => {
				const handle = ctx.setInterval(fn, ms);
				handle.unref?.();
				return handle;
			},
		};

		// Bind the session identity before the first recovery step so it stays
		// bound even if a later step fails or waits on a database lock.
		bindSession(rt, ctx.sessionManager);

		await startSessionRecovery(rt, {
			deliver: deps.deliver,
			mode: "start",
			logInfo: (message) => pi.logger?.info?.(message),
			logWarn: (message) => pi.logger?.warn?.(message),
			logError: (message) => pi.logger?.error?.(message),
		});
	});

	// Report a failed poll through the host logger, so a broken worker poll
	// is visible instead of silently swallowed.
	const drainErrors = () => {
		for (const message of rt.errors.splice(0)) {
			pi.logger?.error?.(`[wezterm-worker] ${message}`);
		}
	};
	pi.on("session_switch", async (_event, ctx) => {
		try {
			await switchSession(
				rt,
				ctx,
				deps.deliver,
				(message) => pi.logger?.info?.(message),
				"session_switch",
				(message) => pi.logger?.error?.(message),
			);
		} catch (e) {
			rt.errors.push(
				`The session switch could not restore worker supervision: ${e instanceof Error ? e.message : String(e)}`,
			);
			drainErrors();
		}
	});
	pi.on("session_branch", async (_event, ctx) => {
		try {
			await switchSession(
				rt,
				ctx,
				deps.deliver,
				(message) => pi.logger?.info?.(message),
				"session_branch",
				(message) => pi.logger?.error?.(message),
			);
		} catch (e) {
			rt.errors.push(
				`The session branch could not restore worker supervision: ${e instanceof Error ? e.message : String(e)}`,
			);
			drainErrors();
		}
	});

	pi.on("session_shutdown", async (_event, ctx) => {
		await endSession(rt, ctx, {
			logInfo: (message) => pi.logger?.info?.(message),
			logError: (message) => pi.logger?.error?.(message),
		});
	});

	// A user prompt starts a new request. A worker result does not fire `input`.
	pi.on("input", () => startRequest(rt));

	pi.on("tool_result", drainErrors);

	registerSpawnTool(deps);
	registerStatusTool(deps);
	registerAckTool(deps);
	registerAnswerPermissionTool(deps);
	registerSteerTool(deps);
	registerPeekTool(deps);
	registerResultTool(deps);
	registerResumeTool(deps);
	registerCancelTool(deps);
	registerCleanupTool(deps);
	registerPruneTool(deps);
	registerResolveTool(deps);
	registerReleaseTool(deps);
	registerTakeoverTool(deps);
	registerNoteToWorkerTool(deps);
	registerNotesFromWorkerTool(deps);
	registerFactsTool(deps);
	registerRosterCommand(deps);
}

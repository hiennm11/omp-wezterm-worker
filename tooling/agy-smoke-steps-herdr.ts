/**
 * The steps of the smoke test of the Antigravity CLI backend that run on
 * Herdr.
 *
 * Each step prints one line through the function `report`. The module holds
 * the spawn, the report, the channel, the steering, the note, the resume and
 * the cancel.
 *
 * A step that waits at the trust dialog of the program stops the run. The
 * smoke test never answers that dialog.
 */

import { join } from "node:path";

import { readChannelNotes } from "../extensions/lib/channel-store.ts";
import { readProposedFacts } from "../extensions/lib/facts-store.ts";
import { TRUSTED_CWD } from "./agy-smoke-rules.ts";
import { MCP_BUILTIN, REPORT_TOOL, reportOf, toolCallsOf } from "./agy-smoke-rules-run.ts";
import { spawnIds, waitForConversation, waitForPaneResult, waitForStatus } from "./agy-smoke-runtime.ts";
import {
	observationsOf,
	recordPane,
	rememberSessionDir,
	rememberWorker,
	report,
	reportTextOf,
	type SmokeState,
	sessionDirOf,
	textOf,
} from "./agy-smoke-shared.ts";
import { SPAWN_RESULT, STEP_NAMES, spawnTask } from "./agy-smoke-steps.ts";

/** The file of the temporary repository of the smoke test. */
function baselineFile(state: SmokeState): string {
	return join(state.repo, "baseline.txt");
}

/**
 * Step 1: a spawn starts a worker, and the worker reports SMOKE-OK.
 *
 * The step starts a worker of the Antigravity CLI, and it waits for the
 * report of the worker.
 */
export async function stepSpawnAndReport(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: spawnTask(baselineFile(state), SPAWN_RESULT),
		cwd: TRUSTED_CWD,
		label: "agy-smoke",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(
			state,
			"fail",
			STEP_NAMES.spawnAndReport,
			`the spawn returned no worker id or pane id: ${textOf(spawned).replace(/\n/g, " | ")}`,
		);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	state.firstWorkerId = ids.workerId;

	const pane = await waitForPaneResult(ids.paneId, SPAWN_RESULT);
	if (pane.stopped) {
		state.stoppedAtTrustDialog = true;
		state.trustDialogText = pane.text;
		report(state, "stopped", STEP_NAMES.spawnAndReport, pane.reason);
		return;
	}
	const done = await waitForStatus(state, ids.workerId, SPAWN_RESULT);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.spawnAndReport,
			`the worker did not report ${SPAWN_RESULT}: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	state.firstConversationId = await waitForConversation(sessionDirOf(state, ids.workerId), ids.workerId);
	report(
		state,
		"pass",
		STEP_NAMES.spawnAndReport,
		`the worker ${ids.workerId} started in pane ${ids.paneId} and reported ${SPAWN_RESULT}`,
	);
}

/**
 * Step 2: the client of the program calls the channel tools and the fact
 * tool.
 *
 * The client of the Antigravity CLI calls a tool of the MCP server under
 * the name of the server. The step reads the observations of the run and
 * the files that the tools of the server wrote. A tool that the client
 * never called leaves no file and names no call.
 */
export async function stepChannelTools(state: SmokeState): Promise<void> {
	const workerId = state.firstWorkerId;
	if (!workerId) {
		report(state, "not-run", STEP_NAMES.channelTools, "no worker of the spawn step ran");
		return;
	}
	const sessionDir = sessionDirOf(state, workerId);
	const observations = observationsOf(sessionDir, workerId);
	const reportCalls = toolCallsOf(observations, REPORT_TOOL);
	const builtinCalls = toolCallsOf(observations, MCP_BUILTIN);
	if (reportCalls.length === 0) {
		report(state, "fail", STEP_NAMES.channelTools, "the client of the program called no report tool");
		return;
	}
	if (builtinCalls.length === 0) {
		report(
			state,
			"fail",
			STEP_NAMES.channelTools,
			"the client of the program called no tool of the MCP server",
		);
		return;
	}
	const notes = readChannelNotes(sessionDir, "worker");
	const facts = readProposedFacts(sessionDir);
	const missing: string[] = [];
	if (notes.length === 0) missing.push("wezterm_worker_note_to_main");
	if (facts.length === 0) missing.push("wezterm_worker_propose_fact");
	if (missing.length > 0) {
		report(
			state,
			"fail",
			STEP_NAMES.channelTools,
			`the client of the program called no ${missing.join(", ")}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.channelTools,
		`the client of the program called the report tool ${reportCalls.length} time(s) and the built-in tool of the server ${builtinCalls.length} time(s); ` +
			`the channel holds ${notes.length} note(s) and the facts hold ${facts.length} fact(s)`,
	);
}

/**
 * Step 3: the report of the worker reaches the owner.
 *
 * The report file of the run holds the report. The owner reads the file, so
 * the report reaches the owner through the real code path.
 */
export async function stepReportReachesOwner(state: SmokeState): Promise<void> {
	const workerId = state.firstWorkerId;
	if (!workerId) {
		report(state, "not-run", STEP_NAMES.reportReachesOwner, "no worker of the spawn step ran");
		return;
	}
	const text = reportTextOf(sessionDirOf(state, workerId));
	if (text.length === 0) {
		report(state, "fail", STEP_NAMES.reportReachesOwner, `the run ${workerId} saved no report file`);
		return;
	}
	const line = reportOf(text, workerId);
	if (!line) {
		report(
			state,
			"fail",
			STEP_NAMES.reportReachesOwner,
			`the report file holds no report of the run ${workerId}`,
		);
		return;
	}
	if (line.result !== SPAWN_RESULT) {
		report(
			state,
			"fail",
			STEP_NAMES.reportReachesOwner,
			`the report of the run carries the result ${line.result ?? "none"}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.reportReachesOwner,
		`the report file of the run ${workerId} holds the report with the result ${line.result}`,
	);
}

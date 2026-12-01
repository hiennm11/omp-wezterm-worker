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

import { readFileSync } from "node:fs";
import { join } from "node:path";

import { readChannelNotes } from "../extensions/lib/channel-store.ts";
import { readProposedFacts } from "../extensions/lib/facts-store.ts";
import { herdrPaneText } from "./agy-smoke-machine.ts";
import { MCP_BUILTIN, REPORT_TOOL, reportOf, TRUSTED_CWD, toolCallsOf } from "./agy-smoke-rules.ts";
import {
	paneStateOf,
	spawnIds,
	statusText,
	waitForConversation,
	waitForFinalStatus,
	waitForRestoredConversation,
	waitForStatus,
} from "./agy-smoke-runtime.ts";
import {
	delay,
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
import {
	NOTE_RESULT,
	noteInstruction,
	RESUME_RESULT,
	resumeInstruction,
	SPAWN_RESULT,
	STEER_RESULT,
	STEP_NAMES,
	spawnTask,
	steerInstruction,
	waitTask,
} from "./agy-smoke-steps.ts";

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

/**
 * Step 4: a steering instruction reaches the worker.
 *
 * The instruction goes into the composer of the program. The worker reports
 * STEER-OK.
 */
export async function stepSteer(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-steer",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.steer, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	await delay(10_000);
	const steered = await state.host.call("wezterm_worker_steer", {
		workerId: ids.workerId,
		message: steerInstruction(baselineFile(state), STEER_RESULT),
	});
	const steeredText = textOf(steered);
	if (steered.isError) {
		report(state, "fail", STEP_NAMES.steer, `the steer refused: ${steeredText.replace(/\n/g, " | ")}`);
		return;
	}
	const done = await waitForStatus(state, ids.workerId, STEER_RESULT);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.steer,
			`the steered worker produced no report: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	report(state, "pass", STEP_NAMES.steer, `the worker ${ids.workerId} reported ${STEER_RESULT}`);
}

/**
 * Step 5: a note of the main session reaches the worker.
 *
 * The main session writes a note that holds a marker. The worker reads the
 * notes of the main session and writes a note that repeats the marker. The
 * file of the channel holds the note of the worker, so the round trip is
 * proved. The worker proposes a fact too, and the file of the facts holds
 * it.
 */
export async function stepNote(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-note",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.note, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	const marker = "agy-smoke-note-marker";
	const noted = await state.host.call("wezterm_worker_note_to_worker", {
		workerId: ids.workerId,
		text: `The smoke test writes this note for the worker of the Antigravity CLI. ${marker}`,
	});
	if (noted.isError) {
		report(state, "fail", STEP_NAMES.note, `the note was refused: ${textOf(noted).replace(/\n/g, " | ")}`);
		return;
	}
	await delay(10_000);
	const steered = await state.host.call("wezterm_worker_steer", {
		workerId: ids.workerId,
		message: noteInstruction(baselineFile(state), NOTE_RESULT, marker),
	});
	if (steered.isError) {
		report(state, "fail", STEP_NAMES.note, `the steer refused: ${textOf(steered).replace(/\n/g, " | ")}`);
		return;
	}
	const done = await waitForStatus(state, ids.workerId, NOTE_RESULT);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.note,
			`the worker read no note and reported nothing: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	const sessionDir = sessionDirOf(state, ids.workerId);
	const notes = readChannelNotes(sessionDir, "worker");
	const facts = readProposedFacts(sessionDir);
	const echoed = notes.find((note) => note.text.includes(marker));
	if (!echoed) {
		report(
			state,
			"fail",
			STEP_NAMES.note,
			`the channel of the worker holds no note with the marker ${marker}; it holds ${notes.length} note(s)`,
		);
		return;
	}
	if (facts.length === 0) {
		report(state, "fail", STEP_NAMES.note, "the worker proposed no fact");
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.note,
		`the worker ${ids.workerId} reported ${NOTE_RESULT}; its note holds the marker ${marker}; it proposed the fact ${facts[0].key}`,
	);
}

/**
 * Step 6: a finished worker resumes with the flag --conversation.
 *
 * The resume starts the program with the conversation of the source run.
 * The worker reports RESUME-OK.
 */
export async function stepResume(state: SmokeState): Promise<void> {
	const workerId = state.firstWorkerId;
	if (!workerId) {
		report(state, "not-run", STEP_NAMES.resume, "no worker of the spawn step ran");
		return;
	}
	const conversationId = state.firstConversationId;
	if (!conversationId) {
		report(state, "not-run", STEP_NAMES.resume, "the run named no conversation of the program");
		return;
	}
	const ended = await waitForFinalStatus(state, workerId);
	if (!ended.found) {
		report(state, "fail", STEP_NAMES.resume, `the worker ${workerId} did not end before the resume`);
		return;
	}
	await delay(3000);
	const resumed = await state.host.call("wezterm_worker_resume", {
		workerId,
		message: resumeInstruction(baselineFile(state), RESUME_RESULT),
	});
	const ids = spawnIds(resumed);
	if (!ids.workerId) {
		report(state, "fail", STEP_NAMES.resume, `the resume returned no worker id: ${textOf(resumed)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	/* A resumed run shares the session directory of its source run. The
	   details of the resume hold no session directory, so the step takes
	   the directory of the source run. */
	rememberSessionDir(state, ids.workerId, sessionDirOf(state, workerId));
	const done = await waitForStatus(state, ids.workerId, RESUME_RESULT);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.resume,
			`the resumed worker produced no report: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	const restored = await waitForRestoredConversation(
		sessionDirOf(state, ids.workerId),
		ids.workerId,
		conversationId,
	);
	if (!restored) {
		report(
			state,
			"fail",
			STEP_NAMES.resume,
			`no hook of the resumed session named the conversation ${conversationId}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.resume,
		`the worker ${workerId} resumed as ${ids.workerId}, the session named the conversation ${conversationId} and the worker reported ${RESUME_RESULT}`,
	);
}

/**
 * Step 7: a cancel ends the worker and its pane.
 *
 * The step starts a worker, cancels it, and proves that the pane of the
 * worker is gone and that the panes of the user survive.
 */
export async function stepCancel(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-cancel",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.cancel, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	await delay(10_000);
	const cancelled = await state.host.call("wezterm_worker_cancel", { workerId: ids.workerId });
	const cancelText = textOf(cancelled);
	const deadline = Date.now() + 60_000;
	let paneGone = false;
	while (Date.now() < deadline) {
		if ((await paneStateOf("herdr", ids.paneId)) === "gone") {
			paneGone = true;
			break;
		}
		await delay(1000);
	}
	if (!cancelText.includes("cancelled")) {
		report(
			state,
			"fail",
			STEP_NAMES.cancel,
			`the cancel did not confirm the stop: ${cancelText.replace(/\n/g, " | ")}`,
		);
		return;
	}
	if (!paneGone) {
		report(state, "fail", STEP_NAMES.cancel, `the pane ${ids.paneId} of the cancelled worker is still open`);
		return;
	}
	const status = await statusText(state, ids.workerId);
	if (!status.includes("CANCELLED")) {
		report(
			state,
			"fail",
			STEP_NAMES.cancel,
			`the status of the worker names no cancelled run: ${status.replace(/\n/g, " | ")}`,
		);
		return;
	}
	report(state, "pass", STEP_NAMES.cancel, `the cancel of ${ids.workerId} closed the pane ${ids.paneId}`);
}

/**
 * Step 8: the trust dialog of the program stays untouched.
 *
 * The step reads the settings file of the user. The trusted workspaces of
 * the user must not name the folder of the fixture of the smoke test,
 * because the smoke test never answers the trust dialog.
 */
export async function stepTrustDialog(state: SmokeState): Promise<void> {
	const file = join(process.env.USERPROFILE ?? "", ".gemini", "antigravity-cli", "settings.json");
	let text: string;
	try {
		text = readFileSync(file, "utf8");
	} catch {
		report(state, "not-run", STEP_NAMES.trustDialog, `the settings file ${file} cannot be read`);
		return;
	}
	const parsed = JSON.parse(text) as { trustedWorkspaces?: unknown };
	const trusted = Array.isArray(parsed.trustedWorkspaces) ? parsed.trustedWorkspaces : [];
	const fixture = state.fixture.toLowerCase();
	const gained = trusted.filter(
		(entry): entry is string => typeof entry === "string" && entry.toLowerCase().includes(fixture),
	);
	if (gained.length > 0) {
		report(
			state,
			"fail",
			STEP_NAMES.trustDialog,
			`the trusted workspaces of the user name the fixture of the smoke test: ${gained.join(", ")}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.trustDialog,
		`the trusted workspaces of the user hold ${trusted.length} folder(s), and none of them names the fixture of the smoke test`,
	);
}

/** The result of a wait for the report of a worker. */
interface PaneWait {
	/** True when the step must stop the run. */
	stopped: boolean;
	/** The text of the pane at the end of the wait. */
	text: string;
	/** The reason that the step stopped. */
	reason: string;
}

/**
 * Wait for the text of a pane, and stop at the trust dialog.
 *
 * The function never sends a key. A pane that waits at the trust dialog
 * stops the step, because the person answers that dialog.
 */
async function waitForPaneResult(paneId: string, needle: string): Promise<PaneWait> {
	const deadline = Date.now() + 120_000;
	let text = await herdrPaneText(paneId);
	while (Date.now() < deadline) {
		if (text.includes("Do you trust the contents of this project?")) {
			return {
				stopped: true,
				text,
				reason: "the pane waits at the trust dialog of the program, and the smoke test never answers it",
			};
		}
		if (text.includes(needle)) return { stopped: false, text, reason: "" };
		await delay(2000);
		text = await herdrPaneText(paneId);
	}
	return { stopped: false, text, reason: "" };
}

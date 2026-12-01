/**
 * The steps of the smoke test of the Antigravity CLI backend that run on
 * WezTerm.
 *
 * Each step prints one line through the function `report`. The module holds
 * the spawn, the steering, the note, the resume and the cancel on the second
 * runtime of ADR 0027.
 *
 * A step that cannot run reports the step as not run. The smoke test never
 * hides a step that it did not run.
 */

import { weztermPaneText } from "./agy-smoke-machine.ts";
import { TRUSTED_CWD } from "./agy-smoke-rules.ts";
import {
	paneStateOf,
	spawnIds,
	waitForConversation,
	waitForFinalStatus,
	waitForRestoredConversation,
	waitForStatus,
} from "./agy-smoke-runtime.ts";
import {
	delay,
	recordPane,
	rememberSessionDir,
	rememberWorker,
	report,
	type SmokeState,
	sessionDirOf,
	textOf,
} from "./agy-smoke-shared.ts";
import {
	STEER_RESULT,
	STEP_NAMES,
	spawnTask,
	steerInstruction,
	WEZTERM_RESULT,
	waitTask,
} from "./agy-smoke-steps.ts";

/** The file of the temporary repository of the smoke test. */
function baselineFile(state: SmokeState): string {
	return `${state.repo}\\baseline.txt`;
}

/**
 * The spawn on WezTerm.
 *
 * The step starts a worker of the Antigravity CLI in a pane of WezTerm.
 * The task travels in the argv of the program, as ADR 0033 says.
 */
export async function stepWeztermSpawn(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: spawnTask(baselineFile(state), WEZTERM_RESULT),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-wezterm",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermSpawn,
			`the spawn returned no worker id or pane id: ${textOf(spawned).replace(/\n/g, " | ")}`,
		);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	state.firstWorkerId = ids.workerId;
	const sessionDir = sessionDirOf(state, ids.workerId);
	const done = await waitForStatus(state, ids.workerId, WEZTERM_RESULT, 300_000);
	/* The extension writes the bridge log of the run when the run ends, so
	   the conversation of the run is known only after the end. */
	state.firstConversationId = await waitForConversation(sessionDir, ids.workerId);
	if (!done.found) {
		const pane = await weztermPaneText(ids.paneId);
		report(
			state,
			"fail",
			STEP_NAMES.weztermSpawn,
			`the worker did not report ${WEZTERM_RESULT}: ${done.text.replace(/\n/g, " | ")}; the pane held ${pane.replace(/\n/g, " | ").slice(0, 300)}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.weztermSpawn,
		`the worker ${ids.workerId} started in pane ${ids.paneId} and reported ${WEZTERM_RESULT}`,
	);
}

/**
 * The steering instruction on WezTerm.
 *
 * The instruction goes into the composer of the program. The worker reports
 * STEER-OK.
 */
export async function stepWeztermSteer(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-wezterm-steer",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.weztermSteer, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	await delay(10_000);
	const steered = await state.host.call("wezterm_worker_steer", {
		workerId: ids.workerId,
		message: steerInstruction(baselineFile(state), STEER_RESULT),
	});
	if (steered.isError) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermSteer,
			`the steer refused: ${textOf(steered).replace(/\n/g, " | ")}`,
		);
		return;
	}
	const done = await waitForStatus(state, ids.workerId, STEER_RESULT, 300_000);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermSteer,
			`the steered worker produced no report: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	report(state, "pass", STEP_NAMES.weztermSteer, `the worker ${ids.workerId} reported ${STEER_RESULT}`);
}

/**
 * The note of the main session on WezTerm.
 *
 * The main session writes a note. The worker reads the notes of the main
 * session and reports the result.
 */
export async function stepWeztermNote(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-wezterm-note",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.weztermNote, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	const noted = await state.host.call("wezterm_worker_note_to_worker", {
		workerId: ids.workerId,
		text: "The smoke test writes this note for the worker of the Antigravity CLI on WezTerm.",
	});
	if (noted.isError) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermNote,
			`the note was refused: ${textOf(noted).replace(/\n/g, " | ")}`,
		);
		return;
	}
	await delay(10_000);
	const steered = await state.host.call("wezterm_worker_steer", {
		workerId: ids.workerId,
		message: steerInstruction(baselineFile(state), STEER_RESULT),
	});
	if (steered.isError) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermNote,
			`the steer refused: ${textOf(steered).replace(/\n/g, " | ")}`,
		);
		return;
	}
	const done = await waitForStatus(state, ids.workerId, STEER_RESULT, 300_000);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermNote,
			`the worker read no note and reported nothing: ${done.text.replace(/\n/g, " | ")}`,
		);
		return;
	}
	report(state, "pass", STEP_NAMES.weztermNote, `the worker ${ids.workerId} reported ${STEER_RESULT}`);
}

/**
 * The resume on WezTerm.
 *
 * The resume starts the program with the conversation of the source run.
 * The worker reports WEZTERM-RESUME-OK.
 */
export async function stepWeztermResume(state: SmokeState): Promise<void> {
	const workerId = state.firstWorkerId;
	if (!workerId) {
		report(state, "not-run", STEP_NAMES.weztermResume, "no worker of the spawn step ran");
		return;
	}
	const conversationId = state.firstConversationId;
	if (!conversationId) {
		report(state, "not-run", STEP_NAMES.weztermResume, "the run named no conversation of the program");
		return;
	}
	const ended = await waitForFinalStatus(state, workerId);
	if (!ended.found) {
		report(state, "fail", STEP_NAMES.weztermResume, `the worker ${workerId} did not end before the resume`);
		return;
	}
	await delay(3000);
	/* The resume sends no message on WezTerm. The launch of WezTerm returns
	   as soon as the pane exists, so the composer of the program holds no
	   text yet. The proof of a resume without a message is the conversation
	   that the resumed session named, as ADR 0038 says. */
	const resumed = await state.host.call("wezterm_worker_resume", {
		workerId,
	});
	const ids = spawnIds(resumed);
	if (!ids.workerId) {
		report(state, "fail", STEP_NAMES.weztermResume, `the resume returned no worker id: ${textOf(resumed)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	/* A resumed run shares the session directory of its source run. The
	   details of the resume hold no session directory, so the step takes
	   the directory of the source run. */
	rememberSessionDir(state, ids.workerId, sessionDirOf(state, workerId));
	const done = await waitForStatus(state, ids.workerId, "COMPLETED", 300_000);
	if (!done.found) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermResume,
			`the resumed worker did not end: ${done.text.replace(/\n/g, " | ")}`,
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
			STEP_NAMES.weztermResume,
			`the hook of the resumed session named no conversation ${conversationId}`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.weztermResume,
		`the worker ${workerId} resumed as ${ids.workerId}, the session named the conversation ${conversationId}`,
	);
}

/**
 * The cancel on WezTerm.
 *
 * The step starts a worker, cancels it, and proves that the pane of the
 * worker is gone.
 */
export async function stepWeztermCancel(state: SmokeState): Promise<void> {
	const spawned = await state.host.call("wezterm_spawn_worker", {
		task: waitTask(),
		cwd: TRUSTED_CWD,
		label: "agy-smoke-wezterm-cancel",
		backend: "agy",
		placement: "tab",
	});
	const ids = spawnIds(spawned);
	if (!ids.workerId || ids.paneId === null) {
		report(state, "fail", STEP_NAMES.weztermCancel, `the spawn returned no worker id: ${textOf(spawned)}`);
		return;
	}
	recordPane(state, ids.paneId);
	rememberWorker(state, ids.workerId);
	if (ids.sessionDir) rememberSessionDir(state, ids.workerId, ids.sessionDir);
	await delay(10_000);
	const cancelled = await state.host.call("wezterm_worker_cancel", { workerId: ids.workerId });
	const cancelText = textOf(cancelled);
	const deadline = Date.now() + 60_000;
	let paneGone = false;
	while (Date.now() < deadline) {
		if ((await paneStateOf("wezterm", ids.paneId)) === "gone") {
			paneGone = true;
			break;
		}
		await delay(1000);
	}
	if (!cancelText.includes("cancelled")) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermCancel,
			`the cancel did not confirm the stop: ${cancelText.replace(/\n/g, " | ")}`,
		);
		return;
	}
	if (!paneGone) {
		report(
			state,
			"fail",
			STEP_NAMES.weztermCancel,
			`the pane ${ids.paneId} of the cancelled worker is still open`,
		);
		return;
	}
	report(
		state,
		"pass",
		STEP_NAMES.weztermCancel,
		`the cancel of ${ids.workerId} closed the pane ${ids.paneId}`,
	);
}

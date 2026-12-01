/**
 * The names of the checks of the smoke test of the Antigravity CLI backend.
 *
 * The module holds the name of every check and the text of the task that
 * the smoke test gives to a worker.
 */

/** The name of the check that a step proves. */
export const STEP_NAMES = {
	spawnAndReport:
		"an Antigravity spawn starts a worker, and the worker calls the report tool and reports SMOKE-OK",
	channelTools: "the client of the program calls the channel tools and the fact tool",
	reportReachesOwner: "the report of the worker reaches the owner through the report file of the run",
	steer: "a steering instruction reaches the worker, and the worker reports STEER-OK",
	note: "a note of the main session reaches the worker, and the worker reads it",
	resume: "a finished worker resumes with the flag --conversation and reports RESUME-OK",
	cancel: "a cancel ends the worker and its pane, and spares the panes of the user",
	trustDialog: "the trust dialog of the program stays untouched",
	homeUnchanged: "the home folder of the Antigravity CLI keeps its hash",
	fixtureRemoved: "the cleanup removes the fixture of the smoke test and keeps every other folder",
	weztermSpawn: "an Antigravity spawn on WezTerm starts a worker, and the worker reports WEZTERM-OK",
	weztermSteer: "a steering instruction reaches the worker on WezTerm",
	weztermNote: "a note of the main session reaches the worker on WezTerm",
	weztermResume: "a finished worker resumes on WezTerm and reports WEZTERM-RESUME-OK",
	weztermCancel: "a cancel ends the worker on WezTerm and spares the panes of the user",
} as const;

/** The word that the worker of the spawn step reports. */
export const SPAWN_RESULT = "SMOKE-OK";

/** The word that the worker of the steer step reports. */
export const STEER_RESULT = "STEER-OK";

/** The word that the worker of the resume step reports. */
export const RESUME_RESULT = "RESUME-OK";

/** The word that the worker of the note step reports. */
export const NOTE_RESULT = "NOTE-OK";

/** The word that the worker of the WezTerm step reports. */
export const WEZTERM_RESULT = "WEZTERM-OK";

/** The word that the worker of the WezTerm resume step reports. */
export const WEZTERM_RESUME_RESULT = "WEZTERM-RESUME-OK";

/**
 * The task of the spawn step.
 *
 * The task names every tool that the worker must call, because the client
 * of the Antigravity CLI calls a tool of the MCP server under a name that
 * carries the name of the server. The tools of the server are lazy, so the
 * model sees them only in the second turn. The task names them, so the
 * model calls them.
 */
export function spawnTask(file: string, result: string): string {
	return [
		"# Target",
		`Read the file ${file}.`,
		"Call the tool whose name ends with wezterm_worker_report.",
		"Call the tool whose name ends with wezterm_worker_note_to_main.",
		"Call the tool whose name ends with wezterm_worker_notes_from_main.",
		"Call the tool whose name ends with wezterm_worker_propose_fact.",
		"# Acceptance",
		`Call the tool wezterm_worker_report with the state completed and the result ${result}.`,
		"Call the tool wezterm_worker_note_to_main with a short text about the task.",
		"Call the tool wezterm_worker_notes_from_main with the number 0.",
		"Call the tool wezterm_worker_propose_fact with a key and a short text.",
	].join("\n");
}

/**
 * The task of the steer step.
 *
 * The task waits for a follow-up instruction and reports nothing yet.
 */
export function waitTask(): string {
	return [
		"# Target",
		"Wait for a follow-up instruction. Do not report anything yet.",
		"# Acceptance",
		"Wait for the follow-up instruction of the owner.",
	].join("\n");
}

/**
 * The instruction of the steer step.
 *
 * The instruction names the tool that the worker must call.
 */
export function steerInstruction(file: string, result: string): string {
	return [
		`Read the file ${file}.`,
		"Call the tool whose name ends with wezterm_worker_report.",
		`Call the tool wezterm_worker_report with the state completed and the result ${result}.`,
	].join("\n");
}

/**
 * The instruction of the note step.
 *
 * The instruction asks the worker to read the notes of the main session, to
 * write a note of its own that repeats the text of that note, to propose a
 * fact and to report the result.
 *
 * The note of the worker repeats the marker, so the file of the channel
 * proves that the worker read the channel of the main session.
 */
export function noteInstruction(file: string, result: string, marker: string): string {
	return [
		`Read the file ${file}.`,
		"Call the tool whose name ends with wezterm_worker_notes_from_main.",
		"Call the tool wezterm_worker_notes_from_main with the number 0.",
		"Call the tool whose name ends with wezterm_worker_note_to_main.",
		`Call the tool wezterm_worker_note_to_main with the text ${marker}.`,
		"Call the tool whose name ends with wezterm_worker_propose_fact.",
		"Call the tool wezterm_worker_propose_fact with the key agy-smoke and a short text.",
		"Call the tool whose name ends with wezterm_worker_report.",
		`Call the tool wezterm_worker_report with the state completed and the result ${result}.`,
	].join("\n");
}

/**
 * The instruction of the resume step.
 *
 * The instruction names the tool that the worker must call.
 */
export function resumeInstruction(file: string, result: string): string {
	return [
		`Read the file ${file} again.`,
		"Call the tool whose name ends with wezterm_worker_report.",
		`Call the tool wezterm_worker_report with the state completed and the result ${result}.`,
	].join("\n");
}

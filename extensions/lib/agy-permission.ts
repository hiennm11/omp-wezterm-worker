/**
 * The permission box of a worker of the Antigravity CLI.
 *
 * The program shows a box when a shell command of a worker needs a
 * permission. The box holds the line "Requesting permission for:", the
 * command, the question "Run this command?" and four numbered items.
 *
 * The extension finds the box in the text of the pane. The text of a pane
 * proves nothing about a permission request, so the module only reads the
 * command of the box. The orchestrator answers the box. The extension never
 * sends a key into the pane of a box.
 */

/** The line that the box holds before the command. */
export const PERMISSION_BOX_HEADER = "Requesting permission for:";

/** The question that the box holds after the command. */
export const PERMISSION_BOX_QUESTION = "Run this command?";

/**
 * The indent that the program puts before the command of the box.
 *
 * The pane cuts a long command at the column of the pane. The rest of the
 * cut command starts at column 0, so the indent tells the two apart.
 */
export const COMMAND_INDENT = "   ";

/** The state of a worker that waits for a permission. */
export const PERMISSION_WAIT_STATE = "waits for a permission";

/**
 * The command of the box in a pane, or null when the pane holds no box.
 *
 * The function needs the line "Requesting permission for:" and the question
 * "Run this command?". The lines between them hold the command.
 *
 * The pane cuts a long command at the column of the pane. It does not cut at
 * a space, so a cut line continues the word before it. The first line of
 * the command starts with three spaces. A continuation line starts at
 * column 0. The function joins a continuation line with no space, so the
 * word before the cut stays one word. A line that starts with the three
 * spaces starts a new part of the command, so the function joins it with a
 * space.
 *
 * A pane without both lines holds no box, so the function returns null.
 */
export function permissionBoxCommand(paneText: string): string | null {
	const lines = paneText.split("\n");
	const header = lines.findIndex((line) => line.trim() === PERMISSION_BOX_HEADER);
	if (header < 0) return null;
	const question = lines.findIndex(
		(line, index) => index > header && line.trim() === PERMISSION_BOX_QUESTION,
	);
	if (question < 0) return null;
	const command = joinCommandLines(lines.slice(header + 1, question));
	return command.length > 0 ? command : null;
}

/**
 * The command of the lines of a box.
 *
 * The first line of the command starts with the three spaces of the program.
 * Every other line that starts with the three spaces starts a new part of
 * the command, so it follows a space. A line that starts at column 0 is the
 * rest of a command that the pane cut, so it follows the line before it
 * with no space.
 */
function joinCommandLines(lines: readonly string[]): string {
	let command = "";
	let started = false;
	for (const line of lines) {
		if (line.trim().length === 0) continue;
		if (!started) {
			command = line.trim();
			started = true;
			continue;
		}
		if (line.startsWith(COMMAND_INDENT)) command += ` ${line.trim()}`;
		else command += line.trim();
	}
	return command;
}

/**
 * The decision about the box of a worker.
 *
 * The command is the command of the last box that the extension found. A
 * poll that finds the same command sends no notice. A poll that finds
 * another command sends one notice, because the program asks again for each
 * new form of a command.
 */
export interface AgyPermissionDecision {
	/** The command of the box that the pane holds, or null. */
	command: string | null;
	/** True when the poll found a box that the last poll did not find. */
	notice: boolean;
}

/**
 * Decide what a poll of the pane of a worker means.
 *
 * The function is a pure function of the last command and the command of the
 * pane, so a test can check it without a pane.
 */
export function agyPermissionDecision(
	lastCommand: string | null,
	command: string | null,
): AgyPermissionDecision {
	if (command === null) return { command: null, notice: false };
	return { command, notice: command !== lastCommand };
}

/**
 * The evidence id of the box of one command.
 *
 * The id names the command, so a poll that finds the same box creates no
 * second event, and a poll that finds another command creates a new one.
 */
export function agyPermissionEvidenceId(command: string): string {
	return `permission-box-${command}`;
}

/** The permission that a worker waits for. */
export interface PermissionState {
	/** The state of the worker. */
	state: string;
	/** The command of the box that the pane holds. */
	command: string;
}

/**
 * The permission that a worker waits for, or null when it waits for none.
 *
 * A worker of the Antigravity CLI waits for a permission while its pane
 * holds the box. A worker of another backend waits for no permission.
 */
export function permissionStateOf(
	state: { permissionCommand: string | null } | null | undefined,
): PermissionState | null {
	if (!state || state.permissionCommand === null) return null;
	return { state: PERMISSION_WAIT_STATE, command: state.permissionCommand };
}

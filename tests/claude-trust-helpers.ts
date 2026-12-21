/**
 * The helper that plays the person at the trust dialog of Claude Code.
 *
 * A Claude Code session in a new folder waits at the trust dialog, and the
 * extension never answers it (ADR 0010). A test that starts a real Claude
 * worker must answer it, as the person does. The spawn call returns only
 * after Herdr saw the agent ready, so the answer must come while the spawn
 * call still runs.
 *
 * The helper reads the panes through Herdr. It moves the cursor to the trust
 * row and confirms it. Each step reads the pane first, so a key that the
 * dialog dropped is sent again on the next read.
 */

import { execFileSync } from "node:child_process";

import { currentPanes } from "./harness.ts";

/**
 * The rows of the dialogs that accept a folder.
 *
 * Claude Code shows two dialogs. The first one names the working directory.
 * The second one names the directory of `--add-dir`.
 */
const TRUST_ROWS = ["Yes, I trust this folder", "Yes, I trust this repository", "Yes, add it"];

/**
 * The marks that the dialogs put before the row under the cursor.
 *
 * Claude Code uses the mark `❯`. The Antigravity CLI uses the mark `>`.
 * The mark of the Antigravity CLI starts the row, so a reader must look at
 * the start of the row and not at the whole line.
 */
const CURSOR_MARKS = ["❯", ">"];

/** The wait between two reads of the panes. */
const POLL_MS = 500;

/** The text of a pane, or an empty text when Herdr cannot read it. */
function paneText(paneId: string): string {
	try {
		return execFileSync("herdr", ["pane", "read", paneId, "--source", "visible"], {
			encoding: "utf8",
			windowsHide: true,
		});
	} catch {
		return "";
	}
}

/** Press one key in a pane. A pane that is gone is not an error. */
function pressKey(paneId: string, key: string): void {
	try {
		execFileSync("herdr", ["pane", "send-keys", paneId, key], { stdio: "ignore", windowsHide: true });
	} catch {
		/* the pane may already be gone */
	}
}

/**
 * True when the row carries the mark of the cursor.
 *
 * The mark of Claude Code sits anywhere in the row. The mark of the
 * Antigravity CLI sits at the start of the row, so the reader looks there.
 */
function isMarked(row: string): boolean {
	const trimmed = row.trimStart();
	return CURSOR_MARKS.some((mark) => trimmed.startsWith(mark));
}

/**
 * The next key that moves a dialog toward the accept row, or null when the
 * text shows no trust dialog.
 *
 * The text can hold both dialogs. The last accept row belongs to the dialog that waits.
 */
export function nextTrustKey(text: string): "down" | "enter" | null {
	const lines = text.split("\n");
	const accept = lines.findLastIndex((row) => TRUST_ROWS.some((trust) => row.includes(trust)));
	if (accept < 0) return null;
	const marked = lines.findLastIndex((row, index) => index <= accept && isMarked(row));
	if (marked < 0) return null;
	return marked === accept ? "enter" : "down";
}

/**
 * Answer the trust dialog of every pane that shows it, until the returned
 * function runs.
 */
export function answerTrustDialogs(): () => void {
	/* A real timer is needed here. The dialog appears when Claude Code
	   starts, and no event of the test host announces it. */
	const timer = setInterval(() => {
		for (const paneId of currentPanes()) {
			const key = nextTrustKey(paneText(paneId));
			if (key !== null) pressKey(paneId, key);
		}
	}, POLL_MS);
	return () => clearInterval(timer);
}

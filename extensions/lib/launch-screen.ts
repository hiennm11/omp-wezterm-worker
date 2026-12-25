/**
 * The last screen of a pane whose launch found no proof of the delivery.
 *
 * The launch closes that pane, and the screen goes with it. The screen goes
 * into a file and never into the error of the launch. The backends search the
 * error for the marks of a startup block, and a screen can hold such a mark.
 */

import { writeFileSync } from "node:fs";
import { join } from "node:path";

/** How many lines of the pane the file keeps. */
export const LAUNCH_SCREEN_LINES = 200;

/**
 * Keep the screen in the session directory of the worker.
 *
 * Returns the sentence that the error of the launch gets. The sentence is
 * empty when the screen is empty or when the write fails, because the file
 * must not change the result of the launch.
 */
export function saveLaunchScreen(sessionDir: string, screen: string): string {
	const rows = screen.split("\n").filter((row) => row.trim());
	if (rows.length === 0) return "";
	const file = join(sessionDir, "launch-screen.txt");
	try {
		writeFileSync(file, rows.slice(-LAUNCH_SCREEN_LINES).join("\n"), "utf8");
	} catch {
		return "";
	}
	return ` The last screen of the pane is in the file ${file}.`;
}

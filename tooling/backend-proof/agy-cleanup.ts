/**
 * The cleanup of the fixture of the Antigravity CLI proof.
 *
 * The proof builds its fixture in a new folder under the temporary folder of
 * the machine. The cleanup removes that folder after the run. The cleanup
 * removes only a folder of the proof, and only when the name of the folder
 * matches the prefix of the proof and the folder sits under the temporary
 * folder.
 */

import { existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, resolve, sep } from "node:path";

/** The prefix of the name of the folder of the fixture. */
export const FIXTURE_PREFIX = "proof-agy-";

/**
 * Check that the cleanup may remove a folder.
 *
 * The function accepts a folder only when the name of the folder starts with
 * the prefix of the proof and the folder sits under the temporary folder of
 * the machine. Every other folder stays.
 */
export function mayRemove(folder: string): boolean {
	if (!basename(folder).startsWith(FIXTURE_PREFIX)) return false;
	const temp = resolve(tmpdir());
	const target = resolve(folder);
	return target.startsWith(temp + sep);
}

/**
 * Remove the folder of the fixture of the proof.
 *
 * The function removes the folder only when the check accepts it. It returns
 * the text that names the folder that it removed, or null when it kept the
 * folder.
 */
export function removeFixture(folder: string): string | null {
	if (!mayRemove(folder)) return null;
	if (!existsSync(folder)) return null;
	rmSync(folder, { recursive: true, force: true });
	return folder;
}

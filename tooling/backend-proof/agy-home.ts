/**
 * The home folder of Antigravity CLI.
 *
 * The helpers read the files of the native program. They never write into
 * that folder. The proof reads the trust store of the native program before
 * the run and after the run.
 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The folder of the configuration of Antigravity CLI. */
export function geminiConfigDir(): string {
	return join(homedir(), ".gemini", "config");
}

/** The file that holds the trust of the workspaces. */
export function agySettingsFile(): string {
	return join(homedir(), ".gemini", "antigravity-cli", "settings.json");
}

/** The files that the proof must not change. */
export function protectedFiles(): string[] {
	return [join(geminiConfigDir(), "hooks.json"), agySettingsFile()];
}

/**
 * The hash of a file, or the text `missing` when the file is absent.
 *
 * The function reads the file and never writes into it.
 */
export function hashOfFile(file: string): string {
	try {
		return createHash("sha256").update(readFileSync(file)).digest("hex");
	} catch {
		return "missing";
	}
}

/** The hashes of the protected files, keyed by the path of the file. */
export function protectedHashes(): Record<string, string> {
	const hashes: Record<string, string> = {};
	for (const file of protectedFiles()) {
		hashes[file] = hashOfFile(file);
	}
	return hashes;
}

/**
 * The files whose hash changed.
 *
 * The function compares two sets of hashes. A file that appears in only one
 * set has a changed hash.
 */
export function changedFiles(
	before: Record<string, string>,
	after: Record<string, string>,
): string[] {
	const changed: string[] = [];
	for (const file of Object.keys(before)) {
		if (before[file] !== after[file]) changed.push(file);
	}
	for (const file of Object.keys(after)) {
		if (!(file in before)) changed.push(file);
	}
	return changed.sort();
}

/**
 * The home folder of the Antigravity CLI.
 *
 * The helpers read the folder `~/.gemini/config` and the file
 * `~/.gemini/antigravity-cli/settings.json`. They never write into that
 * folder. The smoke test runs the real Antigravity CLI program, and that
 * program writes its own files into that folder.
 *
 * The hash of the folder covers every file of the folder and the name of
 * every file, so a change of any file shows up.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, relative } from "node:path";

import type { GeminiHomeHashes } from "./agy-smoke-rules.ts";

/** The folder that holds the configuration of the Antigravity CLI. */
export function geminiConfigFolder(): string {
	return join(homedir(), ".gemini", "config");
}

/** The file that holds the settings of the Antigravity CLI. */
export function geminiSettingsFile(): string {
	return join(homedir(), ".gemini", "antigravity-cli", "settings.json");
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

/**
 * The hash of a folder and of every file below it.
 *
 * The function lists the folder and reads every file. A folder that cannot
 * be read gives the text `missing`. The names of the files take part in the
 * hash, so a new file changes it.
 */
export function hashOfDirectory(folder: string): string {
	const hash = createHash("sha256");
	const files = listFilesOf(folder);
	if (files === null) return "missing";
	for (const file of files) {
		hash.update(relative(folder, file).toLowerCase());
		try {
			hash.update(readFileSync(file));
		} catch {
			hash.update("unreadable");
		}
	}
	return hash.digest("hex");
}

/**
 * Every file below a folder, in a stable order.
 *
 * The function gives null when the folder cannot be read.
 */
function listFilesOf(folder: string): string[] | null {
	let names: string[];
	try {
		names = readdirSync(folder).sort();
	} catch {
		return null;
	}
	const found: string[] = [];
	for (const name of names) {
		const path = join(folder, name);
		let isDirectory = false;
		try {
			isDirectory = statSync(path).isDirectory();
		} catch {
			continue;
		}
		if (!isDirectory) {
			found.push(path);
			continue;
		}
		const below = listFilesOf(path);
		if (below === null) continue;
		found.push(...below);
	}
	return found;
}

/**
 * The two hashes of the home folder of the Antigravity CLI.
 *
 * The function reads the folder `~/.gemini/config` and the file
 * `~/.gemini/antigravity-cli/settings.json`. It never writes into them.
 */
export function geminiHomeHashes(): GeminiHomeHashes {
	return {
		configHash: hashOfDirectory(geminiConfigFolder()),
		settingsHash: hashOfFile(geminiSettingsFile()),
	};
}

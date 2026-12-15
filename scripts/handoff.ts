/**
 * CLI script that generates a handoff note for a successor session.
 *
 * Reads the lifecycle database in read-only mode, writes the note to
 * `<stateDir>/handoff/<sessionId>.md`, prints the note and the commands to
 * start a successor session. Never opens a pane and never calls herdr.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { loadConfig } from "../extensions/lib/config.ts";
import { renderHandoffNote } from "../extensions/lib/handoff-note.ts";
import { collectHandoffData } from "../extensions/lib/handoff-source.ts";

export interface HandoffCliArgs {
	sessionId?: string;
	sessionsDir?: string;
	stateDir?: string;
	cwd?: string;
}

export interface HandoffCliIo {
	now?: number;
	rulesFile?: string;
	stdout?: (line: string) => void;
	stderr?: (line: string) => void;
}

export function parseHandoffArgs(argv: string[]): HandoffCliArgs {
	const parsed: HandoffCliArgs = {};
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--session" || arg === "--sessions-dir" || arg === "--state-dir" || arg === "--cwd") {
			const value = argv[i + 1];
			if (!value || value.startsWith("--")) {
				throw new Error(`Missing value for ${arg}.`);
			}
			if (arg === "--session") parsed.sessionId = value;
			if (arg === "--sessions-dir") parsed.sessionsDir = value;
			if (arg === "--state-dir") parsed.stateDir = value;
			if (arg === "--cwd") parsed.cwd = value;
			i += 1;
		} else {
			throw new Error(`Unknown argument: ${arg}`);
		}
	}
	return parsed;
}

export function runHandoff(argv: string[], io: HandoffCliIo = {}): number {
	const out = io.stdout ?? ((line: string) => console.log(line));
	const err = io.stderr ?? ((line: string) => console.error(line));
	const now = io.now ?? Date.now();
	try {
		const args = parseHandoffArgs(argv);
		const stateDir = args.stateDir ?? loadConfig().stateDir;
		const data = collectHandoffData({
			stateDir,
			sessionsDir: args.sessionsDir,
			sessionId: args.sessionId,
			cwd: args.cwd,
			rulesFile: io.rulesFile,
			now,
		});
		const note = renderHandoffNote(data, now);
		const outPath = join(stateDir, "handoff", `${data.sessionId}.md`);
		mkdirSync(dirname(outPath), { recursive: true });
		writeFileSync(outPath, note, "utf8");

		out(note);
		out(outPath);
		out(`agy -i "Read ${outPath} and continue as the successor session"`);
		out(`claude "Read ${outPath} and continue as the successor session"`);
		return 0;
	} catch (error) {
		err(error instanceof Error ? error.message : String(error));
		return 1;
	}
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
	process.exit(runHandoff(process.argv.slice(2)));
}

/**
 * The helpers of the test that reproduces issue 263.
 *
 * Issue 263 reports a resume that reported success, while the pane held the
 * message in its composer. The source run had a long transcript. The resumed
 * process started once more, and the memory plugin wrote its entry at the
 * start of that session. The composer never submitted the message.
 *
 * The helper therefore writes a long transcript for the source run. The fake
 * of Herdr appends only the entry of the memory plugin, when the message
 * arrives. The transcript grows, and the message never reaches it.
 */

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { type HerdrFake, herdrFake } from "./herdr-fake.ts";

/** The name of the transcript of a worker. */
const TRANSCRIPT = "session.jsonl";

/**
 * Write the transcript of a source run with many turns.
 *
 * A real source run of issue 263 held 376 turns and 1317 lines. The length
 * does not matter for the defect, but the test uses a long transcript, so
 * the proof of the size cannot pass because of a small file.
 */
export function writeLongSourceTranscript(sessionDir: string, turns: number): void {
	mkdirSync(sessionDir, { recursive: true });
	const lines: string[] = [];
	for (let turn = 0; turn < turns; turn++) {
		lines.push(
			JSON.stringify({
				type: "message",
				message: { role: "user", content: [{ type: "text", text: `task ${turn}` }] },
			}),
		);
		lines.push(
			JSON.stringify({
				type: "message",
				message: { role: "assistant", content: [{ type: "text", text: `answer ${turn}` }] },
			}),
		);
	}
	writeFileSync(join(sessionDir, TRANSCRIPT), `${lines.join("\n")}\n`, "utf8");
}

/**
 * Append the entry of the memory plugin to the transcript of a worker.
 *
 * The plugin writes the entry at the start of every session. The entry grows
 * the transcript, and it records no user message.
 */
export function appendBootstrapEntry(sessionDir: string): void {
	const entry = {
		type: "custom",
		customType: "memory-bootstrap",
		content: "The memory profile of the worker.",
	};
	appendFileSync(join(sessionDir, TRANSCRIPT), `${JSON.stringify(entry)}\n`, "utf8");
}

/**
 * The fake of Herdr for the test of issue 263.
 *
 * The fake opens one pane with the id `w1:p101`. When the message arrives,
 * the fake appends only the entry of the memory plugin. The composer of the
 * pane never submits the message, so the transcript never records it.
 */
export function issue263Fake(sessionDir: string): HerdrFake {
	const fake = herdrFake({ sessionDir, delivery: "never", nextPane: 101 });
	const original = fake.answer;
	fake.answer = (args: string[]) => {
		if (args[0] === "agent" && args[1] === "prompt") {
			/* The resumed process started once more. The memory plugin wrote
			   its entry at the start of that session. The composer never
			   submitted the message, so the transcript holds no user message
			   of the resume. */
			appendBootstrapEntry(sessionDir);
		}
		return original(args);
	};
	return fake;
}

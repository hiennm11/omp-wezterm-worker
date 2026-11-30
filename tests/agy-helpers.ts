/**
 * The helpers of the tests of the worker of the Antigravity CLI.
 *
 * The tests need a runtime, a fake of the program and a clock. The helpers
 * live here, so the test files do not copy them.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { type AgyFakeProcess, agyFake, envOfHerdrArgs, programArgvOf, startAgyFake } from "./agy-fake.ts";
import { herdrFake } from "./herdr-fake.ts";

/** The time that the tests start at. */
export const START = 1_000_000;

/** A task that passes the shape check of the extension. */
export const TASK = "Read the file baseline.txt.\n\n# Acceptance\n\nThe file holds the text BASELINE.\n";

/** The answer of a call of a tool of the MCP server of the fake. */
export interface AgyToolAnswer {
	/** The id of the control command that the test sent. */
	id?: number;
	/** True when the fake ran the command. */
	ok?: boolean;
	/** The name of the command. */
	command?: string;
	/** The name of the tool of the command. */
	tool?: string;
	/** The reply of the MCP server. */
	answer?: {
		result?: { content?: Array<{ text?: string }> };
		error?: unknown;
	};
}

/** The text of the reply of a call of a tool of the MCP server. */
export function toolText(answer: unknown): string {
	const value = answer as AgyToolAnswer;
	return (value.answer?.result?.content ?? []).map((part) => part.text ?? "").join("");
}

/** A runtime with a fake of the program and a fake of Herdr. */
export interface AgyFixture {
	/** The runtime of the test. */
	rt: WorkerRuntime;
	/** The fake of the program, when it started. */
	program: () => AgyFakeProcess | null;
	/** The texts that Herdr received through the agent prompt. */
	prompts: string[];
	/** Run the tick of the monitor of the run. */
	tick: () => void;
	/** The state directory of the runtime. */
	dir: string;
	/** Remove the files of the test. */
	cleanup: () => Promise<void>;
}

/**
 * A runtime whose Herdr starts the fake of the program.
 *
 * The fake of the program runs the hook of the session and the MCP server of
 * the session, so the proof of the delivery and the report of the worker go
 * through the real code path.
 */
export function agyFixture(dir?: string): AgyFixture {
	const stateDir = dir ?? mkdtempSync(join(tmpdir(), "wt-agy-"));
	let running: AgyFakeProcess | null = null;
	const prompts: string[] = [];
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = stateDir;
	rt.config.runtime = "herdr";
	rt.config.agyBin = "agy";
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	rt.paneRuntime = "herdr";
	rt.deliveryBound = { intervalMs: 5, attempts: 40 };
	const fake = herdrFake();
	let paneEnv: Record<string, string> = {};
	rt.herdr = async (args) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
			paneEnv = envOfHerdrArgs(args);
		}
		if (args[0] === "agent" && args[1] === "start") {
			const argv = programArgvOf(args);
			const fakeProgram = agyFake({ dir: join(stateDir, "fake") });
			running = startAgyFake(fakeProgram, argv, paneEnv);
			void running.done;
		}
		if (args[0] === "agent" && args[1] === "prompt") {
			const text = args[3] ?? "";
			prompts.push(text);
			if (running) running.send(text);
		}
		return fake.answer(args);
	};
	let tick: () => void = () => {};
	rt.timers = {
		setInterval: (fn) => {
			tick = fn;
			return { fake: true } as unknown as NodeJS.Timeout;
		},
	};
	return {
		rt,
		program: () => running,
		prompts,
		tick: () => tick(),
		dir: stateDir,
		cleanup: async () => {
			running?.stop();
			for (const bridge of rt.bridges.values()) await bridge.close();
			rt.closeDb();
			rmSync(stateDir, { recursive: true, force: true });
		},
	};
}

/**
 * A clock that the test moves by hand.
 *
 * The clock starts at the time of the machine, so the times that the hooks of
 * the session write and the times that the extension reads agree. The test
 * moves the clock, so no test waits for a real minute.
 */
export function fakeClock(): { advance: (ms: number) => void; restore: () => void } {
	const real = Date.now;
	let current = real();
	Date.now = () => current;
	return {
		advance: (ms) => {
			current += ms;
		},
		restore: () => {
			Date.now = real;
		},
	};
}

/** Let the pending promises of the runtime settle. */
export async function flush(): Promise<void> {
	for (let step = 0; step < 40; step += 1) await Promise.resolve();
}

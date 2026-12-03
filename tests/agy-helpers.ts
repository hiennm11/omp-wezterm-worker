/**
 * The helpers of the tests of the worker of the Antigravity CLI.
 *
 * The tests need a runtime, a fake of the program and a clock. The helpers
 * live here, so the test files do not copy them.
 */

import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { type AgyFakeProcess, agyFake, envOfHerdrArgs, programArgvOf, startAgyFake } from "./agy-fake.ts";
import { type HerdrFakeOptions, herdrFake } from "./herdr-fake.ts";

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

/** The options of the fixture of the tests. */
export interface AgyFixtureOptions extends HerdrFakeOptions {
	/**
	 * The conversation that a resumed program reports.
	 *
	 * The value names another conversation than the run asked for. A resume
	 * of such a program proves nothing. The value names the program that
	 * starts to report it, so the first program of a run keeps the
	 * conversation of its own session.
	 */
	conversation?: string;
	/**
	 * The fake program ignores every input from this program on.
	 *
	 * A worker that takes no input never holds the text of an instruction
	 * in the field `lastUserInput`. The value is the number of the program
	 * that starts to ignore the input.
	 */
	ignoreInputFrom?: number;
}

/** A runtime with a fake of the program and a fake of Herdr. */
export interface AgyFixture {
	/** The runtime of the test. */
	rt: WorkerRuntime;
	/** The fake of the program, when it started. */
	program: () => AgyFakeProcess | null;
	/** Every fake of the program that started. */
	programs: () => AgyFakeProcess[];
	/** The argv of every program that started. */
	argvs: () => string[][];
	/** The texts that Herdr received through the agent prompt. */
	prompts: string[];
	/** Run the tick of the monitor of the run. */
	tick: () => void;
	/** The state directory of the runtime. */
	dir: string;
	/** Close a pane of the fake of Herdr. */
	closePane: (paneId: string) => Promise<void>;
	/** Change the text that a pane read of Herdr returns. */
	setPaneText: (text: string | null) => void;
	/** Every call that Herdr received. */
	herdrCalls: () => string[][];
	/** Remove the files of the test. */
	cleanup: () => Promise<void>;
}

/**
 * A runtime whose Herdr starts the fake of the program.
 *
 * The fake of the program runs the hook of the session and the MCP server
 * of the session, so the proof of the delivery and the report of the worker
 * go through the real code path.
 *
 * The options go to the fake of Herdr. The option `agentNotReady` makes the
 * command `herdr agent start` answer with the error `agent_not_ready`, which
 * is the answer of the real command when the program waits at the trust
 * dialog.
 */
export function agyFixture(dir?: string, options: AgyFixtureOptions = {}): AgyFixture {
	const stateDir = dir ?? mkdtempSync(join(tmpdir(), "wt-agy-"));
	const running: AgyFakeProcess[] = [];
	const argvs: string[][] = [];
	const prompts: string[] = [];
	const rt = createRuntime(async (_program, args, cwd) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		/* The process table of the machine. A takeover needs the start time
		   of its own process, so the fake answers it. */
		if (args.join(" ").includes("Get-Process -Id")) {
			return { code: 0, stdout: "2026-11-30T08:00:00.000Z", stderr: "" };
		}
		if (args.join(" ").includes("Get-CimInstance Win32_Process")) {
			/* The command line of every program of the pane. The line names
			   the session directory of its run, so the recovery finds the
			   worker after a crash of the owner. */
			const rows = argvs.map((argv, index) => ({
				ProcessId: 800 + index,
				CommandLine: `agy.EXE ${argv.join(" ")}`,
			}));
			return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
		}
		/* The status of a checkout that holds the file `dirty.txt` names
		   that file as a change. The file is the work of the worker. */
		if (args[0] === "status") {
			if (cwd && existsSync(join(cwd, "dirty.txt"))) {
				return { code: 0, stdout: "?? dirty.txt\n", stderr: "" };
			}
			return { code: 0, stdout: "", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = stateDir;
	rt.config.runtime = "herdr";
	rt.config.agyBin = "agy";
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	rt.paneRuntime = "herdr";
	/* The proof of a resume waits for a round trip. The program of the pane
	   starts, it runs the hook script of the session, and the hook posts its
	   payload to the bridge of the run. That round trip needs more time
	   under load, so the bound of the wait is wide. */
	rt.deliveryBound = { intervalMs: 5, attempts: 400 };
	const fake = herdrFake(options);
	let paneEnv: Record<string, string> = {};
	rt.herdr = async (args) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
			paneEnv = envOfHerdrArgs(args);
		}
		if (args[0] === "agent" && args[1] === "start") {
			/* The fake of the program starts only when Herdr accepts the
			   start. A refused start starts no program, so the test has no
			   process to stop. */
			const answer = fake.answer(args);
			if (answer.code === 0) {
				const argv = programArgvOf(args);
				argvs.push(argv);
				const fakeProgram = agyFake({ dir: join(stateDir, "fake") });
				const env = { ...paneEnv };
				/* A program that restores another conversation names it in
				   every hook of its session. The variable reaches the fake
				   program, because the pane of a resume holds no variable of
				   the test. */
				if (options.conversation) env.AGY_FAKE_RESTORE_CONVERSATION = options.conversation;
				if (options.ignoreInputFrom !== undefined && running.length >= options.ignoreInputFrom) {
					env.AGY_FAKE_IGNORE_INPUT = "1";
				}
				const process_ = startAgyFake(fakeProgram, argv, env);
				running.push(process_);
				void process_.done;
			}
			return answer;
		}
		if (args[0] === "agent" && args[1] === "prompt") {
			const text = args[3] ?? "";
			prompts.push(text);
			const program = running[running.length - 1];
			if (program) program.send(text);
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
		program: () => running[running.length - 1] ?? null,
		programs: () => [...running],
		argvs: () => argvs.map((argv) => [...argv]),
		prompts,
		tick: () => tick(),
		dir: stateDir,
		closePane: async (paneId: string) => {
			await rt.herdr(["pane", "close", paneId]);
		},
		setPaneText: (text: string | null) => fake.setPaneText(text),
		herdrCalls: () => fake.calls.map((call) => [...call]),
		cleanup: async () => {
			/* The fake of the program ends with the test. Its MCP server
			   ends with it too, so no process of the test stays alive. */
			for (const program of running) {
				program.stop();
				await program.done;
			}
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

/**
 * The fixture of the tests of a worker of the Antigravity CLI on WezTerm.
 *
 * The fixture gives a runtime whose WezTerm starts the fake of the program.
 * The fake runs the real hook script of the session, so the proof of a
 * delivery goes through the real code path.
 *
 * WezTerm has no agent prompt. The program of a pane takes its task from the
 * argv, so the fixture starts the fake with the argv that the launch passes.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { type AgyFakeProcess, agyFake, startAgyFake } from "./agy-fake.ts";
import { weztermFake } from "./wezterm-fake.ts";

/** A runtime with a fake of the program and a fake of WezTerm. */
export interface WeztermAgyFixture {
	/** The runtime of the test. */
	rt: WorkerRuntime;
	/** Every fake of the program that started. */
	programs: () => AgyFakeProcess[];
	/** The argv of every program that started. */
	argvs: () => string[][];
	/** The texts that WezTerm received through the send-text. */
	sends: string[];
	/** The state directory of the runtime. */
	dir: string;
	/** Remove the files of the test. */
	cleanup: () => Promise<void>;
}

/**
 * A runtime whose WezTerm starts the fake of the program.
 *
 * The fake of the program reads the flag `--prompt-interactive` from its
 * argv, like the real program does. A resume that passes the follow-up
 * message in the argv reaches the composer of the program.
 */
export function weztermAgyFixture(dir?: string): WeztermAgyFixture {
	const stateDir = dir ?? mkdtempSync(join(tmpdir(), "wt-agy-wezterm-"));
	const running: AgyFakeProcess[] = [];
	const argvs: string[][] = [];
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		if (args.join(" ").includes("Get-Process -Id")) {
			return { code: 0, stdout: "2026-11-30T08:00:00.000Z", stderr: "" };
		}
		if (args.join(" ").includes("Get-CimInstance Win32_Process")) {
			const rows = argvs.map((argv, index) => ({
				ProcessId: 800 + index,
				CommandLine: `agy.EXE ${argv.join(" ")}`,
			}));
			return { code: 0, stdout: JSON.stringify(rows), stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = stateDir;
	rt.config.runtime = "wezterm";
	rt.config.agyBin = "agy";
	rt.config.commsStandard = { mode: "off", minScore: 80 };
	rt.paneRuntime = "wezterm";
	rt.isProcessAlive = () => true;
	/* The proof of a resume waits for a round trip. The program of the pane
	   starts, it runs the hook script of the session, and the hook posts its
	   payload to the bridge of the run. That round trip needs more time
	   under load, so the bound of the wait is wide. */
	rt.deliveryBound = { intervalMs: 5, attempts: 400 };
	const fake = weztermFake();
	rt.wezterm = async (args, env) => {
		const dash = args.indexOf("--");
		if (dash >= 0) {
			/* WezTerm has no agent prompt. The program of the pane takes
			   its task from the argv that the launch passed. */
			const argv = args.slice(dash + 1);
			argvs.push(argv);
			const program = agyFake({ dir: join(stateDir, "fake") });
			const process_ = startAgyFake(program, argv, env ?? {});
			running.push(process_);
			void process_.done;
		}
		return fake.answer(args, env);
	};
	return {
		rt,
		programs: () => [...running],
		argvs: () => argvs.map((argv) => [...argv]),
		sends: fake.sends,
		dir: stateDir,
		cleanup: async () => {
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

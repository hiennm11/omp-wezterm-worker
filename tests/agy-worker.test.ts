/**
 * The worker of the Antigravity CLI.
 *
 * The worker reports its task state, takes steering, and uses the channel
 * and the facts. The main session reads the same replies as for the other
 * backends.
 *
 * The tests use the fake of the program. The fake runs the real hook script
 * and the real MCP server of the session, so every proof goes through the
 * real code path. The tests read a real report file of a real run.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { readReports } from "../extensions/lib/report-store.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { type AgyFakeProcess, agyFake, envOfHerdrArgs, programArgvOf, startAgyFake } from "./agy-fake.ts";
import { herdrFake } from "./herdr-fake.ts";

/** A task that passes the shape check of the extension. */
const TASK = "Read the file baseline.txt.\n\n# Acceptance\n\nThe file holds the text BASELINE.\n";

/** A runtime whose Herdr starts the fake of the program. */
function herdrRuntime(dir: string): { rt: WorkerRuntime; program: () => AgyFakeProcess | null } {
	let running: AgyFakeProcess | null = null;
	const rt = createRuntime(async (_program, args) => {
		if (args.includes("--version")) return { code: 0, stdout: "1.5.20", stderr: "" };
		return { code: 0, stdout: "", stderr: "" };
	});
	rt.config.stateDir = dir;
	rt.config.runtime = "herdr";
	rt.config.agyBin = "agy";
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
			const fakeProgram = agyFake({ dir: join(dir, "fake") });
			running = startAgyFake(fakeProgram, argv, paneEnv);
			void running.done;
		}
		if (args[0] === "agent" && args[1] === "prompt" && running) {
			running.send(args[3] ?? "");
		}
		return fake.answer(args);
	};
	return { rt, program: () => running };
}

test("a report of an agy worker lands in the report file of the run", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-report-"));
	const { rt, program } = herdrRuntime(dir);
	try {
		const job = await spawnAgyWorker(rt, { jobId: "wz-agy-report", task: TASK, cwd: dir });
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const fake = program();
		assert.ok(fake, "the program did not start");
		await fake.tool("wezterm_worker_report", { state: "working", detail: "The worker reads the file." });
		const reports = readReports(job.sessionDir, job.id);
		assert.equal(reports.length, 1, "the report did not reach the report file");
		assert.equal(reports[0]?.state, "working");
		assert.equal(reports[0]?.runId, job.id);
	} finally {
		program()?.stop();
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

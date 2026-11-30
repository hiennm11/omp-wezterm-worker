/**
 * The rules of the backend `agy`.
 *
 * The backend refuses the parameters of OMP. The extension writes nothing
 * under the home folder of Antigravity CLI. The flags of the program take
 * the values that the program accepts.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";

import { agyArgv, readAgyEffort } from "../extensions/lib/agy-session.ts";
import { backendRefusal } from "../extensions/lib/backend.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import {
	type AgyFakeProcess,
	agyFake,
	envOfHerdrArgs,
	programArgvOf,
	startAgyFake,
	stopAgyFakes,
} from "./agy-fake.ts";
import { herdrFake } from "./herdr-fake.ts";

/* The fake of the program stays alive until the test stops it. */
afterEach(() => {
	stopAgyFakes();
});

/** A task that passes the shape check of the extension. */
const TASK = "Read the file baseline.txt.\n\n# Acceptance\n\nThe file holds the text BASELINE.\n";

/** A runtime whose Herdr starts the fake of the program. */
function herdrRuntime(dir: string): WorkerRuntime {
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
	let program: AgyFakeProcess | null = null;
	let paneEnv: Record<string, string> = {};
	rt.herdr = async (args) => {
		if ((args[0] === "pane" && args[1] === "split") || (args[0] === "tab" && args[1] === "create")) {
			paneEnv = envOfHerdrArgs(args);
		}
		if (args[0] === "agent" && args[1] === "start") {
			const argv = programArgvOf(args);
			const fakeProgram = agyFake({ dir: join(dir, "fake") });
			program = startAgyFake(fakeProgram, argv, paneEnv);
			void program.done;
		}
		if (args[0] === "agent" && args[1] === "prompt" && program) {
			program.send(args[3] ?? "");
		}
		return fake.answer(args);
	};
	return rt;
}

/** The hash of a folder, or the text `missing` when the folder is absent. */
function hashOfFolder(folder: string): string {
	if (!existsSync(folder)) return "missing";
	const hash = createHash("sha256");
	for (const entry of readdirSync(folder).sort()) {
		const full = join(folder, entry);
		const info = statSync(full);
		hash.update(`${entry}:${info.isDirectory() ? "dir" : info.size}\n`);
		if (info.isFile()) hash.update(readFileSync(full));
	}
	return hash.digest("hex");
}

test("a spawn with a path that holds no command processor is refused", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-cmd-"));
	const rt = herdrRuntime(dir);
	const before = process.env.PATH;
	try {
		/* The program runs the hooks of a session through the command
		   processor of Windows. A pane without that directory fails every
		   hook of the session. */
		process.env.PATH = "C:\\Users\\Admin\\scoop\\apps\\pwsh\\current";
		const job = await spawnAgyWorker(rt, { jobId: "wz-agy-cmd", task: TASK, cwd: dir });
		assert.equal(job.status, "failed");
		assert.match(job.error ?? "", /command processor/);
	} finally {
		process.env.PATH = before;
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the extension writes nothing under the home folder of Antigravity CLI", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-home-"));
	const rt = herdrRuntime(dir);
	const home = join(homedir(), ".gemini");
	const before = hashOfFolder(home);
	try {
		await spawnAgyWorker(rt, { jobId: "wz-agy-home", task: TASK, cwd: dir });
		assert.equal(hashOfFolder(home), before, "the launch changed the home folder of Antigravity CLI");
	} finally {
		for (const bridge of rt.bridges.values()) await bridge.close();
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the backend agy has no refusal now that its launch exists", () => {
	assert.equal(backendRefusal("agy"), null);
});

test("the effort of the program accepts only its five values", () => {
	assert.equal(readAgyEffort("low").effort, "low");
	assert.equal(readAgyEffort("max").effort, "max");
	assert.equal(readAgyEffort(null).effort, null);
	assert.equal(readAgyEffort(null).refusal, null);
	assert.match(readAgyEffort("off").refusal ?? "", /names no effort/);
	assert.match(readAgyEffort("minimal").refusal ?? "", /names no effort/);
	assert.match(readAgyEffort("auto").refusal ?? "", /names no effort/);
});

test("the argv of a session holds no prompt", () => {
	const argv = agyArgv({
		sessionDir: "C:\\session",
		settingsFile: "C:\\session\\settings.json",
		model: null,
		effort: null,
	});
	assert.deepEqual(argv, ["--add-dir", "C:\\session", "--settings", "C:\\session\\settings.json"]);
});

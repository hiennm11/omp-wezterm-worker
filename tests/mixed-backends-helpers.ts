/**
 * The shared parts of the test that mixes the backends.
 *
 * The test runs real workers of several backends in one session. The
 * helpers here build the repository, read the status of a worker and read
 * the changes of a checkout.
 *
 * The helpers start no program and touch no pane.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readAgyCycle } from "../extensions/lib/agy-cycle.ts";
import { RELEASE_FILE, type TestHost } from "./harness.ts";
import { startStubModel } from "./stub-model.ts";
import { assertStubOnlyTranscript, attachStubAgentDir, gatedWorktreeReportRules } from "./stub-worker.ts";

/** Start the local stub model for the OMP worker in a mixed-backend test. */
export async function startMixedOmpStub(): Promise<{
	model: string;
	verifyTranscript: (sessionDir: string) => void;
	close: () => Promise<void>;
}> {
	const stub = await startStubModel(gatedWorktreeReportRules(RELEASE_FILE));
	const restore = attachStubAgentDir(stub.agentDir);
	return {
		model: stub.model,
		verifyTranscript: assertStubOnlyTranscript,
		async close() {
			restore();
			await stub.close();
		},
	};
}

/** Whether a program is available on PATH. */
export function hasProgram(name: string): boolean {
	const probe = spawnSync(name, ["--version"], { windowsHide: true, encoding: "utf8" });
	return probe.status === 0 || probe.status === 1;
}

export const CAN_RUN_CLAUDE =
	hasProgram("omp") && hasProgram("claude") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

export const CAN_RUN_AGY = hasProgram("agy") && hasProgram("herdr") && process.env.HERDR_ENV === "1";

/** Folder trusted by Antigravity CLI so the test does not hang on a folder-trust prompt. */
export const TRUSTED_HOME = "C:\\Users\\Admin";

/** The wait for both workers to end. */
export const FINISH_WAIT_MS = 300_000;

/** The statuses that end a worker. */
export const FINAL_STATUSES = ["completed", "failed", "cancelled"];

/** Build a small git repository for the workers to work in. */
export function makeRepo(): string {
	const dir = mkdtempSync(join(tmpdir(), "wt-mixed-"));
	writeFileSync(join(dir, "README.md"), "# mixed backends\n", "utf8");
	spawnSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	spawnSync("git", ["config", "user.name", "Test"], { cwd: dir });
	spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
	spawnSync("git", ["add", "-A"], { cwd: dir });
	spawnSync("git", ["commit", "-m", "init"], { cwd: dir });
	return dir;
}

/** The task of a worker. It takes a while, so the two workers overlap. */
export function taskFor(label: string): string {
	return (
		`Write the numbers 1 to 12 into a file named count-${label}.txt in the current working ` +
		"directory, one number per line, with the write tool, one number at a time. " +
		"Then create a file named worker-output.txt in the same directory and put the word DONE in it. " +
		"Then report the task as completed with wezterm_worker_report."
	);
}

/**
 * The task of a worker of the Antigravity CLI.
 *
 * The task reads a file and reports the result. The Antigravity CLI asks
 * the person for the permission to create a file, and the extension never
 * answers that question. A task that writes a file would therefore wait
 * for the person for ever.
 */
export function agyTaskFor(label: string, file: string): string {
	return (
		`Read the file ${file}. Then call the tool whose name ends with wezterm_worker_report. ` +
		`Call the tool wezterm_worker_report with the state completed and the result ${label}.`
	);
}

/** The status row of one worker. */
export interface Row {
	status: string;
	backend: string;
}

/** Read the status row of one worker, or null when the row is missing. */
export async function readRow(host: TestHost, workerId: string): Promise<Row | null> {
	const result = await host.call("wezterm_worker_status", { workerId });
	const workers =
		result.details && typeof result.details === "object" && "workers" in result.details
			? result.details.workers
			: null;
	const row = Array.isArray(workers) ? workers[0] : null;
	if (!row || typeof row !== "object") return null;
	const status = "status" in row && typeof row.status === "string" ? row.status : "unknown";
	const backend = "backend" in row && typeof row.backend === "string" ? row.backend : "unknown";
	return { status, backend };
}

/** Format the final status rows of the OMP and Antigravity workers with any stop error. */
export function agyRowsText(ompRow: Row | null, agyRow: Row | null, stateDir: string, agyId: string): string {
	const stopError = readAgyCycle(join(stateDir, "sessions", agyId))?.stopError ?? null;
	return `omp=${JSON.stringify(ompRow)} agy=${JSON.stringify(agyRow)} stopError=${JSON.stringify(stopError)}`;
}

/** The changed paths of a checkout. */
export function changedPaths(cwd: string): string[] {
	const out = spawnSync("git", ["status", "--porcelain"], { cwd, encoding: "utf8" });
	return out.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0);
}

/**
 * The contract of a worker of the Antigravity CLI.
 *
 * The client of the Antigravity CLI prefixes the tools of the MCP server
 * with the name of the server. The report tool therefore carries the name
 * `mcp_weztermworker_wezterm_worker_report`, and the three lazy tools of the
 * channel and of the facts travel through the built-in tool `call_mcp_tool`.
 *
 * The tests read the real file that the real functions write. The contract
 * of the Claude Code backend and the contract of the OMP backend keep their
 * bytes, because the change touches the contract of the Antigravity CLI
 * only.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
	REPORTING_CONTRACT,
	writeAgyContract,
	writeBootstrapPrompt,
	writeClaudeContract,
} from "../extensions/lib/bootstrap-prompt.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { type AgyFixture, agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

/** The name of the report tool as the client of the Antigravity CLI calls it. */
const AGY_REPORT_TOOL = "mcp_weztermworker_wezterm_worker_report";

/** The names of the three lazy tools of the channel and of the facts. */
const AGY_LAZY_TOOLS = [
	"wezterm_worker_note_to_main",
	"wezterm_worker_notes_from_main",
	"wezterm_worker_propose_fact",
];

/** The bytes of the contract of the Claude Code backend and of the OMP backend. */
const CONTRACT_SHA256 = "edd1dafb5268b5b4d223bc064cf1e7abd6309d7a09b323eaf93893ab0f8b2bbb";

/** The session that calls the tool of a resume. */
const OWN = "session-main";

/** The context of a call of the tool of a resume. */
const CONTEXT = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };

/** A follow-up message of the owner. */
const MESSAGE = "Read the second file and report the result.";

/**
 * A source run that ended.
 *
 * The run holds the conversation that the program reported, so a resume can
 * restore the history of the run.
 */
async function sourceRun(fixture: AgyFixture, jobId: string) {
	const source = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(source.status, "running", source.error ?? "the spawn was refused");
	/* The source run ends, so the resume may start. */
	source.status = "completed";
	source.paneId = null;
	fixture.rt.jobs.set(source.id, source);
	fixture.rt.sessionId = OWN;
	seedOwner(fixture.rt, source.id, OWN);
	return source;
}

test("the contract of an agy worker names the report tool and the lazy tools", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-contract-"));
	try {
		const file = writeAgyContract(dir, null);
		assert.equal(file, join(dir, ".agy-contract.md"));
		const text = readFileSync(file, "utf8");
		assert.ok(text.includes(AGY_REPORT_TOOL), "the contract names no report tool of the program");
		assert.ok(text.includes("call_mcp_tool"), "the contract names no tool of the lazy calls");
		assert.ok(text.includes("weztermworker"), "the contract names no server of the lazy calls");
		for (const name of AGY_LAZY_TOOLS) {
			assert.ok(text.includes(name), `the contract names no tool ${name}`);
		}
		assert.equal(
			text.includes("do not call it through another tool"),
			false,
			"the contract forbids the call of a lazy tool through another tool",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the contract of the Claude Code backend and of the OMP backend keeps its bytes", () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-agy-contract-"));
	try {
		const claude = readFileSync(writeClaudeContract(dir), "utf8");
		const omp = readFileSync(writeBootstrapPrompt(dir), "utf8");
		assert.equal(claude, REPORTING_CONTRACT, "the contract of the Claude Code backend changed");
		assert.equal(omp, REPORTING_CONTRACT, "the contract of the OMP backend changed");
		assert.equal(
			createHash("sha256").update(claude, "utf8").digest("hex"),
			CONTRACT_SHA256,
			"the bytes of the contract changed",
		);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a spawn of an agy worker writes the contract of the program", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-contract",
			task: TASK,
			cwd: fixture.dir,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const file = join(job.sessionDir, ".agy-contract.md");
		assert.ok(existsSync(file), "the spawn wrote no contract of the program");
		const text = readFileSync(file, "utf8");
		assert.ok(text.includes(AGY_REPORT_TOOL), "the contract names no report tool of the program");
		assert.equal(
			existsSync(join(job.sessionDir, ".claude-contract.md")),
			false,
			"the spawn wrote the contract of the Claude Code backend",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("a resume of an agy worker writes the contract of the program again", async () => {
	const fixture = agyFixture();
	try {
		const source = await sourceRun(fixture, "wz-agy-contract-src");
		const resume = mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume");
		const result = await resume.execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();
		const file = join(source.sessionDir, ".agy-contract.md");
		assert.ok(existsSync(file), "the resume wrote no contract of the program");
		const text = readFileSync(file, "utf8");
		assert.ok(text.includes(AGY_REPORT_TOOL), "the contract names no report tool of the program");
		assert.equal(
			existsSync(join(source.sessionDir, ".claude-contract.md")),
			false,
			"the resume wrote the contract of the Claude Code backend",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("the contract of an agy worker holds the snapshot of the facts", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-contract-facts",
			task: TASK,
			cwd: fixture.dir,
			facts: new Map([["build", "The build fails on Windows."]]),
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		const text = readFileSync(join(job.sessionDir, ".agy-contract.md"), "utf8");
		assert.ok(text.includes("The build fails on Windows."), "the contract holds no snapshot");
	} finally {
		await fixture.cleanup();
	}
});

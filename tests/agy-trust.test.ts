/**
 * The trust of the folder of an Antigravity CLI worker.
 *
 * An isolated worker runs in a worktree that the extension created. The
 * extension trusts that folder for the session of the worker with the key
 * `trustedWorkspaces` of the file of the settings. A worker in a folder that
 * the extension did not create gets no trust.
 *
 * The trust store of the user never changes. The tests check the hash of the
 * file of the user and the list of its trusted workspaces.
 */

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { WorkerRuntime } from "../extensions/lib/runtime.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerResumeTool } from "../extensions/worker-tools/resume.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

/** The session that calls the tool. */
const OWN = "session-main";

/** The context of a call of the tool. */
const CONTEXT = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };

/** A follow-up message of the owner. */
const MESSAGE = "Read the second file and report the result.";

/** The file of the settings of the user. */
function userSettingsFile(): string {
	return join(homedir(), ".gemini", "antigravity-cli", "settings.json");
}

/** The hash of a file, or the text `missing` when the file is absent. */
function hashOfFile(file: string): string {
	if (!existsSync(file)) return "missing";
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/**
 * The trusted workspaces of a settings file.
 *
 * The function reads the file of a session or the file of the user. A file
 * that is absent holds no trusted workspace, and so does a file without the
 * key.
 */
function trustEntriesOf(file: string | undefined): unknown {
	if (!file || !existsSync(file)) return undefined;
	const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
	if (typeof parsed !== "object" || parsed === null) return undefined;
	if (!("trustedWorkspaces" in parsed)) return undefined;
	return parsed.trustedWorkspaces;
}

/** The trusted workspaces of a session, read from the file of the argv. */
function trustedOf(argv: readonly string[]): unknown {
	return trustEntriesOf(argv[argv.indexOf("--settings") + 1]);
}

/**
 * A runtime whose git answers the commands of a worktree.
 *
 * The value `works` decides whether the folder of the worker is a checkout.
 * A folder that is no checkout makes the worktree fail.
 */
function withGit(rt: WorkerRuntime, works: boolean): void {
	rt.git = async (_cwd, args) => {
		if (args[0] === "rev-parse") {
			return { code: 0, stdout: works ? "true" : "false", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};
}

test("an isolated agy worker trusts the worktree that the extension created", async () => {
	const fixture = agyFixture();
	try {
		withGit(fixture.rt, true);
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-trust-isolated",
			task: TASK,
			cwd: fixture.dir,
			isolated: true,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.ok(job.worktreePath, "the run holds no worktree");
		assert.deepEqual(
			trustedOf(fixture.argvs()[0]),
			[job.worktreePath],
			"the settings hold no trusted worktree",
		);
	} finally {
		await fixture.cleanup();
	}
});

test("an agy worker in a folder that the extension did not create gets no trust", async () => {
	const fixture = agyFixture();
	try {
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-trust-plain",
			task: TASK,
			cwd: fixture.dir,
			isolated: false,
		});
		assert.equal(job.status, "running", job.error ?? "the spawn was refused");
		assert.equal(trustedOf(fixture.argvs()[0]), undefined, "the settings trust a folder of the caller");
	} finally {
		await fixture.cleanup();
	}
});

test("the trust store of the user never changes", async () => {
	const fixture = agyFixture();
	const before = hashOfFile(userSettingsFile());
	const workspaces = trustEntriesOf(userSettingsFile());
	try {
		withGit(fixture.rt, true);
		await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-trust-home",
			task: TASK,
			cwd: fixture.dir,
			isolated: true,
		});
		assert.equal(hashOfFile(userSettingsFile()), before, "the file of the user changed");
		assert.deepEqual(trustEntriesOf(userSettingsFile()), workspaces, "the trust store of the user changed");
	} finally {
		await fixture.cleanup();
	}
});

test("a failed worktree leaves no trusted folder", async () => {
	const fixture = agyFixture();
	try {
		/* The folder of the worker is no checkout, so the worktree fails. */
		withGit(fixture.rt, false);
		const job = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-trust-failed",
			task: TASK,
			cwd: fixture.dir,
			isolated: true,
		});
		assert.equal(job.status, "failed", "the spawn reported success");
		const file = join(job.sessionDir, "settings.json");
		assert.equal(trustEntriesOf(file), undefined, "the failed worktree left a trusted folder");
	} finally {
		await fixture.cleanup();
	}
});

test("a resume of an isolated agy worker keeps the trust of its source run", async () => {
	const fixture = agyFixture();
	try {
		/* The resume proves its delivery with a hook of the session. The
		   hook runs in a process of node, so the wait needs more time than
		   the bound of the fixture. */
		fixture.rt.deliveryBound = { intervalMs: 50, attempts: 200 };
		withGit(fixture.rt, true);
		const source = await spawnAgyWorker(fixture.rt, {
			jobId: "wz-agy-trust-resume-src",
			task: TASK,
			cwd: fixture.dir,
			isolated: true,
		});
		assert.equal(source.status, "running", source.error ?? "the spawn was refused");
		assert.ok(source.worktreePath, "the source run holds no worktree");
		/* The source run ends, so the resume may start. */
		source.status = "completed";
		source.paneId = null;
		fixture.rt.jobs.set(source.id, source);
		fixture.rt.sessionId = OWN;
		seedOwner(fixture.rt, source.id, OWN);

		const result = await mainToolOf(fixture.rt, registerResumeTool, "wezterm_worker_resume").execute(
			"t1",
			{ workerId: source.id, message: MESSAGE },
			undefined,
			undefined,
			CONTEXT,
		);
		assert.notEqual(result.isError, true, result.content[0]?.text ?? "the resume failed");
		await flush();

		const argv = fixture.argvs()[1];
		assert.ok(argv, "the program did not start again");
		assert.deepEqual(trustedOf(argv), [source.worktreePath], "the resume trusts another folder");
	} finally {
		await fixture.cleanup();
	}
});

/**
 * Answering the permission box of a worker of the Antigravity CLI.
 *
 * The tool reads the pane again before it sends a key, refuses when the box
 * is gone or changed, sends the key once (`enter` for `allow_once`, `4` for `deny`)
 * with the key `4` of item 4.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { monitorAgyJob } from "../extensions/lib/agy-monitor.ts";
import { permissionBoxCommand } from "../extensions/lib/agy-permission.ts";
import { sendKey } from "../extensions/lib/pane.ts";
import {
	keyForPermissionDecision,
	permissionBackendRefusal,
	permissionBoxMismatchRefusal,
	permissionCommandsMatch,
	permissionRuntimeRefusal,
	stripWhitespace,
} from "../extensions/lib/permission-answer.ts";
import { spawnAgyWorker } from "../extensions/lib/spawn-agy.ts";
import { registerAnswerPermissionTool } from "../extensions/worker-tools/answer-permission.ts";
import { registerSteerTool } from "../extensions/worker-tools/steer.ts";
import { agyFixture, flush, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

const OWN = "session-main";
const OTHER = "session-other";
const OWN_CTX = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };
const SUBAGENT_CTX = {
	agent: { kind: "sub" as const, id: "sub-1" },
	sessionManager: { getSessionFile: () => null, getSessionId: () => OWN },
};

const BOX = [
	"Requesting permission for:",
	"   git log --oneline -1",
	"",
	"Run this command?",
	"> 1. Yes, run command",
	"  4. No, cancel",
].join("\n");

const CUT_AT_SPACE_BOX = [
	"Requesting permission for:",
	"   cd C:/Users/yoga/worktree",
	"&& git status --short",
	"",
	"Run this command?",
	"> 1. Yes, run command",
].join("\n");

const NO_BOX = "bypass permissions on\n> Ready.\n";

async function runningAgy(fixture: ReturnType<typeof agyFixture>, jobId: string) {
	const job = await spawnAgyWorker(fixture.rt, { jobId, task: TASK, cwd: fixture.dir });
	assert.equal(job.status, "running", job.error ?? "the spawn was refused");
	fixture.rt.jobs.set(job.id, job);
	fixture.rt.sessionId = OWN;
	seedOwner(fixture.rt, job.id, OWN);
	return job;
}

function answerTool(fixture: ReturnType<typeof agyFixture>) {
	return mainToolOf(fixture.rt, registerAnswerPermissionTool, "wezterm_worker_answer_permission");
}

function sendKeyCalls(fixture: ReturnType<typeof agyFixture>): string[][] {
	return fixture.herdrCalls().filter((call) => call[0] === "pane" && call[1] === "send-keys");
}

test("pure permission-answer decisions match without whitespace and map each decision to its key", () => {
	assert.equal(stripWhitespace("cd C:/repo && git status"), "cdC:/repo&&gitstatus");
	assert.equal(permissionCommandsMatch("cdC:/repo&&gitstatus", "cd C:/repo && git status"), true);
	assert.equal(permissionCommandsMatch("git status", "git log"), false);
	assert.deepEqual(keyForPermissionDecision("allow_once"), { ok: true, key: "enter" });

	assert.deepEqual(keyForPermissionDecision("deny"), { ok: true, key: "4" });
	assert.equal(keyForPermissionDecision("always").ok, false);

	assert.equal(permissionBackendRefusal("agy", "w1"), null);
	assert.equal(permissionBackendRefusal("claude", "w1"), null);
	assert.ok(permissionBackendRefusal("omp", "w1"));
	assert.equal(permissionRuntimeRefusal("herdr", "w1"), null);
	assert.ok(permissionRuntimeRefusal("wezterm", "w1"));
	assert.ok(permissionBoxMismatchRefusal("w1", null, "git log"));
	assert.ok(permissionBoxMismatchRefusal("w1", "git status", "git log"));
	assert.equal(permissionBoxMismatchRefusal("w1", "git log", "git log"), null);
});

test("refuses when the command in the pane differs from the given text", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-diff");
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git status --short" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "mismatch");
		assert.deepEqual(sendKeyCalls(fixture), []);
	} finally {
		await fixture.cleanup();
	}
});

test("refuses when no permission box is open in the pane", async () => {
	const fixture = agyFixture(undefined, { paneText: NO_BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-nobox");
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "noBox");
		assert.deepEqual(sendKeyCalls(fixture), []);
	} finally {
		await fixture.cleanup();
	}
});

test("sends the key 4 once for deny when the box matches", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-deny");
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "deny", text: "git log --oneline -1" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true, res.content[0]?.text ?? "deny failed");
		assert.deepEqual(sendKeyCalls(fixture), [["pane", "send-keys", job.paneId, "4"]]);
	} finally {
		await fixture.cleanup();
	}
});

test("refuses a worker that is not agy", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-omp");
		job.backend = "omp";
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "backend");
		assert.deepEqual(sendKeyCalls(fixture), []);
	} finally {
		await fixture.cleanup();
	}
});

test("refuses a worker on WezTerm", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-wezterm");
		job.runtime = "wezterm";
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "runtime");
		assert.deepEqual(sendKeyCalls(fixture), []);
	} finally {
		await fixture.cleanup();
	}
});

test("refuses a subagent and a worker owned by another session", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-auth");
		const sub = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			SUBAGENT_CTX,
		);
		assert.equal(sub.isError, true);
		assert.equal(sub.details.refused, "subagent");

		fixture.rt.sessionId = OTHER;
		const foreign = await answerTool(fixture).execute(
			"t2",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			{ sessionManager: { getSessionFile: () => null, getSessionId: () => OTHER } },
		);
		assert.equal(foreign.isError, true);
		assert.match(foreign.content[0]?.text ?? "", /belongs to session/i);
		assert.deepEqual(sendKeyCalls(fixture), []);
	} finally {
		await fixture.cleanup();
	}
});

test("matches a command that the pane cut at a space and sends enter exactly once", async () => {
	const fixture = agyFixture(undefined, { paneText: CUT_AT_SPACE_BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-allow");
		const origHerdr = fixture.rt.herdr;
		fixture.rt.herdr = async (args, env) => {
			const result = await origHerdr(args, env);
			if (args[0] === "pane" && args[1] === "send-keys" && args[3] === "enter") {
				fixture.setPaneText(NO_BOX);
			}
			return result;
		};

		const res = await answerTool(fixture).execute(
			"t1",
			{
				workerId: job.id,
				decision: "allow_once",
				text: "cd C:/Users/yoga/worktree && git status --short",
			},
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true, res.content[0]?.text ?? "allow_once failed");
		assert.equal(res.details.closed, true);
		assert.deepEqual(sendKeyCalls(fixture), [["pane", "send-keys", job.paneId, "enter"]]);
	} finally {
		await fixture.cleanup();
	}
});

test("refuses to steer an agy worker while a permission box is open", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-steer");
		monitorAgyJob(fixture.rt, job, () => undefined);
		fixture.tick();
		await flush();

		const beforePrompts = fixture.prompts.length;
		const steer = mainToolOf(fixture.rt, registerSteerTool, "wezterm_worker_steer");
		const res = await steer.execute(
			"t1",
			{ workerId: job.id, message: "Read the file." },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(
			res.content[0]?.text,
			"The worker has an open permission request. Answer it with wezterm_worker_answer_permission first.",
		);
		assert.equal(fixture.prompts.length, beforePrompts);
	} finally {
		await fixture.cleanup();
	}
});

test("reports box still open without resending enter and sendKey refuses WezTerm", async () => {
	const fixture = agyFixture(undefined, { paneText: BOX });
	try {
		const job = await runningAgy(fixture, "wz-ap-still-open");
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "git log --oneline -1" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true);
		assert.equal(res.details.closed, false);
		assert.deepEqual(sendKeyCalls(fixture), [["pane", "send-keys", job.paneId, "enter"]]);

		job.runtime = "wezterm";
		const wezErr = await sendKey(fixture.rt, job, "enter");
		assert.ok(wezErr && /WezTerm/i.test(wezErr));
	} finally {
		await fixture.cleanup();
	}
});

test("reads the real box of the Antigravity CLI 1.5.28 and sends enter for allow_once", async () => {
	// Pane text that the orchestrator captured from Antigravity CLI 1.5.28 on Herdr 0.9.5.
	const real = readFileSync(new URL("./fixtures/agy/permission-box-real.txt", import.meta.url), "utf8");
	const command = "git status --short && echo box-sim-done";
	assert.equal(permissionBoxCommand(real), command);

	const fixture = agyFixture(undefined, { paneText: real });
	try {
		const job = await runningAgy(fixture, "wz-ap-real");
		const res = await answerTool(fixture).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: command },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true, res.content[0]?.text ?? "allow_once failed");
		assert.deepEqual(sendKeyCalls(fixture), [["pane", "send-keys", job.paneId, "enter"]]);
	} finally {
		await fixture.cleanup();
	}
});

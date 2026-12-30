/**
 * Tool-level tests for answering a Claude Code Bash permission box and
 * steering refusal text.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createClaudeRunState } from "../extensions/lib/claude-run-state.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { steerNative } from "../extensions/lib/steer-native.ts";
import { registerAnswerPermissionTool } from "../extensions/worker-tools/answer-permission.ts";
import { agyFixture, TASK } from "./agy-helpers.ts";
import { mainToolOf, seedOwner } from "./worker-channel-helpers.ts";

const OWN = "session-main";
const OWN_CTX = { sessionManager: { getSessionFile: () => null, getSessionId: () => OWN } };

function fixture(name: string): string {
	return readFileSync(new URL(`./fixtures/claude/${name}`, import.meta.url), "utf8");
}

const THREE_ROW_BOX = [
	"────────────────────────────────────────────────────────────",
	" Bash command",
	" Run echo probe",
	"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
	" echo probe",
	"╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌",
	" Do you want to proceed?",
	" ❯ 1. Yes",
	"   2. Yes, and don't ask again for echo commands",
	"   3. No",
	" tab to amend · ctrl+x r to report unwanted prompt · esc to cancel",
].join("\n");

const NO_BOX = "❯ \n  bypass permissions on (shift+tab to cycle)\n";

function seedClaudeJob(
	fixtureState: ReturnType<typeof agyFixture>,
	id: string,
	runtime: "herdr" | "wezterm" = "herdr",
): Job {
	fixtureState.rt.sessionId = OWN;
	const now = Date.now();
	const job: Job = {
		...freshRunState(now),
		id,
		label: id,
		task: TASK,
		cwd: fixtureState.dir,
		sessionDir: fixtureState.dir,
		sessionFile: null,
		placement: "tab",
		paneId: "w1:p2",
		tabId: "w1:t1",
		runtime,
		backend: "claude",
		model: null,
		tools: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 900_000,
		idleTimeoutMs: 300_000,
		closePaneOnFinish: true,
		status: "running",
		startedAt: now,
	};
	fixtureState.rt.jobs.set(job.id, job);
	seedOwner(fixtureState.rt, job.id, OWN);
	return job;
}

function answerTool(fixtureState: ReturnType<typeof agyFixture>) {
	return mainToolOf(fixtureState.rt, registerAnswerPermissionTool, "wezterm_worker_answer_permission");
}

function sendKeyCalls(fixtureState: ReturnType<typeof agyFixture>): string[][] {
	return fixtureState.herdrCalls().filter((call) => call[0] === "pane" && call[1] === "send-keys");
}

const LIVE_PANES = [{ paneId: "w1:p2", tabId: "w1:t1" }];

test("refuses when the pane command differs from the given text and sends no key", async () => {
	const state = agyFixture(undefined, { paneText: fixture("bash-permission-short.txt"), panes: LIVE_PANES });
	try {
		const job = seedClaudeJob(state, "wz-cp-diff");
		const res = await answerTool(state).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "echo different" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "mismatch");
		assert.deepEqual(sendKeyCalls(state), []);
	} finally {
		await state.cleanup();
	}
});

test("answers real Claude Code box with allow_once using key 1 and reports closed", async () => {
	const state = agyFixture(undefined, {
		paneText: fixture("bash-permission-long-wrapped.txt"),
		panes: LIVE_PANES,
	});
	try {
		const job = seedClaudeJob(state, "wz-cp-allow");
		const origHerdr = state.rt.herdr;
		state.rt.herdr = async (args, env) => {
			const res = await origHerdr(args, env);
			if (args[0] === "pane" && args[1] === "send-keys" && args[3] === "1") {
				state.setPaneText(NO_BOX);
			}
			return res;
		};
		const res = await answerTool(state).execute(
			"t1",
			{
				workerId: job.id,
				decision: "allow_once",
				text: "echo probe-alpha-beta-gamma-delta-epsilon-zeta-eta-theta-iota-kappa-lambda-mu-nu-xi-omicron-pi-rho-sigma-tau-upsilon-phi-chi-psi-omega",
			},
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true, res.content[0]?.text ?? "allow_once failed");
		assert.equal(res.details.closed, true);
		assert.deepEqual(sendKeyCalls(state), [["pane", "send-keys", job.paneId, "1"]]);
	} finally {
		await state.cleanup();
	}
});

test("sends key 3 for deny on a three-row box and never selects the permanent rule", async () => {
	const state = agyFixture(undefined, { paneText: THREE_ROW_BOX, panes: LIVE_PANES });
	try {
		const job = seedClaudeJob(state, "wz-cp-deny3");
		const res = await answerTool(state).execute(
			"t1",
			{ workerId: job.id, decision: "deny", text: "echo probe" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.notEqual(res.isError, true, res.content[0]?.text ?? "deny failed");
		assert.equal(res.details.closed, false);
		assert.deepEqual(sendKeyCalls(state), [["pane", "send-keys", job.paneId, "3"]]);
	} finally {
		await state.cleanup();
	}
});

test("refuses closed box, AskUserQuestion, hidden command, file edit box and WezTerm with person-in-pane text", async () => {
	const cases = [
		{ name: "closed", text: NO_BOX },
		{
			name: "question",
			text: [
				" ☐ Privacy",
				"Do you approve the read of the file .env?",
				"❯ 1. Yes, approve once",
				"  2. No, deny",
				"Enter to select · ↑/↓ to navigate · Esc to cancel",
			].join("\n"),
		},
		{
			name: "hidden",
			text: THREE_ROW_BOX.replace("\n echo probe\n", "\n │ echo line-one\n │ … (+8 lines)\n"),
		},
		{
			name: "fileEdit",
			text: THREE_ROW_BOX.replace(" Bash command", " Edit file"),
		},
	];

	for (const item of cases) {
		const state = agyFixture(undefined, { paneText: item.text, panes: LIVE_PANES });
		try {
			const job = seedClaudeJob(state, `wz-cp-${item.name}`);
			const res = await answerTool(state).execute(
				"t1",
				{ workerId: job.id, decision: "allow_once", text: "echo probe" },
				undefined,
				undefined,
				OWN_CTX,
			);
			assert.equal(res.isError, true, `${item.name} should be refused`);
			assert.match(
				res.content[0]?.text ?? "",
				/person.*pane/i,
				`${item.name} should name a person in the pane`,
			);
			assert.deepEqual(sendKeyCalls(state), [], `${item.name} must send no key`);
		} finally {
			await state.cleanup();
		}
	}

	const wezState = agyFixture(undefined, { paneText: THREE_ROW_BOX, panes: LIVE_PANES });
	try {
		const job = seedClaudeJob(wezState, "wz-cp-wez", "wezterm");
		const res = await answerTool(wezState).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "echo probe" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "runtime");
		assert.match(res.content[0]?.text ?? "", /person.*pane/i);
		assert.deepEqual(sendKeyCalls(wezState), []);
	} finally {
		await wezState.cleanup();
	}
});

test("refuses when exact Yes row is absent and sends no key", async () => {
	const noExactYes = THREE_ROW_BOX.replace(" ❯ 1. Yes\n", "");
	const state = agyFixture(undefined, { paneText: noExactYes, panes: LIVE_PANES });
	try {
		const job = seedClaudeJob(state, "wz-cp-noyes");
		const res = await answerTool(state).execute(
			"t1",
			{ workerId: job.id, decision: "allow_once", text: "echo probe" },
			undefined,
			undefined,
			OWN_CTX,
		);
		assert.equal(res.isError, true);
		assert.equal(res.details.refused, "noOption");
		assert.match(res.content[0]?.text ?? "", /person.*pane/i);
		assert.deepEqual(sendKeyCalls(state), []);
	} finally {
		await state.cleanup();
	}
});

test("steerNative refusal names the tool for a Bash box on Herdr and a person for other requests", async () => {
	const runState = createClaudeRunState("run-1");
	runState.openApprovals.set("call-1", "Bash");
	const bridge = {
		url: "http://127.0.0.1:1",
		token: "t",
		observations: [],
		commands: [],
		results: new Map(),
		close: async () => undefined,
	};
	const outcome = await steerNative(bridge as never, runState, "Continue.");
	assert.equal(outcome.ok, false);
	assert.equal(outcome.phase, "refused");
	assert.match(outcome.error ?? "", /wezterm_worker_answer_permission/);
	assert.match(outcome.error ?? "", /Bash.*Herdr/i);
	assert.match(outcome.error ?? "", /person.*pane/i);
});

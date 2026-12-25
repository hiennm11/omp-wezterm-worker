/**
 * Cancelling a legacy worker whose pane runtime is unknown.
 *
 * A run stored before ADR 0027 has no `runtime` field. The extension cannot
 * read or close its pane and must never guess Herdr. With an explicit owner
 * attestation (`evidenceNote`), `wezterm_worker_cancel` ends the run as
 * `cancelled` with an unconfirmed stop, stores the note, stops monitor
 * retries, and leaves panes, worktrees, and branches untouched.
 */

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { monitorJob } from "../extensions/lib/monitor.ts";
import { taskKey } from "../extensions/lib/owner.ts";
import { acquireOwnership } from "../extensions/lib/ownership.ts";
import type { RunFn } from "../extensions/lib/process.ts";
import { loadRuns } from "../extensions/lib/runs.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { registerCancelTool } from "../extensions/worker-tools/cancel.ts";
import type { ToolDeps } from "../extensions/worker-tools/kit.ts";
import { writeTranscript } from "./execution-helpers.ts";

const OWNER_SESSION = "session-owner";
const PRESENT_PANE = JSON.stringify({ result: { panes: [{ pane_id: "w1:p7", tab_id: "w1:t1" }] } });
const GONE_PANE = JSON.stringify({ result: { panes: [] } });

interface RecordedCall {
	bin: string;
	args: string[];
}

interface CancelTool {
	execute: (
		id: string,
		params: { workerId: string; evidenceNote?: string },
	) => Promise<{ content: { text: string }[]; details: Record<string, unknown>; isError?: boolean }>;
}

function fakeZod(): never {
	const chain = {
		optional: () => chain,
		describe: () => chain,
	};
	return { string: () => chain, number: () => chain, boolean: () => chain, object: () => chain } as never;
}

function cancelToolOf(rt: WorkerRuntime): CancelTool {
	let registered: CancelTool | null = null;
	const deps: ToolDeps = {
		pi: {
			zod: fakeZod(),
			registerTool: (tool: CancelTool) => {
				registered = tool;
			},
		} as never,
		rt,
		deliver: () => undefined,
	};
	registerCancelTool(deps);
	assert.ok(registered, "wezterm_worker_cancel was not registered");
	return registered;
}

function setupFixture(paneReply: { value: string } = { value: PRESENT_PANE }): {
	rt: WorkerRuntime;
	dir: string;
	calls: RecordedCall[];
	paneCalls: () => RecordedCall[];
	cleanup: () => void;
} {
	const dir = mkdtempSync(join(tmpdir(), "wt-cancel-legacy-"));
	const calls: RecordedCall[] = [];
	const exec: RunFn = async (bin, args) => {
		calls.push({ bin, args });
		if (args[0] === "pane" && args[1] === "list") {
			return { code: 0, stdout: paneReply.value, stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	};
	const rt = createRuntime(exec);
	rt.config.stateDir = dir;
	rt.sessionId = OWNER_SESSION;
	rt.paneRuntime = "herdr";
	rt.stopConfirm = { attempts: 2, intervalMs: 1 };
	return {
		rt,
		dir,
		calls,
		paneCalls: () =>
			calls.filter(
				(c) => c.bin === rt.config.herdrBin || c.bin === rt.config.weztermBin || c.args[0] === "pane",
			),
		cleanup: () => {
			for (const id of [...rt.jobs.keys()]) rt.stopMonitor(id);
			rt.closeDb();
			rmSync(dir, { recursive: true, force: true });
		},
	};
}

/** Seed a real pre-ADR-0027 job (no `runtime` field) with a real transcript file and worktree directory. */
function seedLegacyJob(
	rt: WorkerRuntime,
	dir: string,
	overrides: Partial<Job> = {},
): {
	job: Job;
	transcriptFile: string;
	worktreeFile: string;
} {
	const id = overrides.id ?? "wz-legacy-1";
	const sessionDir = join(dir, "sessions", id);
	const transcriptFile = writeTranscript(sessionDir, "session.jsonl", [
		{
			type: "message",
			id: "e0",
			timestamp: "2026-11-01T00:00:00.000Z",
			message: { role: "user", content: [{ type: "text", text: "implement task" }] },
		},
		{
			type: "message",
			id: "e1",
			timestamp: "2026-11-01T00:00:05.000Z",
			message: { role: "assistant", content: [{ type: "text", text: "working on it" }] },
		},
	]);
	const worktreePath = join(dir, "worktrees", id);
	mkdirSync(worktreePath, { recursive: true });
	const worktreeFile = join(worktreePath, "worker-output.txt");
	writeFileSync(worktreeFile, "precious work\n", "utf8");

	const job: Job = {
		...freshRunState(1000),
		id,
		label: "legacy-worker",
		task: "implement task",
		cwd: dir,
		model: null,
		tools: null,
		status: "running",
		paneId: "w4:p1",
		tabId: "w4:t1",
		windowId: null,
		placement: "tab",
		sessionDir,
		sessionFile: transcriptFile,
		startedAt: 1001,
		worktreePath,
		worktreeBranch: `omp/worker/${id}`,
		worktreeOrigin: dir,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...overrides,
	};
	delete (job as { runtime?: unknown }).runtime;

	acquireOwnership(rt.openDb(), taskKey(job.id), OWNER_SESSION, 900, "2026-11-01T00:00:00.000Z", 1000);
	rt.jobs.set(job.id, job);
	rt.persist();
	return { job, transcriptFile, worktreeFile };
}

test("a job without a runtime and without evidenceNote is refused and names evidenceNote", async () => {
	const fixture = setupFixture();
	try {
		const { job } = seedLegacyJob(fixture.rt, fixture.dir);
		const cancel = cancelToolOf(fixture.rt);

		const missing = await cancel.execute("c1", { workerId: job.id });
		assert.equal(missing.isError, true);
		assert.equal(missing.details.stopped, false);
		assert.match(missing.content[0]?.text ?? "", /evidenceNote/);
		assert.match(missing.content[0]?.text ?? "", /unknown/i);
		assert.equal(job.status, "running");
		assert.deepEqual(fixture.paneCalls(), [], "no pane runtime may be called for a job without a runtime");

		const blank = await cancel.execute("c2", { workerId: job.id, evidenceNote: "   " });
		assert.equal(blank.isError, true);
		assert.equal(blank.details.stopped, false);
		assert.match(blank.content[0]?.text ?? "", /evidenceNote/);
		assert.equal(job.status, "running");
		assert.deepEqual(fixture.paneCalls(), []);
	} finally {
		fixture.cleanup();
	}
});

test("a job without a runtime and with evidenceNote ends cancelled, stores the note, stops retries, and keeps work", async () => {
	const fixture = setupFixture();
	try {
		const { job, worktreeFile } = seedLegacyJob(fixture.rt, fixture.dir, {
			pendingStop: {
				status: "failed",
				error: "Worker timed out after 1800s",
				failure: "The runtime of worker wz-legacy-1 is unknown.",
			},
		});

		const ticks: Array<() => void> = [];
		fixture.rt.timers = {
			setInterval: (fn) => {
				ticks.push(fn);
				return {} as NodeJS.Timeout;
			},
		};
		let notifications = 0;
		monitorJob(fixture.rt, job, () => {
			notifications += 1;
		});
		assert.equal(fixture.rt.monitors.has(job.id), true);

		const note = "Checked process table on 2026-12-05; no process holds the session directory.";
		const result = await cancelToolOf(fixture.rt).execute("c1", {
			workerId: job.id,
			evidenceNote: note,
		});

		assert.notEqual(result.isError, true);
		assert.equal(result.details.stopped, true);
		assert.equal(result.details.status, "cancelled");
		assert.equal(result.details.unconfirmed, true);
		assert.equal(result.details.evidenceNote, note);
		assert.match(result.content[0]?.text ?? "", /unconfirmed/i);
		assert.match(result.content[0]?.text ?? "", /owner/i);
		assert.doesNotMatch(result.content[0]?.text ?? "", /confirmed closed/i);

		assert.equal(job.status, "cancelled");
		assert.equal(job.pendingStop, null);
		assert.equal(job.paneClosed, false, "must not claim or close a pane");
		assert.match(job.error ?? "", /unconfirmed/i);
		assert.match(job.error ?? "", /owner attested/i);
		assert.ok((job.error ?? "").includes(note), "the evidence note must be stored in the reason");
		assert.equal(job.runtime, undefined, "must never guess Herdr");

		// Reload from SQLite to confirm persistence of status, reason, and absence of runtime.
		const reloaded = loadRuns(fixture.rt.openDb());
		assert.equal(reloaded.alive.length, 0);
		assert.equal(reloaded.finished.length, 1);
		assert.equal(reloaded.finished[0].status, "cancelled");
		assert.equal(reloaded.finished[0].runtime, undefined);
		assert.ok((reloaded.finished[0].error ?? "").includes(note));

		// No pane runtime call, no worktree/branch deletion.
		assert.deepEqual(fixture.paneCalls(), [], "must call no pane runtime");
		assert.equal(
			fixture.calls.some((c) => c.bin === "git" && (c.args[0] === "worktree" || c.args[0] === "branch")),
			false,
			"must not delete worktree or branch",
		);
		assert.equal(existsSync(worktreeFile), true, "worktree files must remain on disk");
		assert.equal(job.worktreeBranch, "omp/worker/wz-legacy-1");

		// Monitor timers are removed and any stale tick does not retry.
		assert.equal(fixture.rt.monitors.has(job.id), false);
		assert.equal(fixture.rt.monitors.has(`${job.id}:reports`), false);
		for (const tick of ticks) tick();
		assert.equal(notifications, 0);
		assert.deepEqual(fixture.paneCalls(), []);
	} finally {
		fixture.cleanup();
	}
});

test("a job with a runtime keeps current behaviour even when evidenceNote is passed", async () => {
	const paneReply = { value: PRESENT_PANE };
	const fixture = setupFixture(paneReply);
	try {
		const { job } = seedLegacyJob(fixture.rt, fixture.dir, {
			id: "wz-known-1",
			paneId: "w1:p7",
		});
		job.runtime = "herdr";
		fixture.rt.persist();

		const cancel = cancelToolOf(fixture.rt);
		const first = await cancel.execute("c1", {
			workerId: job.id,
			evidenceNote: "owner believes it stopped",
		});

		assert.equal(first.isError, true);
		assert.equal(first.details.stopped, false);
		assert.equal(job.status, "running", "known-runtime job must stay running while pane is present");
		assert.ok(fixture.paneCalls().length > 0, "known-runtime job must call its pane runtime");

		paneReply.value = GONE_PANE;
		const second = await cancel.execute("c2", { workerId: job.id });
		assert.notEqual(second.isError, true);
		assert.equal(second.details.stopped, true);
		assert.equal(job.status, "cancelled");
		assert.equal(job.paneClosed, true);
		assert.match(second.content[0]?.text ?? "", /confirmed closed/i);
	} finally {
		fixture.cleanup();
	}
});

test("wezterm_worker_cancel accepts evidenceNote for a WezTerm job without an instance record only", async () => {
	const fixture = setupFixture();
	try {
		const { job: oldJob } = seedLegacyJob(fixture.rt, fixture.dir, { id: "wz-wt-old", paneId: "7" });
		oldJob.runtime = "wezterm";
		oldJob.weztermInstance = undefined;
		const cancel = cancelToolOf(fixture.rt);
		const missing = await cancel.execute("c1", { workerId: oldJob.id });
		assert.equal(missing.isError, true);
		assert.match(missing.content[0]?.text ?? "", /evidenceNote/);
		assert.deepEqual(fixture.paneCalls(), []);
		const note = "Checked task manager; WezTerm exited.";
		const attested = await cancel.execute("c2", { workerId: oldJob.id, evidenceNote: note });
		assert.notEqual(attested.isError, true);
		assert.equal(attested.details.unconfirmed, true);
		assert.equal(oldJob.status, "cancelled");
		assert.equal(oldJob.paneClosed, false);
		assert.ok((oldJob.error ?? "").includes(note));
		assert.deepEqual(fixture.paneCalls(), []);
		const { job: liveJob } = seedLegacyJob(fixture.rt, fixture.dir, { id: "wz-wt-live", paneId: "7" });
		liveJob.runtime = "wezterm";
		liveJob.weztermInstance = { socket: null, processId: null, processStartedAt: null };
		fixture.rt.wezterm = async (args) =>
			args[0] === "list"
				? { code: 0, stdout: JSON.stringify([{ pane_id: 7, tab_id: 1, window_id: 0 }]), stderr: "" }
				: { code: 0, stdout: "", stderr: "" };
		const liveRes = await cancel.execute("c3", { workerId: liveJob.id, evidenceNote: note });
		assert.equal(liveRes.isError, true);
		assert.equal(liveJob.status, "running");
		fixture.rt.isProcessAlive = () => false;
		const { job: goneJob } = seedLegacyJob(fixture.rt, fixture.dir, { id: "wz-wt-gone", paneId: "7" });
		goneJob.runtime = "wezterm";
		goneJob.weztermInstance = {
			socket: "/tmp/gui-sock-999",
			processId: 999,
			processStartedAt: "2026-01-01T00:00:00Z",
		};
		const goneRes = await cancel.execute("c4", { workerId: goneJob.id, evidenceNote: note });
		assert.notEqual(goneRes.isError, true);
		assert.equal(goneRes.details.unconfirmed, undefined);
		assert.equal(goneJob.paneClosed, true);
	} finally {
		fixture.cleanup();
	}
});

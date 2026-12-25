/**
 * WezTerm instance scoping (issue 333, ADR 0063).
 *
 * A WezTerm pane id belongs to one GUI instance. When that instance exits,
 * a new instance starts its pane numbers again from 0. These tests verify
 * that every pane command stays on the recorded instance and never touches
 * a reused pane number in a different instance.
 */

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { openDatabase } from "../extensions/lib/db.ts";
import { freshRunState, type Job } from "../extensions/lib/job.ts";
import { cancelJob, finalizeJob, stopJob } from "../extensions/lib/lifecycle.ts";
import { closePaneConfirmed, killPane, paneState, paneStatesOf, paneTail, sendEnter, sendToPane } from "../extensions/lib/pane.ts";
import { launchProgram } from "../extensions/lib/pane-launch.ts";
import { loadRuns, persistRuns } from "../extensions/lib/runs.ts";
import { createRuntime, type WorkerRuntime } from "../extensions/lib/runtime.ts";
import { steerWorker } from "../extensions/lib/steer.ts";
import { weztermFake } from "./wezterm-fake.ts";

interface InstanceRecord {
	socket: string | null;
	processId: number | null;
	processStartedAt: string | null;
}

type JobWithInstance = Job & { weztermInstance?: InstanceRecord | null };
type RuntimeWithProbe = WorkerRuntime & { isProcessAlive?: (pid: number) => boolean };

interface RecordedCall {
	args: string[];
	env: NodeJS.ProcessEnv | undefined;
}

const OLD_SOCKET = "/run/user/1000/wezterm/gui-sock-41001";
const NEW_SOCKET = "/run/user/1000/wezterm/gui-sock-42002";
const OLD_STARTED = "2026-12-25T01:00:00.0000000Z";
const OTHER_STARTED = "2026-12-25T05:00:00.0000000Z";

function makeJob(dir: string, overrides: Partial<JobWithInstance> = {}): JobWithInstance {
	return {
		id: "wz-inst-1",
		label: "test",
		task: "task",
		cwd: dir,
		model: null,
		tools: null,
		placement: "split",
		sessionDir: join(dir, "sessions", "wz-inst-1"),
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: 0,
		idleTimeoutMs: 0,
		closePaneOnFinish: true,
		...freshRunState(1000),
		status: "running",
		paneId: "7",
		runtime: "wezterm",
		...overrides,
	};
}

function makeRuntime(
	dir: string,
	options: {
		panes?: number[];
		alivePids?: Set<number>;
		startTimes?: Map<number, { code: number; stdout: string }>;
	} = {},
): {
	rt: RuntimeWithProbe;
	recorded: RecordedCall[];
	processStartCalls: number[];
} {
	const recorded: RecordedCall[] = [];
	const processStartCalls: number[] = [];
	const fake = weztermFake({
		panes: (options.panes ?? [7]).map((paneId) => ({ paneId, tabId: 1, windowId: 0 })),
	});
	const rt = createRuntime(async (_bin, args) => {
		const cmd = args.join(" ");
		const match = cmd.match(/Get-Process -Id (\d+)/);
		if (match) {
			const pid = Number(match[1]);
			processStartCalls.push(pid);
			const entry = options.startTimes?.get(pid);
			if (entry) return { code: entry.code, stdout: entry.stdout, stderr: "" };
			return { code: 0, stdout: "", stderr: "" };
		}
		return { code: 0, stdout: "", stderr: "" };
	}) as RuntimeWithProbe;
	rt.config.stateDir = dir;
	rt.config.runtime = "wezterm";
	rt.paneRuntime = "wezterm";
	rt.stopConfirm = { attempts: 2, intervalMs: 1 };
	rt.isProcessAlive = (pid: number) => options.alivePids?.has(pid) ?? false;
	rt.wezterm = async (args, env) => {
		recorded.push({ args, env });
		return fake.answer(args);
	};
	return { rt, recorded, processStartCalls };
}

test("cancel of a job from a dead instance ends as confirmed and sends no kill-pane", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-cancel-"));
	const { rt, recorded } = makeRuntime(dir, { panes: [7], alivePids: new Set() });
	try {
		const job = makeJob(dir, {
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		rt.jobs.set(job.id, job);
		const outcome = await cancelJob(rt, job);
		assert.equal(outcome.stopped, true, outcome.error ?? "cancel did not confirm");
		assert.equal(job.status, "cancelled");
		assert.equal(job.paneClosed, true);
		assert.deepEqual(
			recorded.filter((c) => c.args[0] === "kill-pane"),
			[],
			"kill-pane was sent for a dead instance",
		);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("deadline and normal end send no kill-pane for a dead instance", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-end-"));
	const { rt, recorded } = makeRuntime(dir, { panes: [7], alivePids: new Set() });
	try {
		const deadlineJob = makeJob(dir, {
			id: "wz-inst-deadline",
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		rt.jobs.set(deadlineJob.id, deadlineJob);
		const stopped = await stopJob(rt, deadlineJob, "failed", "Worker timed out");
		assert.equal(stopped.stopped, true, stopped.error ?? "deadline stop did not confirm");

		const normalJob = makeJob(dir, {
			id: "wz-inst-normal",
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		rt.jobs.set(normalJob.id, normalJob);
		await finalizeJob(rt, normalJob, "completed", null, "done");
		assert.equal(normalJob.paneClosed, true);

		assert.deepEqual(
			recorded.filter((c) => c.args[0] === "kill-pane"),
			[],
			"kill-pane was sent for a dead instance",
		);
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("steer and peek send nothing for a dead instance and steer reports the reason", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-steer-"));
	const { rt, recorded } = makeRuntime(dir, { panes: [7], alivePids: new Set() });
	try {
		const job = makeJob(dir, {
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		const steered = await steerWorker(rt, job, "7", "change course", { confirmDelayMs: 1 });
		assert.equal(steered.ok, false);
		assert.match(steered.error ?? "", /41001|instance|no longer running/i);

		const tail = await paneTail(rt, job, 10);
		assert.equal(tail, "");
		assert.equal(await paneState(rt, job), "gone");
		assert.deepEqual(recorded, [], "a CLI call went to a dead instance");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a process id reused by another program counts as a dead instance", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-reuse-"));
	const { rt, recorded } = makeRuntime(dir, {
		panes: [7],
		alivePids: new Set([41001]),
		startTimes: new Map([[41001, { code: 0, stdout: OTHER_STARTED }]]),
	});
	try {
		const job = makeJob(dir, {
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		assert.equal(await paneState(rt, job), "gone");
		assert.equal(await closePaneConfirmed(rt, job), null);
		const sent = await sendToPane(rt, job, "hello");
		assert.equal(sent.ok, false);
		assert.deepEqual(recorded, [], "a CLI call went to a reused pid");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a live instance sends each command on its own socket even when the session uses another socket", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-live-"));
	const prevSocket = process.env.WEZTERM_UNIX_SOCKET;
	process.env.WEZTERM_UNIX_SOCKET = NEW_SOCKET;
	const { rt, recorded, processStartCalls } = makeRuntime(dir, {
		panes: [7],
		alivePids: new Set([41001]),
		startTimes: new Map([[41001, { code: 0, stdout: OLD_STARTED }]]),
	});
	try {
		const job = makeJob(dir, {
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		assert.equal(await paneState(rt, job), "present");
		const sent = await sendToPane(rt, job, "ping");
		assert.equal(sent.ok, true);
		assert.equal(await sendEnter(rt, job), null);
		assert.notEqual(await paneTail(rt, job, 5), "");
		const states = await paneStatesOf(rt, [job]);
		assert.equal(states.get("7"), "present");
		assert.equal(await killPane(rt, job), null);

		assert.ok(recorded.length >= 6);
		for (const call of recorded) {
			assert.equal(call.env?.WEZTERM_UNIX_SOCKET, OLD_SOCKET, `wrong socket for ${call.args[0]}`);
		}
		assert.equal(processStartCalls.length, 1, "start time should be read at most once per job");
	} finally {
		if (prevSocket === undefined) delete process.env.WEZTERM_UNIX_SOCKET;
		else process.env.WEZTERM_UNIX_SOCKET = prevSocket;
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("an unreadable start time and a job without a record give unknown and send no command", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-unknown-"));
	const { rt, recorded } = makeRuntime(dir, {
		panes: [7],
		alivePids: new Set([41001]),
		startTimes: new Map([[41001, { code: 1, stdout: "" }]]),
	});
	try {
		const unreadable = makeJob(dir, {
			id: "wz-inst-unreadable",
			weztermInstance: { socket: OLD_SOCKET, processId: 41001, processStartedAt: OLD_STARTED },
		});
		assert.equal(await paneState(rt, unreadable), "unknown");
		assert.notEqual(await closePaneConfirmed(rt, unreadable), null);
		const sentUnreadable = await sendToPane(rt, unreadable, "hi");
		assert.equal(sentUnreadable.ok, false);

		const oldJob = makeJob(dir, { id: "wz-inst-old", weztermInstance: undefined });
		assert.equal(await paneState(rt, oldJob), "unknown");
		const killMsg = await killPane(rt, oldJob);
		assert.match(killMsg ?? "", /instance.*unknown|unknown.*instance/i);
		const sentOld = await sendToPane(rt, oldJob, "hi");
		assert.equal(sentOld.ok, false);
		assert.match(sentOld.error ?? "", /instance.*unknown|unknown.*instance/i);

		assert.deepEqual(recorded, [], "a CLI call went to an unknown instance");
	} finally {
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a launch records the instance and the record survives a database write and read", async () => {
	const dir = mkdtempSync(join(tmpdir(), "wt-inst-db-"));
	const prevSocket = process.env.WEZTERM_UNIX_SOCKET;
	process.env.WEZTERM_UNIX_SOCKET = OLD_SOCKET;
	const { rt } = makeRuntime(dir, {
		panes: [],
		alivePids: new Set([41001]),
		startTimes: new Map([[41001, { code: 0, stdout: OLD_STARTED }]]),
	});
	try {
		const job = makeJob(dir, { id: "wz-inst-launch", paneId: null, status: "queued" });
		const failure = await launchProgram(rt, job, "omp", ["--no-title"]);
		assert.equal(failure, null, failure ?? "");
		assert.deepEqual(job.weztermInstance, {
			socket: OLD_SOCKET,
			processId: 41001,
			processStartedAt: OLD_STARTED,
		});

		const db = openDatabase(join(dir, "lifecycle.db"));
		try {
			persistRuns(db, null, [job]);
			const { alive } = loadRuns(db);
			assert.equal(alive.length, 1);
			assert.deepEqual((alive[0] as JobWithInstance).weztermInstance, {
				socket: OLD_SOCKET,
				processId: 41001,
				processStartedAt: OLD_STARTED,
			});
		} finally {
			db.close();
		}
	} finally {
		if (prevSocket === undefined) delete process.env.WEZTERM_UNIX_SOCKET;
		else process.env.WEZTERM_UNIX_SOCKET = prevSocket;
		rt.closeDb();
		rmSync(dir, { recursive: true, force: true });
	}
});

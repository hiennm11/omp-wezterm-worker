/**
 * Resuming a Claude Code worker.
 *
 * A Claude worker resumes in the same native session. The session keeps its
 * history, so the worker comes back with the task and the answers that it
 * already produced.
 *
 * A backend change needs a new worker and a new task. The function never
 * starts a Claude session for an OMP run.
 */

import { mkdirSync } from "node:fs";

import { attachAttempt, markIssued, markUnused, reserveAttempt } from "./attempts.ts";
import { writeClaudeContract } from "./bootstrap-prompt.ts";
import { handoverFile, writeHandover } from "./bridge-handover.ts";
import { startBridge } from "./claude-bridge.ts";
import { createClaudeRunState } from "./claude-run-state.ts";
import {
	checkClaude,
	claudeComposerReady,
	claudeResumeArgv,
	pluginOf,
	preparePlugin,
	typeFollowUp,
	validatePlugin,
	waitForComposer,
} from "./claude-session.ts";
import { freeEndedHolder } from "./group-holder.ts";
import { groupOfRun, releaseExecutionByHolder, reserveExecution } from "./groups.ts";
import { freshRunState, type Job } from "./job.ts";
import { observeNative } from "./native-ledger.ts";
import { launchProgram } from "./pane-launch.ts";
import { delay } from "./process.ts";
import { checkSourcePane } from "./resume-guard.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { isClaudeStartupBlock } from "./spawn-claude.ts";
import { isTrustableFolder, startupReadyProof, unblockStartupDialogs } from "./startup-trust.ts";
import { writeRunContext } from "./worker-context.ts";

/** How long the resume waits for the native process of the source run. */
const NATIVE_EXIT_TIMEOUT_MS = 30_000;

/** The wait between two checks of the native process. */
const PROCESS_POLL_MS = 500;

/** The parameters of a Claude resume. */
export interface ClaudeResumeParams {
	/** Id reserved by `admitLaunch`. */
	jobId: string;
	/** The run that this run resumes. */
	source: Job;
	/** The native session id of the source run. */
	sessionId: string;
	/** The follow-up instruction, when the owner gave one. */
	message?: string;
}

/**
 * Resume a Claude Code worker.
 *
 * The function returns the job of the new run. A resume that fails leaves
 * the job failed with the reason.
 */
export async function resumeClaudeWorker(rt: WorkerRuntime, params: ClaudeResumeParams): Promise<Job> {
	const { source } = params;
	const { jobId } = params;
	const job: Job = {
		...source,
		id: jobId,
		label: `${source.label} (resumed)`,
		...freshRunState(Date.now()),
		// The resumed worker opens a new pane, so it uses the runtime of this
		// session.
		runtime: rt.paneRuntime,
	};

	/* The pane of the source run can still write into the shared transcript.
	   The resume waits until that pane is gone. The check comes before the
	   reservation, so a refusal holds no group and releases none. */
	const paneRefusal = await checkSourcePane(rt, source);
	if (paneRefusal) {
		const failed: Job = { ...job, status: "failed", error: paneRefusal, finishedAt: Date.now() };
		rt.jobs.set(jobId, failed);
		return failed;
	}

	const db = rt.openDb();
	/* The group belongs to the session directory of the task, so a resume of
	   a resumed run takes the group of the first run of the task. */
	let group = groupOfRun(db, source);
	if (!group) {
		const failed: Job = {
			...job,
			status: "failed",
			error: `Worker ${source.id} has no resource group. It cannot be resumed.`,
			finishedAt: Date.now(),
		};
		rt.jobs.set(jobId, failed);
		return failed;
	}
	/* A holder that ended keeps the group until its pane is gone. The resume
	   frees the group when the pane of the holder is gone. */
	const holderRefusal = await freeEndedHolder(rt, group);
	if (holderRefusal) {
		const failed: Job = { ...job, status: "failed", error: holderRefusal, finishedAt: Date.now() };
		rt.jobs.set(jobId, failed);
		return failed;
	}
	group = groupOfRun(db, source) ?? group;
	const groupId = group.id;
	const reservation = reserveExecution(db, groupId, jobId, Date.now());
	if (!reservation.granted) {
		const failed: Job = { ...job, status: "failed", error: reservation.reason, finishedAt: Date.now() };
		rt.jobs.set(jobId, failed);
		return failed;
	}

	/* The run context names the new run and the group of the task.
	   The report of the source run cannot finish the new run. */
	writeRunContext(job.sessionDir, {
		runId: jobId,
		sourceRunId: source.id,
		resourceGroup: groupId,
		backend: "claude",
	});
	rt.jobs.set(jobId, job);

	const missing = await checkClaude(rt, rt.config.claudeBin);
	if (missing) {
		job.status = "failed";
		job.error = missing;
		job.finishedAt = Date.now();
		// The run never reached a pane, so it holds nothing. The group of the
		// source run becomes free again.
		releaseExecutionByHolder(db, jobId, Date.now());
		return job;
	}

	/* A native session keeps its id while it runs. The CLI refuses a resume
	   that starts before the old process ended, so the resume waits for the
	   process of the source run to go. */
	if (params.sessionId) {
		const ended = await waitNativeExit(rt, params.sessionId, NATIVE_EXIT_TIMEOUT_MS);
		if (!ended) {
			job.status = "failed";
			job.error = `The native session of worker ${source.id} is still running. It must end before the resume.`;
			job.finishedAt = Date.now();
			releaseExecutionByHolder(db, jobId, Date.now());
			return job;
		}
	}

	mkdirSync(job.sessionDir, { recursive: true });
	/* The resumed session reuses the plugin of its source run. A native
	   session keeps its history, and the history names the plugin that it
	   loaded. A new plugin directory would break that link. */
	const sourcePlugin = pluginOf(source.sessionDir);
	const pluginDir = sourcePlugin ?? preparePlugin(job.sessionDir);
	const refusal = await validatePlugin(rt, rt.config.claudeBin, pluginDir);
	if (refusal) {
		job.status = "failed";
		job.error = refusal;
		job.finishedAt = Date.now();
		// The run never reached a pane, so it holds nothing. The group of the
		// source run becomes free again.
		releaseExecutionByHolder(db, jobId, Date.now());
		return job;
	}

	/* The contract travels in a file, because the text has line breaks and
	   Herdr refuses an argument with a line break. The write comes before
	   the launch, so a failed write refuses the run and opens no pane. */
	let contractFile: string;
	try {
		contractFile = writeClaudeContract(job.sessionDir);
	} catch (e) {
		job.status = "failed";
		job.error = e instanceof Error ? e.message : String(e);
		job.finishedAt = Date.now();
		// The run never reached a pane, so it holds nothing. The group of the
		// source run becomes free again.
		releaseExecutionByHolder(db, jobId, Date.now());
		return job;
	}

	/* The new run gets a new bridge. The native session keeps its history,
	   but the run identity of the new run is new. */
	const state = createClaudeRunState(jobId);
	rt.claudeStates.set(jobId, state);
	const bridge = await startBridge(
		jobId,
		(observation) => {
			observeNative(rt, state, jobId, observation);
		},
		job.sessionDir,
	);
	rt.bridges.set(jobId, bridge);
	/* The worker finds its bridge through the handover file, so a new owner
	   can take over a worker that keeps running. */
	writeHandover(job.sessionDir, { url: bridge.baseUrl, token: bridge.token });

	const attemptId = `att-${jobId}`;
	reserveAttempt(db, attemptId, jobId, Date.now());
	markIssued(db, attemptId, Date.now());
	const startupAllowed = {
		trust: isTrustableFolder(job.cwd),
		addDirectory: isTrustableFolder(job.sessionDir),
	};
	const failure = await launchProgram(
		rt,
		job,
		rt.config.claudeBin,
		claudeResumeArgv({
			sessionId: params.sessionId,
			pluginDir,
			contractFile,
			model: job.model,
		}),
		{
			WEZTERM_WORKER_RUN_ID: jobId,
			WEZTERM_WORKER_URL: bridge.baseUrl,
			WEZTERM_WORKER_TOKEN: bridge.token,
			WEZTERM_WORKER_HANDOVER: handoverFile(job.sessionDir),
			WEZTERM_WORKER_SESSION_DIR: job.sessionDir,
		},
		undefined,
		undefined,
		undefined,
		(err) => isClaudeStartupBlock(err),
		job.runtime === "wezterm" ? undefined : startupReadyProof(rt, job, claudeComposerReady, startupAllowed),
		job.runtime === "wezterm"
			? undefined
			: () => unblockStartupDialogs(rt, job, claudeComposerReady, startupAllowed),
	);
	if (failure) {
		markUnused(db, attemptId, Date.now());
		if (isClaudeStartupBlock(failure)) {
			state.pendingTaskPrompt = params.message ?? null;
			job.status = "running";
			job.startedAt = Date.now();
			job.error = failure;
			rt.persist();
			return job;
		}
		job.status = "failed";
		job.error = failure;
		job.finishedAt = Date.now();
		releaseExecutionByHolder(db, jobId, Date.now());
		await bridge.close();
		rt.bridges.delete(jobId);
		rt.claudeStates.delete(jobId);
		return job;
	}
	attachAttempt(db, attemptId, job.paneId, job.sessionFile, null, Date.now());

	if (job.runtime === "wezterm") await waitForComposer(rt, job);

	/* A resumed session keeps its history, and it takes no new prompt as an
	   argument. The follow-up instruction goes into the composer of the pane,
	   the way the user types it. */
	if (params.message && job.paneId !== null) {
		const failure = await typeFollowUp(rt, job, params.message);
		if (failure) {
			job.error = failure;
			rt.persist();
		}
	}
	rt.persist();
	return job;
}

/**
 * Wait until the native process of a run has ended.
 *
 * A native session keeps its id while it runs. A resume that starts before
 * the old process ended is refused by the CLI, so the resume waits first.
 */
export async function waitNativeExit(
	rt: WorkerRuntime,
	sessionId: string,
	deadlineMs: number,
): Promise<boolean> {
	const deadline = Date.now() + deadlineMs;
	while (Date.now() < deadline) {
		const res = await rt.exec("powershell", [
			"-NoProfile",
			"-Command",
			`@(Get-CimInstance Win32_Process -Filter "Name = 'claude.exe'" | Where-Object { $_.CommandLine -like '*${sessionId}*' }).Count`,
		]);
		const count = Number.parseInt(res.stdout.trim(), 10);
		if (Number.isFinite(count) && count === 0) return true;
		await delay(PROCESS_POLL_MS);
	}
	return false;
}

/**
 * Starting a Claude Code worker.
 *
 * A Claude worker runs a real interactive Claude Code session in a Herdr
 * pane. The session loads a session-scoped mod. The mod carries the report
 * tool and the command bridge.
 *
 * The launch keeps the configuration of the user. It never changes a global
 * setting and never writes into the home directory of Claude Code.
 */

import { mkdirSync } from "node:fs";

import { attachAttempt, markIssued, markUnused, reserveAttempt } from "./attempts.ts";
import { writeClaudeTask, writeNativeContract } from "./bootstrap-prompt.ts";
import { handoverFile, writeHandover } from "./bridge-handover.ts";
import { promptSubmitted, startBridge } from "./claude-bridge.ts";
import { createClaudeRunState } from "./claude-run-state.ts";
import {
	checkClaude,
	claudeArgv,
	claudeComposerReady,
	claudeTaskPrompt,
	preparePlugin,
	validatePlugin,
} from "./claude-session.ts";
import { createGroup, setGroupWorktree } from "./groups.ts";
import { freshRunState, type Job } from "./job.ts";
import { finalizeJob } from "./lifecycle.ts";
import { observeNative } from "./native-ledger.ts";
import { launchProgram } from "./pane-launch.ts";
import { paneSessionRefusal } from "./pane-session.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { isTrustableFolder, startupReadyProof, unblockStartupDialogs } from "./startup-trust.ts";
import { writeRunContext } from "./worker-context.ts";
import { createWorktree } from "./worktree.ts";

/** The parameters of a Claude launch. */
export interface ClaudeSpawnParams {
	/** Id reserved by `admitLaunch`. */
	jobId: string;
	task: string;
	cwd: string;
	label?: string;
	model?: string | null;
	/** The id of the native session that this run uses. */
	sessionId: string;
	/** Run in an isolated git worktree. Defaults to the config. */
	isolated?: boolean;
	/** The total deadline of the run, in ms. 0 means no deadline. */
	timeoutMs?: number;
	/** Close the pane when the worker finishes. */
	closePaneOnFinish?: boolean;
	/** The texts of the promoted facts that the worker receives. Null means none. */
	facts?: Map<string, string> | null;
}

/**
 * True when a failed start names a Claude session blocked at a startup question.
 *
 * A Claude Code session in an untrusted folder shows its trust dialog. The
 * dialog blocks the composer, so `awaitReady` stops with "does not accept an
 * instruction yet" or `herdr agent start` refuses with `agent_not_ready`.
 */
export function isClaudeStartupBlock(failure: string): boolean {
	return failure.includes("does not accept an instruction yet") || failure.includes("agent_not_ready");
}

/**
 * Start a Claude Code worker.
 *
 * The function returns the job of the run. A launch that fails leaves the
 * job failed with the reason, so the tool can report it.
 */
export async function spawnClaudeWorker(rt: WorkerRuntime, params: ClaudeSpawnParams): Promise<Job> {
	const { config } = rt;
	const { jobId } = params;
	const job: Job = {
		id: jobId,
		label: params.label || jobId,
		task: params.task,
		cwd: params.cwd,
		model: params.model ?? null,
		tools: null,
		thinking: null,
		placement: config.placement,
		sessionDir: `${config.stateDir}/sessions/${jobId}`,
		sessionFile: null,
		worktreePath: null,
		worktreeBranch: null,
		worktreeOrigin: null,
		timeoutMs: params.timeoutMs ?? config.timeoutMs,
		idleTimeoutMs: config.idleTimeoutMs,
		closePaneOnFinish: params.closePaneOnFinish ?? config.closePaneOnFinish,
		backend: "claude",
		nativeSessionId: params.sessionId,
		runtime: rt.paneRuntime,
		...freshRunState(Date.now()),
	};
	rt.jobs.set(jobId, job);
	rt.persist();

	// A pane can only open inside a Herdr or a WezTerm session.
	const sessionRefusal = paneSessionRefusal(process.env, config.runtime);
	if (sessionRefusal) {
		await finalizeJob(rt, job, "failed", sessionRefusal, null);
		return job;
	}

	const missing = await checkClaude(rt, config.claudeBin);
	if (missing) {
		await finalizeJob(rt, job, "failed", missing, null);
		return job;
	}

	mkdirSync(job.sessionDir, { recursive: true });
	const pluginDir = preparePlugin(job.sessionDir);
	const refusal = await validatePlugin(rt, config.claudeBin, pluginDir);
	if (refusal) {
		await finalizeJob(rt, job, "failed", refusal, null);
		return job;
	}

	/* The contract travels in a file, because the text has line breaks and
	   Herdr refuses an argument with a line break. The write comes before
	   the launch, so a failed write refuses the run and opens no pane. */
	let contractFile: string;
	let taskFile: string | null = null;
	try {
		contractFile = writeNativeContract(job.sessionDir, params.facts ?? null);
		if (job.task) taskFile = writeClaudeTask(job.sessionDir, job.task);
	} catch (e) {
		await finalizeJob(rt, job, "failed", e instanceof Error ? e.message : String(e), null);
		return job;
	}

	/* The bridge holds the observations of the run and the commands of the
	   owner. It binds to the loopback interface with a random token. */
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

	const groupId = `grp-${jobId}`;
	writeRunContext(job.sessionDir, {
		runId: jobId,
		sourceRunId: null,
		resourceGroup: groupId,
		backend: "claude",
	});
	const db = rt.openDb();
	createGroup(db, groupId, job.sessionDir, Date.now());
	const attemptId = `att-${jobId}`;
	reserveAttempt(db, attemptId, jobId, Date.now());

	/* Optional git worktree isolation, so parallel workers never share a
	   checkout. A native worker writes files like any other worker, so it
	   needs the same protection. */
	if (params.isolated ?? config.isolated) {
		try {
			const wt = await createWorktree(rt, job.cwd, jobId);
			job.worktreePath = wt.path;
			job.worktreeBranch = wt.branch;
			job.worktreeOrigin = job.cwd;
			job.cwd = wt.path;
		} catch (e) {
			markUnused(db, attemptId, Date.now());
			await finalizeJob(rt, job, "failed", e instanceof Error ? e.message : String(e), null);
			await bridge.close();
			rt.bridges.delete(jobId);
			rt.claudeStates.delete(jobId);
			return job;
		}
	}
	setGroupWorktree(db, groupId, job.worktreePath, job.worktreeOrigin, job.worktreeBranch, Date.now());

	markIssued(db, attemptId, Date.now());
	/* The prompt names the task file. The launch sends it after the start,
	   because a prompt in the argv makes Claude work at once and Herdr then
	   waits for an idle state that may not come in time. The submit that the
	   mod reports to the bridge proves that the worker took the prompt. */
	const prompt = taskFile ? claudeTaskPrompt(taskFile) : undefined;
	const startupAllowed = {
		trust: isTrustableFolder(job.cwd),
		addDirectory: isTrustableFolder(job.sessionDir),
	};
	const failure = await launchProgram(
		rt,
		job,
		rt.config.claudeBin,
		claudeArgv({
			sessionId: params.sessionId,
			pluginDir,
			contractFile,
			sessionDir: job.sessionDir,
			model: job.model,
		}),
		{
			WEZTERM_WORKER_RUN_ID: jobId,
			WEZTERM_WORKER_URL: bridge.baseUrl,
			WEZTERM_WORKER_TOKEN: bridge.token,
			WEZTERM_WORKER_HANDOVER: handoverFile(job.sessionDir),
			WEZTERM_WORKER_SESSION_DIR: job.sessionDir,
		},
		prompt,
		() => prompt !== undefined && promptSubmitted(bridge.observations, prompt),
		undefined,
		/* A blocked start that could not be answered keeps its pane for the person. */
		(failure) => isClaudeStartupBlock(failure),
		/* Wait for the composer and answer allowed trust/add-directory dialogs. */
		job.runtime === "wezterm" ? undefined : startupReadyProof(rt, job, claudeComposerReady, startupAllowed),
		job.runtime === "wezterm"
			? undefined
			: () => unblockStartupDialogs(rt, job, claudeComposerReady, startupAllowed),
	);
	if (failure) {
		markUnused(db, attemptId, Date.now());
		/* A worker whose startup dialog was refused or not recognized keeps its
		   run and pane so the person can answer it and the monitor raises
		   `startup_blocked`. */
		if (isClaudeStartupBlock(failure)) {
			state.pendingTaskPrompt = prompt ?? null;
			job.status = "running";
			job.startedAt = Date.now();
			job.error = failure;
			rt.persist();
			return job;
		}
		await finalizeJob(rt, job, "failed", failure, null);
		await bridge.close();
		rt.bridges.delete(jobId);
		rt.claudeStates.delete(jobId);
		return job;
	}
	attachAttempt(db, attemptId, job.paneId, job.sessionFile, null, Date.now());
	setGroupWorktree(db, groupId, job.worktreePath, job.worktreeOrigin, job.worktreeBranch, Date.now());
	rt.persist();
	return job;
}

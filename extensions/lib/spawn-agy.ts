/**
 * Starting an Antigravity CLI worker.
 *
 * A worker of this backend runs a real interactive Antigravity CLI session
 * in a pane. The session loads the hooks and the MCP server of the session
 * directory of the worker. The worker holds the contract and takes its task.
 *
 * The launch order follows ADR 0038:
 *
 * 1. The launch checks that the binary of the program resolves and that the
 *    pane finds the command processor of Windows.
 * 2. The launch builds the session directory with the file `.agents/hooks.json`,
 *    the file `.agents/mcp_config.json` and the file of the task.
 * 3. The launch starts the program with the flag `--add-dir` and with no
 *    prompt.
 * 4. The launch sends the one-line prompt that names the task file with the
 *    command `herdr agent prompt`. The launch never uses the flag `--wait`.
 * 5. The proof of the delivery is the text of the task in the field
 *    `lastUserInput` of a hook that the bridge received.
 *
 * A launch that fails closes the pane that it opened.
 */

import { mkdirSync, writeFileSync } from "node:fs";
import { rememberConversation } from "./agy-conversation.ts";
import { agyLedgerWriter } from "./agy-ledger.ts";
import { writeAgySessionFiles } from "./agy-mod.ts";
import { applyAgyObservation, createAgyRunState } from "./agy-run-state.ts";
import {
	type AgyEffort,
	agyArgv,
	agyParameterRefusal,
	agyTaskPrompt,
	agyTaskText,
	checkAgy,
	commandProcessorRefusal,
	panePathWith,
	writeAgySettings,
} from "./agy-session.ts";
import { isAgyStartupBlock } from "./agy-startup.ts";
import { attachAttempt, markIssued, markUnused, reserveAttempt } from "./attempts.ts";
import { writeAgyContract } from "./bootstrap-prompt.ts";
import { handoverFile, writeHandover } from "./bridge-handover.ts";
import { startBridge } from "./claude-bridge.ts";
import { createGroup, setGroupWorktree } from "./groups.ts";
import { freshRunState, type Job } from "./job.ts";
import { finalizeJob } from "./lifecycle.ts";
import { launchProgram } from "./pane-launch.ts";
import { paneSessionRefusal } from "./pane-session.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { writeRunContext } from "./worker-context.ts";
import { createWorktree } from "./worktree.ts";

/** The parameters of an Antigravity CLI launch. */
export interface AgySpawnParams {
	/** Id reserved by `admitLaunch`. */
	jobId: string;
	task: string;
	cwd: string;
	label?: string;
	/** The model of the program. Null keeps the default of the program. */
	model?: string | null;
	/** The effort of the program. Null keeps the default of the program. */
	effort?: AgyEffort | null;
	/** Run in an isolated git worktree. Defaults to the config. */
	isolated?: boolean;
	/** Run the program with the flag that approves every tool call. */
	bypassPermissions?: boolean;
	/** Write the rule `ask` for every shell command into the settings of the session. */
	askBeforeCommands?: boolean;
	/** The total deadline of the run, in ms. 0 means no deadline. */
	timeoutMs?: number;
	/** Close the pane when the worker finishes. */
	closePaneOnFinish?: boolean;
	/** The texts of the promoted facts that the worker receives. Null means none. */
	facts?: Map<string, string> | null;
}

/** The file that holds the task of a worker of this backend. */
export const AGY_TASK_FILE = ".agy-task.md";

/**
 * The proof that the worker took its task.
 *
 * The program reports the text of the accepted input in the field
 * `lastUserInput` of a hook. The launch waits for the text of the task in
 * that field. The proof never uses the state of the agent in Herdr, because
 * the program reports no state to Herdr.
 */
export function taskDelivered(
	observations: readonly { source: string; payload: unknown }[],
	prompt: string,
): boolean {
	return observations.some((observation) => {
		if (!observation.source.startsWith("agy.")) return false;
		const payload = observation.payload as { lastUserInput?: unknown } | null;
		if (!payload || typeof payload !== "object") return false;
		const text = payload.lastUserInput;
		return typeof text === "string" && text.includes(prompt);
	});
}

/**
 * Start an Antigravity CLI worker.
 *
 * The function returns the job of the run. A launch that fails leaves the
 * job failed with the reason, so the tool can report it.
 */
export async function spawnAgyWorker(rt: WorkerRuntime, params: AgySpawnParams): Promise<Job> {
	const { config } = rt;
	const { jobId } = params;
	const refusal = agyParameterRefusal(params.model ?? null, params.effort ?? null);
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
		backend: "agy",
		bypassPermissions: params.bypassPermissions ?? false,
		askBeforeCommands: params.askBeforeCommands ?? false,
		nativeSessionId: null,
		runtime: rt.paneRuntime,
		...freshRunState(Date.now()),
	};
	rt.jobs.set(jobId, job);
	rt.persist();

	if (refusal) {
		await finalizeJob(rt, job, "failed", refusal, null);
		return job;
	}

	// A pane can only open inside a Herdr or a WezTerm session.
	const sessionRefusal = paneSessionRefusal(process.env, config.runtime);
	if (sessionRefusal) {
		await finalizeJob(rt, job, "failed", sessionRefusal, null);
		return job;
	}

	const missing = await checkAgy(rt, config.agyBin);
	if (missing) {
		await finalizeJob(rt, job, "failed", missing, null);
		return job;
	}

	/* The program runs the hooks of a session through the command processor
	   of Windows. The pane must find it, or every hook of the session fails
	   and the launch proves nothing. */
	const paneRefusal = commandProcessorRefusal(process.env.PATH);
	if (paneRefusal) {
		await finalizeJob(rt, job, "failed", paneRefusal, null);
		return job;
	}

	mkdirSync(job.sessionDir, { recursive: true });
	writeAgySessionFiles(job.sessionDir);
	/* The settings of the session name the folder that the session trusts.
	   The extension trusts a folder that it created itself, so the first
	   write holds no trusted folder. The write after the worktree holds the
	   path of that worktree. */
	let settingsFile = writeAgySettings(job.sessionDir, null, params.askBeforeCommands ?? false);

	/* The contract travels in a file, because the text has line breaks and
	   Herdr refuses an argument with a line break. The write comes before
	   the launch, so a failed write refuses the run and opens no pane. */
	let contractFile: string;
	let taskFile: string | null = null;
	try {
		contractFile = writeAgyContract(job.sessionDir, params.facts ?? null);
		if (job.task) taskFile = `${job.sessionDir}/${AGY_TASK_FILE}`;
	} catch (e) {
		await finalizeJob(rt, job, "failed", e instanceof Error ? e.message : String(e), null);
		return job;
	}

	/* The bridge holds the observations of the run and the commands of the
	   owner. It binds to the loopback interface with a random token. The
	   state of the run writes the evidence of every observation into the
	   ledger of the run. */
	const state = createAgyRunState(jobId, agyLedgerWriter(rt, jobId));
	rt.agyStates.set(jobId, state);
	const bridge = await startBridge(
		jobId,
		(observation) => {
			applyAgyObservation(state, observation);
			/* The program names its conversation in the payload of the hook
			   of the start. The id names the history of the run, so a resume
			   can restore it. */
			if (rememberConversation(job, observation)) rt.persist();
		},
		job.sessionDir,
	);
	rt.bridges.set(jobId, bridge);
	writeHandover(job.sessionDir, { url: bridge.baseUrl, token: bridge.token });

	const groupId = `grp-${jobId}`;
	writeRunContext(job.sessionDir, {
		runId: jobId,
		sourceRunId: null,
		resourceGroup: groupId,
		backend: "agy",
	});
	const db = rt.openDb();
	createGroup(db, groupId, job.sessionDir, Date.now());
	const attemptId = `att-${jobId}`;
	reserveAttempt(db, attemptId, jobId, Date.now());

	if (params.isolated ?? config.isolated) {
		try {
			const wt = await createWorktree(rt, job.cwd, jobId);
			job.worktreePath = wt.path;
			job.worktreeBranch = wt.branch;
			job.worktreeOrigin = job.cwd;
			job.cwd = wt.path;
			/* The worktree exists now, so the session may trust it. The
			   trust covers this session only, and the trust store of the
			   user stays the same. The path takes the form of the program,
			   so it holds backslashes like the trust store of the user. */
			settingsFile = writeAgySettings(job.sessionDir, job.worktreePath, params.askBeforeCommands ?? false);
		} catch (e) {
			markUnused(db, attemptId, Date.now());
			await finalizeJob(rt, job, "failed", e instanceof Error ? e.message : String(e), null);
			await bridge.close();
			rt.bridges.delete(jobId);
			rt.agyStates.delete(jobId);
			return job;
		}
	}
	setGroupWorktree(db, groupId, job.worktreePath, job.worktreeOrigin, job.worktreeBranch, Date.now());

	/* The task file names the worktree. The write comes after the worktree
	   exists, so the text holds the path of that worktree. A worker that
	   knows no path runs its shell commands in the session directory, and
	   the program asks for a permission for each of them. */
	if (taskFile !== null) {
		try {
			writeFileSync(taskFile, agyTaskText(job.task, job.worktreePath), "utf8");
		} catch (e) {
			await finalizeJob(rt, job, "failed", e instanceof Error ? e.message : String(e), null);
			await bridge.close();
			rt.bridges.delete(jobId);
			rt.agyStates.delete(jobId);
			return job;
		}
	}

	markIssued(db, attemptId, Date.now());
	/* The prompt names the task file. The launch sends it after the start on
	   Herdr, because a prompt in the argv makes the program work at once and
	   Herdr then waits for an idle state that may not come in time. WezTerm
	   has no agent prompt, so the task travels in the argv of the program,
	   as ADR 0033 says. The hook that holds the text of the task in the
	   field `lastUserInput` proves the delivery on both runtimes. */
	const prompt = taskFile ? agyTaskPrompt(taskFile) : undefined;
	const inArgv = job.runtime === "wezterm" ? prompt : undefined;
	const proof = () => prompt !== undefined && taskDelivered(bridge.observations, prompt);
	const failure = await launchProgram(
		rt,
		job,
		config.agyBin,
		agyArgv({
			sessionDir: job.sessionDir,
			settingsFile,
			model: job.model,
			effort: params.effort ?? null,
			prompt: inArgv,
			bypassPermissions: params.bypassPermissions ?? false,
		}),
		{
			PATH: panePathWith(process.env.PATH, config.agyBin),
			WEZTERM_WORKER_RUN_ID: jobId,
			WEZTERM_WORKER_URL: bridge.baseUrl,
			WEZTERM_WORKER_TOKEN: bridge.token,
			WEZTERM_WORKER_HANDOVER: handoverFile(job.sessionDir),
			WEZTERM_WORKER_SESSION_DIR: job.sessionDir,
			WEZTERM_WORKER_CONTRACT_FILE: contractFile,
		},
		job.runtime === "wezterm" ? undefined : prompt,
		proof,
		proof,
		/* A blocked start keeps its pane. The person answers the trust
		   dialog of the program in that pane. */
		(failure) => isAgyStartupBlock(failure),
	);
	if (failure) {
		markUnused(db, attemptId, Date.now());
		/* A worker that waits at the trust dialog of the program keeps its
		   run and its pane. The person answers the dialog in the pane, and
		   a later `SessionStart` hook resolves the block. The extension
		   never answers the dialog. The monitor raises the event of the
		   block, because the missing `SessionStart` hook is a fact that
		   only the monitor knows. */
		if (isAgyStartupBlock(failure)) {
			state.startNotReady = true;
			/* The run stays running, so the supervisor watches the pane
			   and the owner sees the event of the block. */
			job.status = "running";
			job.startedAt = Date.now();
			job.error = failure;
			rt.persist();
			return job;
		}
		await finalizeJob(rt, job, "failed", failure, null);
		await bridge.close();
		rt.bridges.delete(jobId);
		rt.agyStates.delete(jobId);
		return job;
	}
	attachAttempt(db, attemptId, job.paneId, job.sessionFile, null, Date.now());
	setGroupWorktree(db, groupId, job.worktreePath, job.worktreeOrigin, job.worktreeBranch, Date.now());
	rt.persist();
	return job;
}

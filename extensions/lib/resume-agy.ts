/**
 * Resuming a worker of the Antigravity CLI.
 *
 * A worker of this backend resumes in its own conversation. The program
 * reports the id of its conversation in the payload of the `SessionStart`
 * hook, and the extension keeps that id on the job of the run.
 *
 * A resume starts the program with the flag `--conversation` and that id. The
 * resume uses the same session directory, so the session loads the same hooks
 * and the same MCP server.
 *
 * A resume sends no task. The proof of a resume is the text of the message
 * in the field `lastUserInput` of a hook of the session, as ADR 0030 and
 * ADR 0038 decide. A resume without a message proves its delivery with the
 * conversation of the session, because a resumed session names the
 * conversation that it restored.
 *
 * WezTerm has no agent prompt. The follow-up message of a resume travels in
 * the argv of the program there, the way the task of a spawn travels. The
 * program takes that text as its first instruction, and the hook of the
 * invocation names it in the field `lastUserInput`.
 *
 * The program fires no hook when it resumes a conversation with the flag
 * `--conversation` and it gets no prompt. A session that starts no hook
 * proves nothing, so a resume without a message on WezTerm is refused.
 */

import { mkdirSync } from "node:fs";

import { conversationResumed, resumeDelivered } from "./agy-conversation.ts";
import { agyLedgerWriter } from "./agy-ledger.ts";
import { writeAgySessionFiles } from "./agy-mod.ts";
import { applyAgyObservation, createAgyRunState } from "./agy-run-state.ts";
import { agyResumeArgv, checkAgy, panePathWith, writeAgySettings } from "./agy-session.ts";
import { isAgyStartupBlock } from "./agy-startup.ts";
import { attachAttempt, markIssued, markUnused, reserveAttempt } from "./attempts.ts";
import { writeAgyContract } from "./bootstrap-prompt.ts";
import { handoverFile, writeHandover } from "./bridge-handover.ts";
import { startBridge } from "./claude-bridge.ts";
import type { LifecycleDb } from "./db.ts";
import { freeEndedHolder } from "./group-holder.ts";
import { groupOfRun, releaseExecutionByHolder, reserveExecution } from "./groups.ts";
import { freshRunState, type Job } from "./job.ts";
import { awaitEvidence } from "./launch-delivery.ts";
import { killPane, sendToPane } from "./pane.ts";
import { launchProgram } from "./pane-launch.ts";
import { checkSourcePane } from "./resume-guard.ts";
import type { WorkerRuntime } from "./runtime.ts";
import { agyComposerReady, isTrustableFolder, unblockStartupDialogs } from "./startup-trust.ts";
import { writeRunContext } from "./worker-context.ts";

/** The parameters of a resume of a worker of the Antigravity CLI. */
export interface AgyResumeParams {
	/** Id reserved by `admitLaunch`. */
	jobId: string;
	/** The run that this run resumes. */
	source: Job;
	/** The conversation id of the source run. */
	conversationId: string;
	/** The follow-up instruction, when the owner gave one. */
	message?: string;
}

/**
 * Resume a worker of the Antigravity CLI.
 *
 * The function returns the job of the new run. A resume that fails leaves
 * the job failed with the reason.
 */
export async function resumeAgyWorker(rt: WorkerRuntime, params: AgyResumeParams): Promise<Job> {
	const { source } = params;
	const { jobId } = params;
	const job: Job = {
		...source,
		id: jobId,
		label: `${source.label} (resumed)`,
		...freshRunState(Date.now()),
		/* The resumed worker opens a new pane, so it uses the runtime of this
		   session. */
		runtime: rt.paneRuntime,
		/* The conversation id of the source run names the history. The
		   resumed run keeps it, so a later resume of this run finds the same
		   conversation. */
		nativeSessionId: params.conversationId,
	};

	/* The pane of the source run can still write into the shared session
	   directory. The resume waits until that pane is gone. The check comes
	   before the reservation, so a refusal holds no group and releases
	   none. */
	const paneRefusal = await checkSourcePane(rt, source);
	if (paneRefusal) {
		const failed: Job = { ...job, status: "failed", error: paneRefusal, finishedAt: Date.now() };
		rt.jobs.set(jobId, failed);
		return failed;
	}

	/* The program fires no hook when it resumes a conversation with the
	   flag `--conversation` and it gets no prompt. A session that starts no
	   hook proves nothing, so the proof of such a resume never holds. The
	   extension refuses that resume instead of reporting a success that no
	   evidence supports. The refusal comes before the reservation, so a
	   refused resume holds no group and releases none. */
	const message = params.message?.trim() ?? "";
	if (job.runtime === "wezterm" && !message) {
		const failed: Job = {
			...job,
			status: "failed",
			error:
				"A resume of an Antigravity CLI worker on WezTerm needs a follow-up message. " +
				"The program fires no hook when it resumes a conversation without a prompt, " +
				"so a resume without a message proves nothing. Give the resume a message.",
			finishedAt: Date.now(),
		};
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

	/* The run context names the new run and the group of the task. The
	   report of the source run cannot finish the new run. */
	writeRunContext(job.sessionDir, {
		runId: jobId,
		sourceRunId: source.id,
		resourceGroup: groupId,
		backend: "agy",
	});
	rt.jobs.set(jobId, job);

	const missing = await checkAgy(rt, rt.config.agyBin);
	if (missing) {
		job.status = "failed";
		job.error = missing;
		job.finishedAt = Date.now();
		releaseExecutionByHolder(db, jobId, Date.now());
		return job;
	}

	/* The resumed session reuses the session directory of its source run.
	   The session trusts `job.cwd` when the folder rule of ADR 0058 allows it. */
	mkdirSync(job.sessionDir, { recursive: true });
	writeAgySessionFiles(job.sessionDir);
	const trustedFolder = isTrustableFolder(job.cwd) ? job.cwd : null;
	const settingsFile = writeAgySettings(job.sessionDir, trustedFolder, job.askBeforeCommands ?? false);

	/* The contract travels in a file, because the text has line breaks and
	   Herdr refuses an argument with a line break. */
	let contractFile: string;
	try {
		contractFile = writeAgyContract(job.sessionDir, null);
	} catch (e) {
		job.status = "failed";
		job.error = e instanceof Error ? e.message : String(e);
		job.finishedAt = Date.now();
		releaseExecutionByHolder(db, jobId, Date.now());
		return job;
	}

	/* The new run gets a new bridge. The conversation keeps its history,
	   but the run identity of the new run is new. The state of the run
	   writes the evidence of every observation into the ledger of the run. */
	const state = createAgyRunState(jobId, agyLedgerWriter(rt, jobId));
	rt.agyStates.set(jobId, state);
	const bridge = await startBridge(
		jobId,
		(observation) => {
			applyAgyObservation(state, observation);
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

	/* The argv of a resume names the conversation of the source run.
	   WezTerm has no agent prompt. The launch of WezTerm returns as soon as
	   the pane exists, and it waits for no agent, so the composer of the
	   program holds no text at that moment. A follow-up message that the
	   resume sends at once never reaches the program. The message therefore
	   travels in the argv of the program, the way the task of a spawn
	   travels. The program takes that text as its first instruction, and the
	   hook of the invocation names it in the field `lastUserInput`. */
	const inArgv = job.runtime === "wezterm" ? message : "";
	const argv = agyResumeArgv({
		sessionDir: job.sessionDir,
		settingsFile,
		conversationId: params.conversationId,
		model: job.model,
		prompt: inArgv === "" ? null : inArgv,
		bypassPermissions: job.bypassPermissions ?? false,
	});
	const agyAllowed = {
		trust: trustedFolder !== null,
		addDirectory: isTrustableFolder(job.sessionDir),
	};
	const failure = await launchProgram(
		rt,
		job,
		rt.config.agyBin,
		argv,
		{
			PATH: panePathWith(process.env.PATH, rt.config.agyBin),
			WEZTERM_WORKER_RUN_ID: jobId,
			WEZTERM_WORKER_URL: bridge.baseUrl,
			WEZTERM_WORKER_TOKEN: bridge.token,
			WEZTERM_WORKER_HANDOVER: handoverFile(job.sessionDir),
			WEZTERM_WORKER_SESSION_DIR: job.sessionDir,
			WEZTERM_WORKER_CONTRACT_FILE: contractFile,
		},
		undefined,
		undefined,
		undefined,
		(err) => isAgyStartupBlock(err),
		undefined,
		job.runtime === "wezterm"
			? undefined
			: () => unblockStartupDialogs(rt, job, agyComposerReady, agyAllowed),
	);
	if (failure) {
		markUnused(db, attemptId, Date.now());
		if (isAgyStartupBlock(failure)) {
			state.startNotReady = true;
			state.pendingTaskPrompt = !inArgv && message ? message : null;
			job.status = "running";
			job.startedAt = Date.now();
			job.error = failure;
			rt.persist();
			return job;
		}
		return failedResume(rt, db, job, failure);
	}
	attachAttempt(db, attemptId, job.paneId, job.sessionFile, null, Date.now());

	/* The proof of the resume is the text of the follow-up message in the
	   field `lastUserInput` of a hook of the session. The same hook names the
	   conversation of the source run, because a session that restored another
	   conversation did not resume the run. A message that no hook holds
	   proves nothing, so the resume fails. A resume without a message proves
	   its delivery with the conversation that the resumed session named,
	   because a resumed session restores the history of that conversation. */
	const proof = message
		? () => resumeDelivered(bridge.observations, message, params.conversationId, jobId)
		: () => conversationResumed(bridge.observations, params.conversationId, jobId);
	/* Herdr takes the follow-up message into the composer of the program.
	   WezTerm has no agent prompt, so the message already travelled in the
	   argv of the program, and the extension sends it no time. */
	if (message && !inArgv) {
		const sent = await sendToPane(rt, job, message);
		if (!sent.ok) {
			return failedResume(rt, db, job, `The follow-up message did not reach the worker: ${sent.error}`);
		}
	}
	const delivery = await awaitEvidence(job, proof, rt.deliveryBound);
	if (!delivery.delivered) {
		return failedResume(rt, db, job, delivery.error ?? "The resume proved nothing.");
	}
	rt.persist();
	return job;
}

/**
 * End a resume that failed.
 *
 * The function closes the pane that the resume opened, so a failed resume
 * leaves no program behind. It closes the bridge of the run and it frees
 * the group of the task.
 */
async function failedResume(rt: WorkerRuntime, db: LifecycleDb, job: Job, error: string): Promise<Job> {
	job.status = "failed";
	job.error = error;
	job.finishedAt = Date.now();
	if (job.paneId !== null && !job.paneClosed) {
		const failure = await killPane(rt, job);
		job.paneClosed = failure === null;
		/* A closed pane is gone. The run holds no pane, so the owner sees
		   that the program of the pane died with the resume. */
		if (job.paneClosed) job.paneId = null;
	}
	releaseExecutionByHolder(db, job.id, Date.now());
	const bridge = rt.bridges.get(job.id);
	if (bridge) {
		rt.bridges.delete(job.id);
		await bridge.close();
	}
	rt.agyStates.delete(job.id);
	rt.persist();
	return job;
}

/**
 * wezterm_worker_resume
 */

import { monitorAgyJob } from "../lib/agy-monitor.ts";
import { cleanupRefusal, refusalDetails } from "../lib/authority.ts";
import { readBackend, unimplementedRunRefusal } from "../lib/backend.ts";
import { checkComms } from "../lib/comms-check.ts";
import type { ToolCtx } from "../lib/host.ts";
import { isActive } from "../lib/job.ts";
import { releaseLaunchReservation } from "../lib/launch-reservations.ts";
import { admitLaunch } from "../lib/limits.ts";
import { monitorJob, monitorNativeJob } from "../lib/monitor.ts";
import { acquireTask, bindSession, maySupervise, taskKey } from "../lib/owner.ts";
import { readOwnership } from "../lib/ownership.ts";
import { removedBackendRefusal } from "../lib/removed-backend.ts";
import { settleReportedFailure } from "../lib/reported-failure.ts";
import { resumeAgyWorker } from "../lib/resume-agy.ts";
import { resumeClaudeWorker } from "../lib/resume-claude.ts";
import { resumeWorker } from "../lib/spawn.ts";
import { stopIntentRefusal } from "../lib/stop-reconcile.ts";
import { isSubagent, subagentControlRefusal } from "../lib/subagent.ts";
import { claimVacantTask } from "../lib/vacant-task.ts";
import { commsDetails, commsRefusalLine, findJob, refusalReply, reply, type ToolDeps } from "./kit.ts";

export function registerResumeTool({ pi, rt, deliver }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_resume",
		label: "Resume WezTerm Worker",
		description:
			"Reopen a finished worker in a new WezTerm pane, continuing its transcript. " +
			"The worker comes back with its full history, so it can be given a follow-up instruction. " +
			"Use this to continue work that a completed worker started.",
		parameters: z.object({
			workerId: z.string().describe("Id of the worker to resume."),
			message: z
				.string()
				.optional()
				.describe("Follow-up instruction for the worker. Omit to reopen it without a new instruction."),
			placement: z.string().optional().describe("'tab' (default) or 'split'."),
		}),
		loadMode: "essential",
		async execute(
			_id: string,
			params: { workerId: string; message?: string; placement?: string },
			_signal: unknown,
			_onUpdate: unknown,
			ctx: ToolCtx,
		) {
			const refusal = subagentControlRefusal(ctx);
			if (refusal) return reply(refusal, { refused: "subagent" }, true);
			/* A follow-up instruction is a text that reaches a worker, so the
			   resume scores it before the worker comes back. The enforce mode
			   refuses a message that scores below the minimum. */
			const message = params.message ?? "";
			if (message.length > 0) {
				const comms = await checkComms(
					rt.exec,
					rt.config.ste100Skill,
					message,
					"steer",
					rt.config.commsStandard,
				);
				if (comms.verdict === "fail") {
					return reply(
						commsRefusalLine(comms, rt.config.commsStandard),
						{ ...commsDetails(comms), refused: "commsStandard" },
						true,
					);
				}
			}
			const found = findJob(rt, params.workerId);
			if ("error" in found) return found.error;
			const { job } = found;
			/* A run of the removed backend never resumes. The refusal comes
			   before the launch, so no pane opens. */
			const removed = removedBackendRefusal(job);
			if (removed) return reply(removed, { workerId: job.id, refused: "removedBackend" }, true);
			/* A run of a backend that is not implemented never resumes. The
			   refusal comes before the launch, so no pane opens. */
			const unimplemented = unimplementedRunRefusal(job);
			if (unimplemented) {
				return reply(unimplemented, { workerId: job.id, refused: "backend" }, true);
			}
			if (isActive(job)) {
				return reply(
					`Worker ${job.id} is still ${job.status}. Steer it instead of resuming it.`,
					{ workerId: job.id, status: job.status },
					true,
				);
			}
			/* The gate holds the action while the release waits for it. The
			   authority of the source run is checked before the launch, so a
			   refused resume counts no launch. */
			return rt.runAction(`resume:${job.id}`, async () => {
				const owner = readOwnership(rt.openDb(), taskKey(job.id)).owner;
				/* A task of another session can be vacant. The claim takes the task
				   when the run ended and the owner process is gone. */
				await claimVacantTask(rt, job.id, owner);
				const claimed = readOwnership(rt.openDb(), taskKey(job.id)).owner;
				const refusal = cleanupRefusal(claimed, rt.sessionId, job.id);
				if (refusal) return reply(refusal, refusalDetails(job.id, claimed), true);
				// A pending stop intent means that a destructive command may have
				// run. The resume must not start a second writer on a worker
				// whose pane may already be closed.
				const intentRefusal = stopIntentRefusal(rt.openDb(), job.id);
				if (intentRefusal) {
					return reply(intentRefusal, { workerId: job.id, stopIntent: "pending" }, true);
				}
				const admitted = await admitLaunch(rt, ctx.sessionManager?.getSessionFile?.());
				if ("refusal" in admitted) return refusalReply(admitted.refusal);
				try {
					if (!isSubagent(ctx)) bindSession(rt, ctx.sessionManager);
					const acquisition = await acquireTask(rt, admitted.jobId);
					if (!maySupervise(acquisition)) {
						return reply(
							`The task of worker ${admitted.jobId} cannot be acquired: ${acquisition.acquired ? "" : acquisition.reason}`,
							{ acquired: false },
							true,
						);
					}
					/* A native worker resumes in the same native session. A run
					   without a native session id cannot be resumed, because the
					   extension never starts a different session behind the owner's
					   back. */
					const backend = readBackend(job);
					const sessionId = job.nativeSessionId ?? null;
					if (backend !== "omp" && !sessionId) {
						return reply(
							`Worker ${job.id} has no native session id. It cannot be resumed.`,
							{ workerId: job.id, backend },
							true,
						);
					}
					const resumed =
						backend === "omp"
							? await resumeWorker(rt, job, {
									jobId: admitted.jobId,
									message: params.message,
									placement:
										params.placement === "split" || params.placement === "tab"
											? params.placement
											: rt.config.placement,
								})
							: backend === "agy"
								? await resumeAgyWorker(rt, {
										jobId: admitted.jobId,
										source: job,
										conversationId: sessionId as string,
										message: params.message,
									})
								: await resumeClaudeWorker(rt, {
										jobId: admitted.jobId,
										source: job,
										sessionId: sessionId as string,
										message: params.message,
									});
					if (resumed.status === "failed") {
						settleReportedFailure(rt, resumed.id);
						return reply(
							`Could not resume worker: ${resumed.error ?? "unknown error"}`,
							{ workerId: resumed.id, status: resumed.status, error: resumed.error },
							true,
						);
					}
					/* A native worker reports through its own bridge. */
					if (readBackend(resumed) === "omp") monitorJob(rt, resumed, deliver);
					else if (readBackend(resumed) === "agy") monitorAgyJob(rt, resumed, deliver);
					else monitorNativeJob(rt, resumed, deliver);
					const transcript = resumed.sessionFile ?? resumed.sessionDir;
					return reply(
						`Worker ${job.id} resumed as ${resumed.id} in pane ${resumed.paneId}.\n` +
							`transcript: ${transcript}\n\n` +
							"It continues from its transcript. Its next result is delivered back automatically.",
						{
							workerId: resumed.id,
							resumedFrom: job.id,
							paneId: resumed.paneId,
							status: resumed.status,
							transcript,
						},
					);
				} finally {
					releaseLaunchReservation(rt, admitted.jobId);
				}
			});
		},
	});
}

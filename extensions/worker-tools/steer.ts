/**
 * wezterm_worker_steer
 */

import { controlRefusal, refusalDetails } from "../lib/authority.ts";
import { readBackend, unimplementedRunRefusal } from "../lib/backend.ts";
import { checkComms } from "../lib/comms-check.ts";
import type { ToolCtx } from "../lib/host.ts";
import { isActive } from "../lib/job.ts";
import { taskKey } from "../lib/owner.ts";
import { readOwnership } from "../lib/ownership.ts";
import { paneState, sendToPane } from "../lib/pane.ts";
import { STEER_OPEN_PERMISSION_REFUSAL } from "../lib/permission-answer.ts";
import { removedBackendRefusal } from "../lib/removed-backend.ts";
import { steerWorker } from "../lib/steer.ts";
import { steerAgyWorker } from "../lib/steer-agy.ts";
import { steerNative } from "../lib/steer-native.ts";
import { stopIntentRefusal } from "../lib/stop-reconcile.ts";
import { subagentControlRefusal } from "../lib/subagent.ts";
import { commsDetails, commsNoticeLine, commsRefusalLine, findJob, reply, type ToolDeps } from "./kit.ts";

export function registerSteerTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_steer",
		label: "Steer WezTerm Worker",
		description:
			"Send a new instruction into a running worker, exactly as if the user typed it into the worker's pane. " +
			"The worker receives it as a follow-up user message and continues working. " +
			"Use this to redirect a long-running worker without cancelling it.",
		parameters: z.object({
			workerId: z.string().describe("Id of the running worker to steer."),
			message: z
				.string()
				.describe(
					"The instruction to send into the worker. " +
						"The text is scored in Simplified Technical English: one instruction per sentence, 20 words or fewer.",
				),
		}),
		loadMode: "essential",
		async execute(
			_id: string,
			params: { workerId: string; message: string },
			_signal: unknown,
			_onUpdate: unknown,
			ctx?: ToolCtx,
		) {
			const refusal = subagentControlRefusal(ctx);
			if (refusal) return reply(refusal, { refused: "subagent" }, true);
			/* The communication check runs before the instruction reaches the
			   worker. The enforce mode refuses a message that scores below
			   the minimum score. */
			const comms = await checkComms(
				rt.exec,
				rt.config.ste100Skill,
				params.message,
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
			const found = findJob(rt, params.workerId);
			if ("error" in found) return found.error;
			const { job } = found;
			/* A run of the removed backend never steers. The refusal comes
			   before the reach into the pane. */
			const removed = removedBackendRefusal(job);
			if (removed) return reply(removed, { workerId: job.id, refused: "removedBackend" }, true);
			/* A run of a backend that is not implemented never steers. The
			   refusal comes before the reach into the pane. */
			const unimplemented = unimplementedRunRefusal(job);
			if (unimplemented) {
				return reply(unimplemented, { workerId: job.id, refused: "backend" }, true);
			}
			if (!isActive(job)) {
				return reply(
					`Worker ${job.id} is already ${job.status} and cannot be steered.`,
					{ workerId: job.id, status: job.status },
					true,
				);
			}
			/* The gate holds the action while the release waits for it. The
			   authority is checked before the action, so a session that lost
			   the task never reaches the pane. */
			return rt.runAction(`steer:${job.id}`, async () => {
				const owner = readOwnership(rt.openDb(), taskKey(job.id)).owner;
				const refusal = controlRefusal(owner, rt.sessionId, job.id);
				if (refusal) return reply(refusal, refusalDetails(job.id, owner), true);
				// A pending stop intent means that a destructive command may have
				// run. The steer must not reach a worker whose pane may already
				// be closed.
				const intentRefusal = stopIntentRefusal(rt.openDb(), job.id);
				if (intentRefusal) {
					return reply(intentRefusal, { workerId: job.id, stopIntent: "pending" }, true);
				}
				if (job.paneId === null) {
					return reply(`Worker ${job.id} has no pane yet.`, { workerId: job.id, status: job.status }, true);
				}
				const paneId = job.paneId;
				if ((await paneState(rt, job)) === "gone") {
					return reply(
						`The pane of worker ${job.id} is gone. The worker process exited.`,
						{ workerId: job.id, status: job.status, paneId },
						true,
					);
				}
				/* A native worker takes the instruction through its bridge. The
				   native prompt API queues it, so a running tool is not
				   interrupted. */
				if (readBackend(job) === "agy") {
					const bridge = rt.bridges.get(job.id);
					if (!bridge) {
						return reply(
							`Worker ${job.id} has no native bridge. Its process may have exited.`,
							{ workerId: job.id, status: job.status, paneId },
							true,
						);
					}
					const agyState = rt.agyStates.get(job.id);
					if (agyState && agyState.permissionCommand !== null) {
						return reply(
							STEER_OPEN_PERMISSION_REFUSAL,
							{
								workerId: job.id,
								status: job.status,
								paneId,
								permissionCommand: agyState.permissionCommand,
								refused: "openPermission",
							},
							true,
						);
					}
					/* The proof of the delivery is the text of the instruction
					   in the field `lastUserInput` of a hook of the session. */
					const outcome = await steerAgyWorker(
						async (text) => sendToPane(rt, job, text),
						() => bridge.observations,
						params.message,
					);
					if (!outcome.ok) {
						return reply(
							`Could not confirm the instruction to worker ${job.id}: ${outcome.error ?? "unknown error"}`,
							{
								workerId: job.id,
								status: job.status,
								paneId,
								error: outcome.error,
								attempts: outcome.attempts,
								delivered: false,
							},
							true,
						);
					}
					job.steers += 1;
					job.lastActivityAt = Date.now();
					rt.persist();
					const sent = [
						`Sent to worker ${job.id} in pane ${paneId}:\n${params.message}\n\n` +
							"The worker continues working; its final result is still delivered back automatically.",
					];
					const sentNotice = commsNoticeLine(comms, rt.config.commsStandard);
					if (sentNotice) sent.push(sentNotice);
					return reply(sent.join("\n"), {
						workerId: job.id,
						status: job.status,
						paneId,
						steers: job.steers,
						attempts: outcome.attempts,
						delivered: true,
						...commsDetails(comms),
					});
				}
				if (readBackend(job) !== "omp") {
					const bridge = rt.bridges.get(job.id);
					const state = rt.claudeStates.get(job.id);
					if (!bridge || !state) {
						return reply(
							`Worker ${job.id} has no native bridge. Its process may have exited.`,
							{ workerId: job.id, status: job.status, paneId },
							true,
						);
					}
					const outcome = await steerNative(bridge, state, params.message);
					if (!outcome.ok) {
						return reply(
							`Could not send to worker ${job.id}: ${outcome.error ?? "unknown error"}`,
							{
								workerId: job.id,
								status: job.status,
								paneId,
								error: outcome.error,
								phase: outcome.phase,
							},
							true,
						);
					}
					job.steers += 1;
					job.lastActivityAt = Date.now();
					rt.persist();
					const queued = [
						`Queued for worker ${job.id} in pane ${paneId}:\n${params.message}\n\n` +
							"The worker continues working; its final result is still delivered back automatically.",
					];
					const queuedNotice = commsNoticeLine(comms, rt.config.commsStandard);
					if (queuedNotice) queued.push(queuedNotice);
					return reply(queued.join("\n"), {
						workerId: job.id,
						status: job.status,
						paneId,
						steers: job.steers,
						phase: outcome.phase,
						...commsDetails(comms),
					});
				}
				const steered = await steerWorker(rt, job, paneId, params.message);
				if (!steered.ok) {
					return reply(
						`Could not confirm the instruction to worker ${job.id}: ${steered.error ?? "unknown error"}`,
						{
							workerId: job.id,
							status: job.status,
							paneId,
							error: steered.error,
							attempts: steered.attempts,
							delivered: false,
						},
						true,
					);
				}
				job.steers += 1;
				job.lastActivityAt = Date.now();
				const sent = [
					`Sent to worker ${job.id} in pane ${paneId}:\n${params.message}\n\n` +
						"The worker continues working; its final result is still delivered back automatically.",
				];
				const sentNotice = commsNoticeLine(comms, rt.config.commsStandard);
				if (sentNotice) sent.push(sentNotice);
				return reply(sent.join("\n"), {
					workerId: job.id,
					status: job.status,
					paneId,
					steers: job.steers,
					attempts: steered.attempts,
					delivered: true,
					...commsDetails(comms),
				});
			});
		},
	});
}

/**
 * wezterm_worker_answer_permission
 *
 * Answer an open shell-command permission box of an agy worker on Herdr.
 * The tool re-reads the pane before sending a key, refuses when the box is
 * gone or changed, sends the key once, and re-reads the pane to report
 * whether the box closed.
 */

import { permissionBoxCommand } from "../lib/agy-permission.ts";
import { controlRefusal, refusalDetails } from "../lib/authority.ts";
import { readBackend, unimplementedRunRefusal } from "../lib/backend.ts";
import type { ToolCtx } from "../lib/host.ts";
import { isActive } from "../lib/job.ts";
import { taskKey } from "../lib/owner.ts";
import { readOwnership } from "../lib/ownership.ts";
import { paneState, paneTail, runtimeOf, sendKey } from "../lib/pane.ts";
import {
	keyForPermissionDecision,
	permissionBackendRefusal,
	permissionBoxMismatchRefusal,
	permissionRuntimeRefusal,
} from "../lib/permission-answer.ts";
import { removedBackendRefusal } from "../lib/removed-backend.ts";
import { stopIntentRefusal } from "../lib/stop-reconcile.ts";
import { subagentControlRefusal } from "../lib/subagent.ts";
import { findJob, reply, type ToolDeps } from "./kit.ts";

/** Matches the line count used by `watchAgyPermissionBox`. */
const PANE_LINES = 200;

export function registerAnswerPermissionTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_answer_permission",
		label: "Answer Worker Permission",
		description:
			"Answer an open shell-command permission box of an agy worker on Herdr. " +
			"Re-reads the pane before sending a key, refuses when the box is gone or changed, " +
			"sends the key once, and reports whether the box closed.",
		parameters: z.object({
			workerId: z.string().describe("Id of the running worker with an open permission box."),
			decision: z.string().describe("Decision for the open permission box. One of: allow_once, deny."),
			text: z.string().describe("Command text of the permission box that the orchestrator saw."),
		}),
		loadMode: "essential",
		async execute(
			_id: string,
			params: { workerId: string; decision: string; text: string },
			_signal: unknown,
			_onUpdate: unknown,
			ctx?: ToolCtx,
		) {
			const subRefusal = subagentControlRefusal(ctx);
			if (subRefusal) return reply(subRefusal, { refused: "subagent" }, true);

			const found = findJob(rt, params.workerId);
			if ("error" in found) return found.error;
			const { job } = found;

			const removed = removedBackendRefusal(job);
			if (removed) return reply(removed, { workerId: job.id, refused: "removedBackend" }, true);

			const unimplemented = unimplementedRunRefusal(job);
			if (unimplemented) {
				return reply(unimplemented, { workerId: job.id, refused: "backend" }, true);
			}

			const backendRefusal = permissionBackendRefusal(readBackend(job), job.id);
			if (backendRefusal) return reply(backendRefusal, { workerId: job.id, refused: "backend" }, true);

			const runtimeRefusal = permissionRuntimeRefusal(runtimeOf(job), job.id);
			if (runtimeRefusal) return reply(runtimeRefusal, { workerId: job.id, refused: "runtime" }, true);

			if (!isActive(job)) {
				return reply(
					`Worker ${job.id} is already ${job.status} and has no active permission box.`,
					{ workerId: job.id, status: job.status },
					true,
				);
			}

			const keyChoice = keyForPermissionDecision(params.decision);
			if (!keyChoice.ok) {
				return reply(
					keyChoice.refusal,
					{ workerId: job.id, decision: params.decision, refused: "decision" },
					true,
				);
			}

			return rt.runAction(`answer-permission:${job.id}`, async () => {
				const owner = readOwnership(rt.openDb(), taskKey(job.id)).owner;
				const authRefusal = controlRefusal(owner, rt.sessionId, job.id);
				if (authRefusal) return reply(authRefusal, refusalDetails(job.id, owner), true);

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

				const beforeText = await paneTail(rt, job, PANE_LINES);
				const paneCommand = permissionBoxCommand(beforeText);
				const mismatch = permissionBoxMismatchRefusal(job.id, paneCommand, params.text);
				if (mismatch) {
					return reply(
						mismatch,
						{
							workerId: job.id,
							paneId,
							paneCommand,
							refused: paneCommand === null ? "noBox" : "mismatch",
						},
						true,
					);
				}

				const sendError = await sendKey(rt, job, keyChoice.key);
				if (sendError !== null) {
					return reply(
						`Could not send key ${keyChoice.key} to worker ${job.id}: ${sendError}`,
						{ workerId: job.id, paneId, key: keyChoice.key, error: sendError },
						true,
					);
				}

				const afterText = await paneTail(rt, job, PANE_LINES);
				const afterCommand = permissionBoxCommand(afterText);
				const closed = afterCommand === null;
				const agyState = rt.agyStates.get(job.id);
				if (agyState) agyState.permissionCommand = afterCommand;
				job.lastActivityAt = Date.now();
				rt.persist();

				const statusLine = closed
					? `Sent ${keyChoice.key} to worker ${job.id} in pane ${paneId}. The permission box closed.`
					: `Sent ${keyChoice.key} to worker ${job.id} in pane ${paneId}. A permission box is still visible in the pane.`;
				return reply(statusLine, {
					workerId: job.id,
					paneId,
					decision: params.decision,
					key: keyChoice.key,
					command: paneCommand,
					closed,
					remainingCommand: afterCommand,
				});
			});
		},
	});
}

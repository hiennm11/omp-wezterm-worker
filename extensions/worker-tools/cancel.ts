/**
 * wezterm_worker_cancel
 */

import { controlRefusal, refusalDetails } from "../lib/authority.ts";
import { unimplementedRunRefusal } from "../lib/backend.ts";
import { unknownExecutionCount } from "../lib/executions.ts";
import type { ToolCtx } from "../lib/host.ts";
import { isActive } from "../lib/job.ts";
import { cancelJob } from "../lib/lifecycle.ts";
import { taskKey } from "../lib/owner.ts";
import { readOwnership } from "../lib/ownership.ts";
import { removedBackendRefusal } from "../lib/removed-backend.ts";
import { subagentControlRefusal } from "../lib/subagent.ts";
import { findJob, reply, type ToolDeps } from "./kit.ts";

export function registerCancelTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_cancel",
		label: "Cancel WezTerm Worker",
		description:
			"Cancel a running worker and close only the pane that worker created. " +
			"Never touches other panes or processes. " +
			"For a legacy worker without a pane runtime or recorded WezTerm instance, pass evidenceNote to attest that it stopped.",
		parameters: z.object({
			workerId: z.string().describe("Id of the worker to cancel."),
			evidenceNote: z
				.string()
				.optional()
				.describe(
					"Owner attestation that a worker without a pane runtime or recorded WezTerm instance has already stopped. " +
						"Required only when the runtime or WezTerm instance of the worker is unknown.",
				),
		}),
		loadMode: "essential",
		async execute(
			_id: string,
			params: { workerId: string; evidenceNote?: string },
			_signal: unknown,
			_onUpdate: unknown,
			ctx?: ToolCtx,
		) {
			const refusal = subagentControlRefusal(ctx);
			if (refusal) return reply(refusal, { refused: "subagent" }, true);
			const found = findJob(rt, params.workerId);
			if ("error" in found) return found.error;
			const { job } = found;
			/* A run of the removed backend never cancels. The refusal comes
			   before the reach into the pane. */
			const removed = removedBackendRefusal(job);
			if (removed) return reply(removed, { workerId: job.id, refused: "removedBackend" }, true);
			/* A run of a backend that is not implemented never cancels. The
			   refusal comes before the reach into the pane. */
			const unimplemented = unimplementedRunRefusal(job);
			if (unimplemented) {
				return reply(unimplemented, { workerId: job.id, refused: "backend" }, true);
			}
			if (!isActive(job)) {
				return reply(`Worker ${job.id} is already ${job.status}.`, { workerId: job.id, status: job.status });
			}
			/* The gate holds the action while the release waits for it. The
			   authority is checked before the action, so a session that lost
			   the task never touches the pane. */
			return rt.runAction(`cancel:${job.id}`, async () => {
				const owner = readOwnership(rt.openDb(), taskKey(job.id)).owner;
				const refusal = controlRefusal(owner, rt.sessionId, job.id);
				if (refusal) return reply(refusal, refusalDetails(job.id, owner), true);
				const outcome = await cancelJob(rt, job, params.evidenceNote);
				if (!outcome.stopped) {
					const text = outcome.requiresEvidence
						? `Worker ${job.id} is not stopped: ${outcome.error} It still counts as running.`
						: `Worker ${job.id} is not stopped: ${outcome.error}. It still counts as running. Call wezterm_worker_cancel again to retry.`;
					return reply(
						text,
						{
							workerId: job.id,
							status: job.status,
							paneId: job.paneId,
							stopped: false,
							error: outcome.error,
						},
						true,
					);
				}
				const lostCalls = unknownExecutionCount(rt.openDb(), job.id);
				const lostText = lostCalls > 0 ? ` The worker stopped with ${lostCalls} lost call(s).` : "";
				if (outcome.unconfirmed) {
					const unknownKind = job.runtime === "wezterm" ? "WezTerm instance" : "runtime";
					return reply(
						`Worker ${job.id} cancelled by owner attestation. The stop is unconfirmed because the ${unknownKind} is unknown. Evidence: ${outcome.evidenceNote}${lostText}`,
						{
							workerId: job.id,
							status: job.status,
							paneId: job.paneId,
							stopped: true,
							unconfirmed: true,
							evidenceNote: outcome.evidenceNote,
							lostCalls,
						},
					);
				}
				return reply(`Worker ${job.id} cancelled. Pane ${job.paneId} is confirmed closed.${lostText}`, {
					workerId: job.id,
					status: job.status,
					paneId: job.paneId,
					stopped: true,
					lostCalls,
				});
			});
		},
	});
}

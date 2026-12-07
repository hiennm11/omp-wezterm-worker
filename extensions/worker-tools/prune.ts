/**
 * wezterm_worker_prune
 *
 * The tool removes the worktree and the branch of the old workers whose work
 * is already in the target branch. See docs/adr/0031.
 */

import type { ToolCtx } from "../lib/host.ts";
import { isActive } from "../lib/job.ts";
import { DEFAULT_OLDER_THAN_DAYS, type PruneResult, pruneWorker } from "../lib/prune.ts";
import { type PruneReport, planPruneReport, pruneSummaryLines } from "../lib/prune-report.ts";
import { subagentControlRefusal } from "../lib/subagent.ts";
import { reply, type ToolDeps } from "./kit.ts";

/**
 * The text of the report of the prune.
 *
 * The text names every worker that needs a decision and the reason of its
 * state. It counts the workers that the report skips.
 */
function reportText(dryRun: boolean, report: PruneReport): string {
	const headline = dryRun ? "Prune (dry run):" : "Prune:";
	const lines = report.listed.map((result) => {
		if (result.state === "removed") return `- ${result.workerId}: removed. ${result.reason}`;
		if (result.state === "would-remove") return `- ${result.workerId}: would remove. ${result.reason}`;
		return `- ${result.workerId}: kept. ${result.reason}`;
	});
	lines.push(...pruneSummaryLines(report));
	return `${headline}\n${lines.join("\n")}`;
}

export function registerPruneTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_prune",
		label: "Prune WezTerm Workers",
		description:
			"Remove the worktree and the branch of the old workers whose work is already in the " +
			"target branch. The default is a dry run, so the tool changes nothing until you pass " +
			"dryRun: false. A worker with uncommitted changes, with an untracked file, with a " +
			"stash, or with a commit that the target branch does not hold keeps its worktree and " +
			"its branch. The dry run reports the same decision as a real run. " +
			"The tool never forces.",
		parameters: z.object({
			dryRun: z
				.boolean()
				.optional()
				.describe(
					"True changes nothing and lists the workers that a real run would remove. " +
						"The default is true.",
				),
			olderThanDays: z
				.number()
				.optional()
				.describe("A worker is old when it ended at least this many days ago. The default is 7."),
			into: z
				.string()
				.optional()
				.describe(
					"The branch that must hold the work. The default is the default branch of the " +
						"repository of the worker.",
				),
		}),
		loadMode: "essential",
		async execute(
			_id: string,
			params: { dryRun?: boolean; olderThanDays?: number; into?: string },
			_signal: unknown,
			_onUpdate: unknown,
			ctx?: ToolCtx,
		) {
			const refusal = subagentControlRefusal(ctx);
			if (refusal) return reply(refusal, { refused: "subagent" }, true);

			const dryRun = params.dryRun !== false;
			const olderThanDays = params.olderThanDays ?? DEFAULT_OLDER_THAN_DAYS;
			const into = params.into ?? null;
			const now = Date.now();
			/* The map lives for one call. The workers of one repository share
			   the answer of the default branch, so the remote is asked once. */
			const targetBranches = new Map<string, string | null>();

			const results: PruneResult[] = [];
			for (const job of rt.jobs.values()) {
				if (isActive(job)) continue;
				/* A failure of one worker stops that worker only. The other
				   workers of the list go on. */
				try {
					results.push(await pruneWorker(rt, job, { into, dryRun, now, olderThanDays, targetBranches }));
				} catch (e) {
					results.push({
						workerId: job.id,
						state: "kept",
						reason: `the prune failed: ${e instanceof Error ? e.message : String(e)}`,
						skip: null,
					});
				}
			}

			const report = planPruneReport(results);
			const removed = report.listed.filter((result) => result.state === "removed");
			const wouldRemove = report.listed.filter((result) => result.state === "would-remove");
			const kept = report.listed.filter((result) => result.state === "kept");
			return reply(reportText(dryRun, report), {
				dryRun,
				removed,
				wouldRemove,
				kept,
			});
		},
	});
}

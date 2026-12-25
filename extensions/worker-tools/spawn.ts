/**
 * wezterm_spawn_worker
 */

import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { monitorAgyJob } from "../lib/agy-monitor.ts";
import {
	backendLabel,
	backendRefusal,
	KNOWN_BACKENDS,
	readBackend,
	type WorkerBackend,
} from "../lib/backend.ts";
import { checkComms } from "../lib/comms-check.ts";
import type { Placement } from "../lib/config.ts";
import { snapshotRead } from "../lib/facts-snapshot.ts";
import type { ToolCtx } from "../lib/host.ts";
import { admitLaunch } from "../lib/limits.ts";
import { monitorJob, monitorNativeJob } from "../lib/monitor.ts";
import { acquireTask, bindSession, maySupervise } from "../lib/owner.ts";
import { resolveSpawn, type SpawnPresetValues } from "../lib/preset.ts";
import { settleReportedFailure } from "../lib/reported-failure.ts";
import { spawnWorker } from "../lib/spawn.ts";
import { spawnAgyWorker } from "../lib/spawn-agy.ts";
import { spawnClaudeWorker } from "../lib/spawn-claude.ts";
import { spawnParameterRefusal } from "../lib/spawn-parameters.ts";
import { isSubagent } from "../lib/subagent.ts";
import { checkTaskShape, taskShapeLine } from "../lib/task-shape.ts";
import { isThinkingLevel, THINKING_LEVELS, type ThinkingLevel, thinkingRefusal } from "../lib/thinking.ts";
import {
	commsDetails,
	commsNoticeLine,
	commsRefusalLine,
	refusalReply,
	reply,
	type ToolDeps,
} from "./kit.ts";

/**
 * The backend that a spawn names, or null when the name is unknown.
 *
 * An omitted name means OMP.
 */
function readBackendParam(value: string | undefined): WorkerBackend | null {
	if (value === undefined) return "omp";
	if (value === "omp" || value === "claude" || value === "agy") return value;
	return null;
}

interface Params extends SpawnPresetValues {
	task: string;
	cwd?: string;
	label?: string;
	placement?: string;
	timeoutMs?: number;
	closePaneOnFinish?: boolean;
	preset?: string;
	facts?: string[];
}

export function registerSpawnTool({ pi, rt, deliver }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_spawn_worker",
		label: "Spawn WezTerm Worker",
		description:
			"Spawn a background OMP worker session in its own WezTerm pane so the user can watch it live. " +
			"The worker is an independent omp process with its own model, tools and session file. It does " +
			"NOT inherit this conversation. Presets come from the configuration file, and call parameters win. " +
			"Returns a worker id, pane id and transcript path. The final result returns when the worker finishes. " +
			"Use for long read-only or independent tasks. Prefer the native `task` tool when no pane is needed. " +
			"The extension scores the `task` text with a Simplified Technical English check (see `commsStandard`). " +
			"Write short sentences, one instruction per sentence, in the active voice.",
		parameters: z.object({
			task: z
				.string()
				.describe(
					"Self-contained instructions for the worker. It sees only this text. " +
						"The text is scored in Simplified Technical English: one instruction per sentence, 20 words or fewer.",
				),
			cwd: z
				.string()
				.optional()
				.describe("Absolute working directory for the worker. Defaults to the current session cwd."),
			label: z.string().optional().describe("Short human label shown in the pane title and in reports."),
			model: z
				.string()
				.optional()
				.describe(
					"Model selector for the worker, e.g. 'omniroute/minimax/MiniMax-M3.1-Flash'. Omit to use omp's default. " +
						"The role aliases 'smol', 'task' and 'slow' select a model. " +
						"These aliases apply to an OMP worker only. A Claude Code worker receives the value unchanged.",
				),
			preset: z
				.string()
				.optional()
				.describe(
					"Named preset from the presets in the configuration file. A parameter of this call wins over a preset.",
				),
			tools: z
				.array(z.string())
				.optional()
				.describe(
					"Tool list for the worker, e.g. ['read','grep','glob']. Omit for the default tool set. " +
						"Only an OMP worker accepts it. A Claude Code worker and an agy worker refuse it.",
				),
			thinking: z
				.string()
				.optional()
				.describe(
					`The thinking level that OMP runs the worker at: ${THINKING_LEVELS.join(", ")}. ` +
						"Omit for the default level of OMP. " +
						"Only an OMP worker accepts it. A Claude Code worker refuses it.",
				),
			backend: z
				.string()
				.optional()
				.describe(
					"The CLI that runs the worker: 'omp' (default), 'claude' or 'agy'. " +
						"A Claude worker runs a real Claude Code session in its pane. " +
						"An agy worker runs a real Antigravity CLI session in its pane. " +
						"The extension never falls back to another backend.",
				),
			advisor: z
				.boolean()
				.optional()
				.describe(
					"Enable the advisor runtime of OMP for this worker only. The advisor reviews each turn of the worker. " +
						"Only an OMP worker accepts it. A Claude Code worker and an agy worker refuse it.",
				),
			bypassPermissions: z
				.boolean()
				.optional()
				.describe(
					"Run an agy worker with the flag --dangerously-skip-permissions. The worker runs every tool call without a box. " +
						"The worker must be isolated.",
				),
			askBeforeCommands: z
				.boolean()
				.optional()
				.describe(
					"Give an agy worker the rule permissions.ask command(*). The program then shows a permission box for every shell command, " +
						"and the orchestrator answers it. Without this rule the program in the mode auto shows no box. " +
						"It conflicts with bypassPermissions. An OMP worker and a Claude Code worker refuse it.",
				),
			placement: z
				.string()
				.optional()
				.describe("'tab' (default) opens a new tab; 'split' splits the current pane."),
			isolated: z
				.boolean()
				.optional()
				.describe("Run the worker in its own git worktree so parallel workers never edit the same checkout."),
			timeoutMs: z
				.number()
				.optional()
				.describe(
					"Deadline for this worker in ms. Omit it: the configured timeoutMs applies, and 0 there means no deadline. A value here replaces the configured value for this worker only.",
				),
			closePaneOnFinish: z
				.boolean()
				.optional()
				.describe(
					"Close the worker pane when the worker finishes. Defaults to the config value (true). Set false to keep the pane open for inspection.",
				),
			facts: z
				.array(z.string())
				.optional()
				.describe(
					"Keys of the promoted facts that the worker receives. The spawn writes their texts into the snapshot of the worker. " +
						"The spawn refuses the whole call when a key does not exist, when a key is retracted, or when the texts hold more than 16000 characters.",
				),
		}),
		loadMode: "essential",
		async execute(_id: string, params: Params, _signal: unknown, _onUpdate: unknown, ctx: ToolCtx) {
			const resolved = resolveSpawn(rt.config.presets, params.preset, params);
			if (typeof resolved === "string") return reply(resolved, { preset: params.preset }, true);
			const spawnParams = resolved;
			const placement: Placement =
				spawnParams.placement === "tab" || spawnParams.placement === "split"
					? spawnParams.placement
					: rt.config.placement;
			const backend = readBackendParam(spawnParams.backend);
			if (!backend) {
				return reply(
					`Unknown backend '${spawnParams.backend}'. Use one of: ${KNOWN_BACKENDS.join(", ")}.`,
					{ backend: spawnParams.backend },
					true,
				);
			}
			/* A backend that is not implemented is refused. The extension
			   never falls back to OMP, because that would run a different
			   program than the user asked for. */
			const refusal = backendRefusal(backend);
			if (refusal) return reply(refusal, { backend }, true);
			/* A value that names no thinking level is refused before the
			   launch. The extension never maps a level to another level. */
			const requested = spawnParams.thinking ?? null;
			if (requested !== null && !isThinkingLevel(requested)) {
				return reply(thinkingRefusal(requested), { backend, thinking: requested }, true);
			}
			const thinking: ThinkingLevel | null = requested;
			/* The parameters of OMP have no meaning for a worker of another
			   CLI. The refusal happens before the launch. The isolation of
			   the call wins over the isolation of the configuration. */
			const isolated = spawnParams.isolated ?? rt.config.isolated;
			const parameters = spawnParameterRefusal(backend, spawnParams, thinking, isolated);
			if (parameters.message) {
				return reply(parameters.message, { backend, ...parameters.details }, true);
			}
			const agyEffort = parameters.effort;
			/* The communication check runs before the launch. The enforce
			   mode refuses a task that scores below the minimum score. */
			const comms = await checkComms(
				rt.exec,
				rt.config.ste100Skill,
				spawnParams.task,
				"task",
				rt.config.commsStandard,
			);
			if (comms.verdict === "fail") {
				const details = { ...commsDetails(comms), refused: "commsStandard" };
				return reply(commsRefusalLine(comms, rt.config.commsStandard), details, true);
			}
			/* A task without the sections Target and Acceptance gives the
			   worker no scope and no stop criterion. */
			const shape = checkTaskShape(spawnParams.task, rt.config.commsStandard.mode);
			if (shape.verdict === "fail") {
				return reply(taskShapeLine(shape), { refused: "taskShape", missing: shape.missing }, true);
			}
			/* The identity of the session comes first. The facts of the
			   worker live in the store of the session. */
			if (!isSubagent(ctx)) bindSession(rt, ctx.sessionManager);
			/* The facts of the worker are read before the launch. A key that
			   does not exist, a retracted key, or too many characters refuses
			   the whole call, so no pane opens. */
			const keys = spawnParams.facts ?? [];
			const read = keys.length > 0 ? snapshotRead(rt.config.stateDir, rt.sessionId, keys) : null;
			if (read && "error" in read) {
				return reply(read.error, { refused: "facts", facts: keys }, true);
			}
			const admitted = await admitLaunch(rt, ctx.sessionManager?.getSessionFile?.());
			if ("refusal" in admitted) return refusalReply(admitted.refusal);
			const acquisition = await acquireTask(rt, admitted.jobId);
			if (!maySupervise(acquisition)) {
				return reply(
					`The task of worker ${admitted.jobId} cannot be acquired: ${acquisition.acquired ? "" : acquisition.reason}`,
					{ acquired: false },
					true,
				);
			}
			const job = await (backend === "agy"
				? spawnAgyWorker(rt, {
						jobId: admitted.jobId,
						task: spawnParams.task,
						cwd: resolve(spawnParams.cwd || ctx.cwd),
						label: spawnParams.label,
						model: spawnParams.model ?? null,
						effort: agyEffort,
						isolated: spawnParams.isolated,
						bypassPermissions: spawnParams.bypassPermissions,
						askBeforeCommands: spawnParams.askBeforeCommands,
						timeoutMs: spawnParams.timeoutMs,
						closePaneOnFinish: spawnParams.closePaneOnFinish,
						facts: read && "texts" in read ? read.texts : null,
					})
				: backend === "claude"
					? spawnClaudeWorker(rt, {
							jobId: admitted.jobId,
							task: spawnParams.task,
							cwd: resolve(spawnParams.cwd || ctx.cwd),
							label: spawnParams.label,
							model: spawnParams.model ?? null,
							sessionId: randomUUID(),
							isolated: spawnParams.isolated,
							timeoutMs: spawnParams.timeoutMs,
							closePaneOnFinish: spawnParams.closePaneOnFinish,
							facts: read && "texts" in read ? read.texts : null,
						})
					: spawnWorker(rt, {
							jobId: admitted.jobId,
							task: spawnParams.task,
							cwd: spawnParams.cwd || ctx.cwd,
							label: spawnParams.label,
							model: spawnParams.model,
							tools: spawnParams.tools,
							thinking,
							advisor: spawnParams.advisor,
							placement,
							isolated: spawnParams.isolated,
							timeoutMs: spawnParams.timeoutMs,
							closePaneOnFinish: spawnParams.closePaneOnFinish,
							facts: read && "texts" in read ? read.texts : null,
						}));

			if (job.status === "failed") {
				settleReportedFailure(rt, job.id);
				const details = { workerId: job.id, status: job.status, error: job.error };
				return reply(`Worker failed to start: ${job.error ?? "unknown error"}`, details, true);
			}

			/* A native backend reports through its own bridge. The
			   supervisor reads the native state instead of the transcript. */
			if (readBackend(job) === "omp") monitorJob(rt, job, deliver);
			else if (readBackend(job) === "agy") monitorAgyJob(rt, job, deliver);
			else monitorNativeJob(rt, job, deliver);

			const lines = [
				`Worker ${job.id} started in pane ${job.paneId}.`,
				`backend: ${backendLabel(readBackend(job))}`,
				params.preset ? `preset: ${params.preset}` : null,
				`cwd: ${job.cwd}`,
				job.model ? `model: ${job.model}` : null,
				job.thinking ? `requested thinking level: ${job.thinking}` : null,
				job.advisor ? "advisor: on" : null,
				job.bypassPermissions ? "bypassPermissions: on" : null,
				job.askBeforeCommands ? "askBeforeCommands: on" : null,
				job.worktreePath ? `isolated worktree: ${job.worktreePath} (branch ${job.worktreeBranch})` : null,
				`transcript: ${job.sessionDir}`,
				"",
				"The worker runs in the background. Its final result is delivered back into this session automatically.",
			].filter((line): line is string => line !== null);
			const notice = commsNoticeLine(comms, rt.config.commsStandard);
			if (notice) lines.push(notice);
			if (shape.verdict === "warn") lines.push(taskShapeLine(shape));

			return reply(lines.join("\n"), {
				workerId: job.id,
				paneId: job.paneId,
				tabId: job.tabId,
				windowId: job.windowId,
				status: job.status,
				backend: readBackend(job),
				cwd: job.cwd,
				transcriptDir: job.sessionDir,
				worktreePath: job.worktreePath,
				...commsDetails(comms),
			});
		},
	});
}

/**
 * The parameters of a spawn that a backend refuses.
 *
 * The parameters of OMP have no meaning for a worker of another CLI. The
 * refusals happen before the launch, so a refused spawn opens no pane.
 *
 * The Antigravity CLI takes the thinking level as the flag `--effort`. The
 * flags `--model` and `--effort` of the program conflict, so a spawn that
 * gives both is refused.
 */

import { type AgyEffort, agyParameterRefusal, readAgyEffort } from "./agy-session.ts";
import { backendLabel, type WorkerBackend } from "./backend.ts";
import type { ThinkingLevel } from "./thinking.ts";

/** The parameters of a spawn that a backend reads. */
export interface SpawnParameterInput {
	/** The tool list of the worker. */
	tools?: string[] | null;
	/** The model of the worker. */
	model?: string | null;
	/** True when the worker runs with the advisor runtime of OMP. */
	advisor?: boolean | null;
	/** True when the worker runs with the permission bypass of the Antigravity CLI. */
	bypassPermissions?: boolean | null;
	/** True when the worker runs with the rule `ask` for every shell command of the Antigravity CLI. */
	askBeforeCommands?: boolean | null;
}

/** The result of the check of the parameters of a spawn. */
export interface SpawnParameterCheck {
	/** The message that refuses the spawn, or null when the spawn may start. */
	message: string | null;
	/** The details of the refusal. */
	details: Record<string, unknown>;
	/** The effort of the Antigravity CLI. Null means that the worker runs at the default of the program. */
	effort: AgyEffort | null;
}

/**
 * Check the parameters of a spawn for its backend.
 *
 * The function returns the message of the refusal and the effort of the
 * Antigravity CLI. A refusal names the parameter and the backend.
 *
 * The parameter `isolated` is the resolved isolation of the spawn. The
 * caller passes the value of the call or the value of the configuration.
 */
export function spawnParameterRefusal(
	backend: WorkerBackend,
	params: SpawnParameterInput,
	thinking: ThinkingLevel | null,
	isolated: boolean,
): SpawnParameterCheck {
	const none: SpawnParameterCheck = { message: null, details: {}, effort: null };

	/* The tool list of an OMP worker has no meaning for a worker of another
	   CLI. */
	if (backend !== "omp" && params.tools?.length) {
		return {
			message: `The tools parameter applies to an OMP worker only. A ${backendLabel(backend)} worker uses the tools of its own CLI.`,
			details: {},
			effort: null,
		};
	}

	/* The advisor runtime of OMP has no meaning for a worker of another CLI. */
	if (backend !== "omp" && params.advisor === true) {
		return {
			message: `The advisor parameter applies to an OMP worker only. A ${backendLabel(backend)} worker has no advisor runtime.`,
			details: {},
			effort: null,
		};
	}

	/* The permission bypass belongs to the Antigravity CLI only. */
	if (backend !== "agy" && params.bypassPermissions === true) {
		return {
			message: `The bypassPermissions parameter applies to an Antigravity CLI worker only. A ${backendLabel(backend)} worker has no permission bypass.`,
			details: {},
			effort: null,
		};
	}

	/* The rule `ask` belongs to the Antigravity CLI only. */
	if (backend !== "agy" && params.askBeforeCommands === true) {
		return {
			message: `The askBeforeCommands parameter applies to an Antigravity CLI worker only. A ${backendLabel(backend)} worker has no such rule.`,
			details: {},
			effort: null,
		};
	}

	/* The bypass approves every call and the rule `ask` shows a box for
	   every shell command. The two choices contradict each other. */
	if (params.askBeforeCommands === true && params.bypassPermissions === true) {
		return {
			message:
				"The askBeforeCommands parameter and the bypassPermissions parameter conflict. " +
				"The first shows a box for every shell command and the second removes every box. Give the spawn one of them.",
			details: { askBeforeCommands: true, bypassPermissions: true },
			effort: null,
		};
	}

	/* The permission bypass removes the box of every tool call. The worker
	   must run in its own worktree, so a mistake stays in the worktree. */
	if (backend === "agy" && params.bypassPermissions === true && !isolated) {
		return {
			message:
				"The bypassPermissions parameter removes the box of every tool call of the worker. " +
				"The worker must run in an isolated worktree, so give the spawn the parameter isolated.",
			details: { bypassPermissions: true, isolated: false },
			effort: null,
		};
	}

	/* The Antigravity CLI takes the thinking level as the flag `--effort`. */
	let effort: AgyEffort | null = null;
	if (backend === "agy" && thinking !== null) {
		const read = readAgyEffort(thinking);
		if (read.refusal) {
			return { message: read.refusal, details: { thinking }, effort: null };
		}
		effort = read.effort;
	}

	/* The flags `--model` and `--effort` of the Antigravity CLI conflict. */
	if (backend === "agy") {
		const conflict = agyParameterRefusal(params.model ?? null, effort);
		if (conflict) {
			return { message: conflict, details: { model: params.model, thinking }, effort };
		}
		return { message: null, details: {}, effort };
	}

	/* The thinking level of an OMP worker has no meaning for a Claude Code
	   worker. */
	if (backend !== "omp" && thinking !== null) {
		return {
			message: `The thinking parameter applies to an OMP worker only. A ${backendLabel(backend)} worker uses the thinking level of its own CLI.`,
			details: { thinking },
			effort: null,
		};
	}

	return none;
}

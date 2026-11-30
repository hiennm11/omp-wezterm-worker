/**
 * The tools that the runtime registers.
 *
 * The runtime holds two kinds of tools. A worker tool is worker-only, so a
 * main session cannot report a task state that it does not own. An owner tool
 * checks the authority of the task before it acts.
 *
 * The definitions live in their own module, so the runtime file stays small.
 */

import type { ToolCtx } from "./host.ts";

/** The result of a call of a tool. */
export interface ToolCallResult {
	content: Array<{ type: string; text: string }>;
	details: Record<string, unknown>;
	isError?: boolean;
}

/** A tool that only a worker process may call. */
export interface WorkerToolDefinition {
	name: string;
	label: string;
	description: string;
	/** The schema of the parameters. The host builds it, so the type is unknown. */
	parameters: unknown;
	/** When the host loads the tool. */
	loadMode?: "essential" | "discoverable";
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		onUpdate?: unknown,
		ctx?: ToolCtx,
	) => Promise<ToolCallResult>;
}

/** A tool that only the owner of a task may call. */
export interface OwnerToolDefinition {
	name: string;
	label: string;
	description: string;
	/** The schema of the parameters. The host builds it, so the type is unknown. */
	parameters: unknown;
	execute: (
		id: string,
		params: Record<string, unknown>,
		signal?: unknown,
		onUpdate?: unknown,
		ctx?: ToolCtx,
	) => Promise<ToolCallResult>;
}

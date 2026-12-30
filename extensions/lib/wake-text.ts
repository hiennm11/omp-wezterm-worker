/**
 * Formatting the wake text sent to the main session for an actionable event.
 *
 * Each condition names only the actions that apply to it. Open permission
 * boxes and dialog stalls never tell the owner to steer the worker.
 */

import type { RunBackend } from "./backend.ts";
import { formatRateLimit } from "./claude-rate-limit.ts";
import type { WorkerEvent } from "./events.ts";
import type { PaneRuntime } from "./pane-runtime.ts";
import { formatCompletionBlocked } from "./report-decision.ts";

/** The worker that an event names. */
export interface EventWorker {
	id: string;
	label: string;
	startedAt: number;
	paneId?: string | null;
	runtime?: PaneRuntime | null;
	backend?: RunBackend;
}

const ACK_OPEN_REQUEST = "wezterm_worker_ack records the handling and does not answer the box.";

/** Describe the lost calls of an `execution_loss` event. */
function formatExecutionLoss(payload: string | null): string {
	if (payload !== null) {
		try {
			const parsed = JSON.parse(payload) as { count?: unknown };
			if (typeof parsed.count === "number" && Number.isFinite(parsed.count) && parsed.count > 0) {
				return `The worker stopped with ${parsed.count} lost call(s).`;
			}
		} catch {
			/* fall through to the generic line */
		}
	}
	return "The worker stopped with lost calls.";
}

/** Extract the dialog label and trailing pane lines of a `dialog_stall` event, or null. */
function formatDialogStall(payload: string | null): string | null {
	if (payload === null) return null;
	try {
		const parsed = JSON.parse(payload) as { dialog?: unknown; tail?: unknown };
		const dialog =
			typeof parsed.dialog === "string" && parsed.dialog.trim().length > 0 ? parsed.dialog : null;
		const tail = typeof parsed.tail === "string" && parsed.tail.trim().length > 0 ? parsed.tail : null;
		if (dialog !== null && tail !== null) return `The pane shows a dialog (${dialog}):\n${tail}`;
		if (tail !== null) return `The pane shows a question dialog:\n${tail}`;
		if (dialog !== null) return `The worker waits at a dialog (${dialog}).`;
	} catch {
		/* fall through */
	}
	return null;
}

interface PermissionRequestFields {
	tool: string | null;
	command: string | null;
	question: string | null;
}

function parsePermissionRequest(payload: string | null): PermissionRequestFields {
	if (payload === null) return { tool: null, command: null, question: null };
	try {
		const parsed = JSON.parse(payload) as { tool?: unknown; command?: unknown; question?: unknown };
		const read = (value: unknown) => (typeof value === "string" && value.trim().length > 0 ? value : null);
		return {
			tool: read(parsed.tool),
			command: read(parsed.command),
			question: read(parsed.question),
		};
	} catch {
		return { tool: null, command: null, question: null };
	}
}

function formatPermissionRequestDetail(fields: PermissionRequestFields): string | null {
	const parts: string[] = [];
	if (fields.tool !== null) parts.push(`Tool: ${fields.tool}.`);
	if (fields.question !== null) parts.push(`Question: ${fields.question}`);
	else if (fields.command !== null) parts.push(`Command: ${fields.command}`);
	return parts.length > 0 ? parts.join(" ") : null;
}

function formatPermissionBoxDetail(payload: string | null): string | null {
	if (payload === null) return null;
	try {
		const parsed = JSON.parse(payload) as { command?: unknown };
		if (typeof parsed.command === "string" && parsed.command.trim().length > 0) {
			return `Command: ${parsed.command}`;
		}
	} catch {
		/* fall through */
	}
	return null;
}

function paneTarget(worker: EventWorker): string {
	return worker.paneId ? `pane ${worker.paneId}` : "the pane";
}

function actionLines(event: WorkerEvent, worker: EventWorker, request: PermissionRequestFields): string[] {
	const pane = paneTarget(worker);
	if (event.condition === "permission_request") {
		if (request.tool === "AskUserQuestion") {
			return [
				"Read the worker with wezterm_worker_peek.",
				`A person must answer in ${pane}. Do not steer.`,
				ACK_OPEN_REQUEST,
			];
		}
		if (request.tool === "Bash" && worker.runtime === "herdr") {
			return [
				"Read the box with wezterm_worker_peek first, because a hook can change the command.",
				`Answer with wezterm_worker_answer_permission, or a person must answer in ${pane}. Do not steer.`,
				ACK_OPEN_REQUEST,
			];
		}
		return [
			"Read the worker with wezterm_worker_peek.",
			`A person must answer in ${pane}. Do not steer.`,
			ACK_OPEN_REQUEST,
		];
	}
	if (event.condition === "permission_box") {
		return [
			"Read the worker with wezterm_worker_peek.",
			"Answer the permission box with wezterm_worker_answer_permission.",
			ACK_OPEN_REQUEST,
		];
	}
	if (event.condition === "dialog_stall") {
		return [
			"Read the worker with wezterm_worker_peek.",
			`A person must answer in ${pane}. Do not steer.`,
			"Record the handling with wezterm_worker_ack.",
		];
	}
	return [
		"Read the worker with wezterm_worker_peek.",
		"Steer the worker with wezterm_worker_steer.",
		"Record the handling with wezterm_worker_ack.",
	];
}

/**
 * The text of a wake.
 *
 * The text names the worker, the condition, the run time and the event id. It
 * names the actions that apply to the condition. It holds no result text, and
 * it never tells the worker to continue.
 */
export function formatWake(event: WorkerEvent, worker: EventWorker, now: number): string {
	const seconds = Math.max(0, Math.round((now - worker.startedAt) / 1000));
	const lines = [
		`Worker ${worker.id} (${worker.label}) needs your attention.`,
		`The condition is ${event.condition}. The run time is ${seconds} seconds. The event id is ${event.id}.`,
	];
	const request =
		event.condition === "permission_request"
			? parsePermissionRequest(event.payload)
			: { tool: null, command: null, question: null };
	if (event.condition === "rate_limited") lines.push(formatRateLimit(event.payload));
	if (event.condition === "completion_blocked") lines.push(formatCompletionBlocked(event.payload));
	if (event.condition === "execution_loss") lines.push(formatExecutionLoss(event.payload));
	if (event.condition === "dialog_stall") {
		const dialog = formatDialogStall(event.payload);
		if (dialog !== null) lines.push(dialog);
	}
	if (event.condition === "permission_request") {
		const detail = formatPermissionRequestDetail(request);
		if (detail !== null) lines.push(detail);
	}
	if (event.condition === "permission_box") {
		const detail = formatPermissionBoxDetail(event.payload);
		if (detail !== null) lines.push(detail);
	}
	lines.push(...actionLines(event, worker, request));
	return lines.join("\n");
}

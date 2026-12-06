/**
 * A test host for the extension.
 *
 * The extension registers its tools with the host. The host records them, so
 * a test can call a tool the same way the agent calls it.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentDescriptor } from "../extensions/lib/host.ts";

export { answerAfterLastUser, readTranscript, type TranscriptMessage } from "./transcript-helpers.ts";

import { workerProcessesRunning } from "./worker-processes.ts";

export { workerProcessesRunning };

import { removeDir } from "./remove-dir.ts";

export { removeDir };

import extension, { RUNTIME } from "../extensions/wezterm-worker.ts";
import { sessionContext } from "./session-context.ts";

export { RUNTIME, sessionContext };

/**
 * A task that keeps the worker busy until the test cancels it.
 *
 * A worker that finished is no longer active, and its pane may be gone. A
 * task that only counts ends in less than a minute on a fast model, so a
 * test that needs a live worker cannot use it. A wait in the shell outlasts
 * the test, and the cleanup cancels the worker.
 */
export const BUSY_TASK =
	"Run the shell command `sleep 600` with the bash tool and wait until it ends. " +
	"Do not write a file and do not run another command. Then reply with the word DONE.";

/**
 * The name of the file that releases a worker.
 *
 * The file lives in the worktree of the worker, so a test releases one worker
 * without touching the other.
 */
export const RELEASE_FILE = "release.txt";

/**
 * A task that keeps the worker busy until the test writes the file of the
 * release.
 *
 * A worker that waits for a file ends when the test says so. The test
 * therefore controls the lifetime of the worker. A task that only counts ends
 * on its own, so two such workers overlap only when the machine is fast
 * enough. The wait in the shell ends when the file arrives.
 */
export function gatedTask(task: string): string {
	return (
		`Wait for the file ${RELEASE_FILE} in the current working directory. ` +
		`Run the shell command \`while [ ! -f ${RELEASE_FILE} ]; do sleep 1; done\` with the bash tool ` +
		"and wait until it ends. Do not write a file before that command ends. " +
		task
	);
}

export interface ToolResult {
	content: Array<{ type: string; text: string }>;
	details?: unknown;
	isError?: boolean;
}

export interface ToolDef {
	name: string;
	execute: (
		id: string,
		args: unknown,
		signal: unknown,
		onUpdate: unknown,
		ctx: {
			cwd: string;
			sessionManager?: { getSessionId: () => string | undefined };
			agent?: AgentDescriptor;
		},
	) => Promise<ToolResult>;
}

export interface EventHandler {
	event: string;
	handler: (event: unknown, ctx: unknown) => void | Promise<void>;
}

export interface TestHost {
	tools: Map<string, ToolDef>;
	handlers: EventHandler[];
	delivered: string[];
	labels: string[];
	/** The error messages that the extension sent to the host logger. */
	loggedErrors: string[];
	/** The messages that the extension sent to the host logger at the info level. */
	loggedInfos: string[];
	/** The names of the slash commands that the extension registered. */
	commands: string[];
	stateDir: string;
	/** The panes that this host created. */
	panes: Set<string>;
	/** The ids of the workers that this host started or resumed. */
	workers: Set<string>;
	/** Run every handler for one event. */
	fire(event: string, ctx: unknown): Promise<void>;
	/** Call a tool by name. */
	call(name: string, args: Record<string, unknown>): Promise<ToolResult>;
	/** The text of a tool result. */
	text(result: ToolResult): string;
	/** Close the panes that this host created and remove the state directory. */
	cleanup(): Promise<void>;
}

/** A schema object that accepts anything. The host validates the arguments. */
function schema(): Record<string, unknown> {
	const self: Record<string, unknown> = {};
	self.optional = () => self;
	self.describe = () => self;
	return self;
}

/** Close a pane. A pane that is already gone is not an error. */
export function closePane(paneId: string): void {
	try {
		execFileSync("herdr", ["pane", "close", paneId], {
			stdio: "ignore",
			windowsHide: true,
		});
	} catch {
		/* the pane may already be gone */
	}
}

/** The pane ids that Herdr reports now. */
export function currentPanes(): string[] {
	try {
		const out = execFileSync("herdr", ["pane", "list"], {
			encoding: "utf8",
			windowsHide: true,
		});
		const reply = JSON.parse(out) as { result?: { panes?: Array<{ pane_id: string }> } };
		return (reply.result?.panes ?? []).map((p) => p.pane_id);
	} catch {
		return [];
	}
}

/**
 * Close the panes and wait for them to go.
 *
 * The worker process needs a moment to exit after its pane closes. The
 * directory that the worker used cannot be removed until then.
 */
export async function closePanesAndWait(paneIds: Iterable<string>, timeoutMs = 30_000): Promise<void> {
	const ids = [...paneIds];
	for (const paneId of ids) closePane(paneId);
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		const open = currentPanes();
		if (ids.every((id) => !open.includes(id))) return;
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
}

/**
 * Build a host with the extension loaded.
 *
 * `stateDir` holds the registry and the transcripts. The environment is set
 * before the extension reads its config.
 *
 * The host names a config file inside the state directory. No file exists at
 * that path, so the host uses the defaults. The test then does not depend on
 * the config file of the user.
 *
 * The runtime lives at module scope, so every host of one test file shares
 * the counter of launches of the current request. Each host stands for a new
 * main session, so the host starts a new request. Without this, the fourth
 * launch of one test file meets the default limit of three launches.
 */
export function createHost(options: {
	stateDir?: string;
	cwd: string;
	sessionId?: string;
	agent?: AgentDescriptor;
}): TestHost {
	const stateDir = options.stateDir ?? mkdtempSync(join(tmpdir(), "wt-host-"));
	process.env.OMP_WORKER_STATE_DIR = stateDir;
	process.env.OMP_WORKER_CONFIG_FILE = join(stateDir, "wezterm-worker.json");

	const host: TestHost = {
		tools: new Map(),
		handlers: [],
		delivered: [],
		labels: [],
		loggedErrors: [],
		loggedInfos: [],
		commands: [],
		stateDir,
		panes: new Set(),
		workers: new Set(),
		async fire(event, ctx) {
			for (const entry of host.handlers) {
				if (entry.event === event) await entry.handler({}, ctx);
			}
		},
		async call(name, args) {
			const tool = host.tools.get(name);
			if (!tool) throw new Error(`The extension did not register the tool ${name}`);
			const sessionManager = options.sessionId ? { getSessionId: () => options.sessionId } : undefined;
			const result = await tool.execute("test", args, undefined, undefined, {
				cwd: options.cwd,
				sessionManager,
				agent: options.agent,
			});
			// Remember every pane the extension created, so the cleanup can
			// close it. A worker process holds its directory open.
			if (name === "wezterm_spawn_worker" || name === "wezterm_worker_resume") {
				const paneId = detailString(result.details, "paneId");
				if (paneId !== null) host.panes.add(paneId);
				const workerId = detailString(result.details, "workerId");
				if (workerId !== null) host.workers.add(workerId);
			}
			return result;
		},
		text(result) {
			return result.content.map((c) => c.text).join("\n");
		},
		async cleanup() {
			// The extension runtime is shared by every host in one test file.
			// Cancel each worker first, so a running job does not block the
			// next spawn through maxActiveWorkers. A finished worker answers
			// with an error, which does not matter here.
			const workers = [...host.workers];
			host.workers.clear();
			for (const workerId of workers) {
				await host.call("wezterm_worker_cancel", { workerId });
			}
			// A worker process holds its working directory open. Close its pane
			// first and wait for the pane to go, so the process can let go of
			// the directory.
			const panes = [...host.panes];
			host.panes.clear();
			await closePanesAndWait(panes);
			// The worker process needs a moment to end after its pane closed.
			// The wait names the session directory of this test, so a worker of
			// another test cannot hold this test up.
			await waitFor(() => !workerProcessesRunning([join(stateDir, "sessions")]), 30_000, 250);
			// The shutdown handler closes the database handle. Windows cannot
			// remove a file that a process holds open.
			await host.fire("session_shutdown", sessionContext(options.cwd));
			await removeDir(stateDir);
		},
	};

	const pi = {
		registerTool(def: ToolDef) {
			host.tools.set(def.name, def);
		},
		registerCommand(name: string) {
			host.commands.push(name);
		},
		on(event: string, handler: (event: unknown, ctx: unknown) => void | Promise<void>) {
			host.handlers.push({ event, handler });
		},
		setLabel(label: string) {
			host.labels.push(label);
		},
		logger: {
			info(message: string) {
				host.loggedInfos.push(message);
			},
			warn() {},
			error(message: string) {
				host.loggedErrors.push(message);
				console.error("[extension]", message);
			},
		},
		sendUserMessage(text: string) {
			host.delivered.push(text);
		},
		sendMessage(text: string) {
			host.delivered.push(text);
		},
		zod: {
			string: () => schema(),
			number: () => schema(),
			boolean: () => schema(),
			array: () => schema(),
			object: () => schema(),
		},
	};

	extension(pi as never);
	// The `input` event starts a new request. The handler is synchronous.
	for (const entry of host.handlers) {
		if (entry.event === "input") entry.handler({}, {});
	}
	return host;
}

/**
 * Read a string field from the details of a tool result.
 *
 * The details are `unknown`, because the tool decides the shape. This reads
 * one field and checks it at runtime, so a wrong shape fails in the test
 * instead of failing silently.
 */
export function detailString(details: unknown, field: string): string | null {
	if (details === null || typeof details !== "object") return null;
	const record = details as Record<string, unknown>;
	if (!(field in record)) return null;
	const value = record[field];
	return typeof value === "string" ? value : null;
}

/** Read a number field from the details of a tool result. */
export function detailNumber(details: unknown, field: string): number | null {
	if (details === null || typeof details !== "object") return null;
	const record = details as Record<string, unknown>;
	if (!(field in record)) return null;
	const value = record[field];
	return typeof value === "number" ? value : null;
}

/** Read a boolean field from the details of a tool result. */
export function detailBoolean(details: unknown, field: string): boolean | null {
	if (details === null || typeof details !== "object") return null;
	const record = details as Record<string, unknown>;
	if (!(field in record)) return null;
	const value = record[field];
	return typeof value === "boolean" ? value : null;
}

/** Wait for a condition. Returns false when the condition never holds. */
export async function waitFor(
	condition: () => boolean | Promise<boolean>,
	timeoutMs = 30_000,
	stepMs = 250,
): Promise<boolean> {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await condition()) return true;
		await new Promise((resolve) => setTimeout(resolve, stepMs));
	}
	return await condition();
}

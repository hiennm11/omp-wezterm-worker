/**
 * The worker runtime: the state and the services every module shares.
 *
 * One runtime lives at module scope in the extension entry. Child sessions
 * rebind the extension factory but must observe the same job registry, so the
 * state cannot live inside the factory.
 *
 * Modules receive the runtime as an argument. A test builds a runtime with a
 * fake `exec` and needs no real process.
 */

import { type AgentStartBound, DEFAULT_AGENT_START_BOUND } from "./agent-start.ts";
import type { AgyRunState } from "./agy-run-state.ts";
import type { BridgeState } from "./claude-bridge.ts";
import type { ClaudeRunState } from "./claude-run-state.ts";
import { DEFAULT_CONFIG, type WorkerConfig } from "./config.ts";
import { databaseFile, isDatabaseLockedError, type LifecycleDb, openDatabase } from "./db.ts";
import { LAYOUT_APPLY_VERB, runLayoutApply } from "./herdr-layout.ts";
import type { Job } from "./job.ts";
import { DEFAULT_DELIVERY_BOUND, type DeliveryBound } from "./launch-delivery.ts";
import { type PaneRuntime, selectPaneRuntime, workspaceOf } from "./pane-runtime.ts";
import { type RunFn, type RunResult, run } from "./process.ts";
import { loadRuns, persistRuns } from "./runs.ts";
import { createSessionRecoveryState, type SessionRecoveryState } from "./session-recovery.ts";
import type { OwnerToolDefinition, WorkerToolDefinition } from "./tool-definition.ts";
import { evictJobTranscripts, type TranscriptCache } from "./transcript-cache.ts";
import { isProcessAlive } from "./wezterm-instance.ts";
import type { PendingWriteStep } from "./write-retry.ts";

/** How long all polls of the session pause after one lock error, in milliseconds. */
export const POLL_LOCK_PAUSE_MS = 5000;

/**
 * Managed timers.
 *
 * OMP runs extensions in-process with no isolation: a raw `setInterval`
 * callback that throws becomes a process-level `uncaughtException` and tears
 * the whole session down. Every background poll therefore goes through the
 * host's `ctx.setInterval`, which contains the failure, and every callback
 * carries its own try/catch as a second line of defence.
 */
export interface TimerHost {
	setInterval: (fn: () => void, ms: number) => NodeJS.Timeout;
}

export interface WorkerRuntime {
	/** Replaced on every factory bind so a session picks up the current file and env values. */
	config: WorkerConfig;
	readonly jobs: Map<string, Job>;
	readonly monitors: Map<string, NodeJS.Timeout>;
	/** Errors raised inside a background poll, waiting to be reported through the host logger. */
	readonly errors: string[];
	timers: TimerHost;
	nextJobId: () => string;
	/** Write the registry of this session to disk. */
	persist: () => void;
	/** Read the registry of this session from disk. */
	readRegistry: () => { finished: Job[]; alive: Job[] };
	/** Open the lifecycle database of this state directory, once. */
	openDb: () => LifecycleDb;
	/**
	 * Close the lifecycle database.
	 *
	 * The database holds a file lock. A test that removes the state
	 * directory must close the handle first.
	 */
	closeDb: () => void;
	exec: RunFn;
	/**
	 * The seam of the pane runtime. The extension calls Herdr through it.
	 *
	 * The verb `layout:apply` carries a layout request. Herdr 0.9.5 has no
	 * `layout` command in its CLI, so that verb goes to the socket API.
	 */
	herdr: (args: string[], env?: NodeJS.ProcessEnv) => Promise<RunResult>;
	/**
	 * The seam of the WezTerm pane runtime.
	 *
	 * The seam runs the `wezterm` program with the verb `cli`, so the
	 * arguments of the caller are the arguments of the CLI.
	 */
	wezterm: (args: string[], env?: NodeJS.ProcessEnv) => Promise<RunResult>;
	isProcessAlive: (pid: number) => boolean;
	readonly verifiedWeztermJobs: Set<string>;
	/**
	 * The pane runtime of this process, or null when no runtime exists.
	 *
	 * The value is read once on every factory bind, so a session picks up the
	 * current file and env values.
	 */
	paneRuntime: PaneRuntime | null;
	/**
	 * The pane and the workspace of the main session. A new tab belongs to
	 * that workspace, and a split goes next to that pane.
	 */
	sourcePaneId: string | null;
	sourceWorkspaceId: string | null;
	git: (cwd: string, args: string[]) => Promise<RunResult>;
	/** Start a poll. A throw inside the callback is recorded and the poll keeps running. */
	startInterval: (fn: () => void, ms: number) => NodeJS.Timeout;
	stopMonitor: (jobId: string) => void;
	/** Epoch ms until which poll callbacks skip work after a database lock error. */
	pollPausedUntil: number;
	/** Pause all polls of this session for `POLL_LOCK_PAUSE_MS` after a lock error. */
	pausePolls: () => void;
	/** Named post-end write steps waiting to retry after a database lock error. */
	readonly pendingWrites: Map<string, PendingWriteStep>;
	/** Timer driving deferred write retries, or null when `pendingWrites` is empty. */
	writeRetryTimer: NodeJS.Timeout | null;
	/** Session recovery and registry load state. */
	readonly recovery: SessionRecoveryState;
	/** How long a stop waits for the pane list to show the pane gone. */
	stopConfirm: { attempts: number; intervalMs: number };
	/**
	 * The bound of the wait for the proof that a worker took its task.
	 */
	deliveryBound: DeliveryBound;
	/**
	 * The bound of the wait for the shell of a new pane.
	 */
	agentStartBound: AgentStartBound;
	/** Ids of the workers with a stop in flight. */
	readonly stopping: Set<string>;
	/** Ids of the workers launched since the last user prompt. */
	requestLaunches: string[];
	/** The lifecycle database of this state directory. */
	db: LifecycleDb | null;
	/** The file of the open database handle. */
	dbFile: string | null;
	/** The session file of the calling session, when the host gives one. */
	sessionFile: string | null;
	/** The stable identity of the calling session, when the host gives one. */
	sessionId: string | null;
	/**
	 * Put a text into the main session and start a turn.
	 *
	 * The function returns the name of the channel that carried the text. A
	 * runtime without a host returns `none`, and the caller sends no message.
	 */
	sendToMainSession: (text: string) => "sendUserMessage" | "sendMessage" | "none";
	/**
	 * The tools that a worker process may call.
	 *
	 * A worker is a separate OMP process. It must not supervise other
	 * workers. It may only report the state of its own task.
	 */
	readonly workerTools: Map<string, WorkerToolDefinition>;
	/** Register a tool that only a worker process may call. */
	registerWorkerTool: (definition: WorkerToolDefinition) => void;
	/**
	 * The tools that only the owner of a task may call.
	 *
	 * The owner is the main session that holds the authority of a task.
	 * Every owner tool checks that authority before it acts.
	 */
	readonly ownerTools: Map<string, OwnerToolDefinition>;
	/** Register a tool that only the owner of a task may call. */
	registerOwnerTool: (definition: OwnerToolDefinition) => void;
	/** The id of this process. It identifies the process incarnation of an owner. */
	processId: number;
	/** The start time of this process, read once on the first claim. Null until then. */
	processStartedAt: string | null;
	/** The role of this process. A worker never supervises another worker. */
	role: "main" | "worker";
	/**
	 * Read the lease of a session.
	 *
	 * The answer is true when a process holds the lease, false when the
	 * lease is free, and null when the host cannot answer.
	 */
	sessionLeaseHeld: (sessionId: string) => Promise<boolean | null>;
	/**
	 * The external actions that started and did not settle yet.
	 *
	 * The release reads this list. It waits for every action before it moves
	 * the authority to another session.
	 */
	readonly pendingActions: Set<string>;
	/**
	 * Run an external action under the operation gate.
	 *
	 * The gate serializes the start of an action and the move into the
	 * releasing phase. An action that starts after the release waits for the
	 * action that started before it.
	 */
	runAction: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
	/**
	 * The bridges of the runs that talk to a native backend.
	 *
	 * A run with a native backend owns one bridge. The bridge holds the
	 * observations of the run and the commands of the owner.
	 */
	readonly bridges: Map<string, BridgeState>;
	/**
	 * The native state of the runs that talk to Claude Code.
	 *
	 * A run with a Claude backend owns one state. The state holds the
	 * current cycle, the open calls and the open permission requests.
	 */
	readonly claudeStates: Map<string, ClaudeRunState>;
	/**
	 * The state of the runs that talk to the Antigravity CLI.
	 *
	 * A run with the backend `agy` owns one state. The state holds the open
	 * calls and the activity of the run.
	 */
	readonly agyStates: Map<string, AgyRunState>;
	/** Parsed transcript cache, keyed by file path. */
	readonly transcriptCache: TranscriptCache;
}

/**
 * Resolve the pane runtime of a runtime.
 *
 * The entry calls the function on every factory bind, so a session picks up
 * the current file and env values. The value is read once per bind, so every
 * worker of that session uses the same runtime.
 */
export function bindPaneRuntime(rt: WorkerRuntime): void {
	rt.paneRuntime = selectPaneRuntime(process.env, rt.config.runtime);
	rt.sourcePaneId = process.env.HERDR_PANE_ID ?? null;
	rt.sourceWorkspaceId = process.env.HERDR_WORKSPACE_ID ?? workspaceOf(rt.sourcePaneId);
}

export function createRuntime(exec: RunFn = run): WorkerRuntime {
	let sequence = 0;
	let runSnapshots = new WeakMap<Job, string>();
	const rt: WorkerRuntime = {
		config: { ...DEFAULT_CONFIG },
		jobs: new Map(),
		monitors: new Map(),
		errors: [],
		stopConfirm: { attempts: 20, intervalMs: 250 },
		deliveryBound: { ...DEFAULT_DELIVERY_BOUND },
		agentStartBound: { ...DEFAULT_AGENT_START_BOUND },
		stopping: new Set(),
		requestLaunches: [],
		db: null,
		dbFile: null,
		sessionFile: null,
		sessionId: null,
		sendToMainSession: () => "none",
		workerTools: new Map(),
		ownerTools: new Map(),
		processId: process.pid,
		processStartedAt: null,
		role: "main",
		sessionLeaseHeld: async () => null,
		pendingActions: new Set(),
		bridges: new Map(),
		claudeStates: new Map(),
		agyStates: new Map(),
		verifiedWeztermJobs: new Set(),
		transcriptCache: new Map(),
		pollPausedUntil: 0,
		pausePolls() {
			const until = Date.now() + POLL_LOCK_PAUSE_MS;
			if (until > rt.pollPausedUntil) rt.pollPausedUntil = until;
		},
		pendingWrites: new Map(),
		writeRetryTimer: null,
		recovery: createSessionRecoveryState(),
		async runAction<T>(name: string, fn: () => Promise<T>): Promise<T> {
			rt.pendingActions.add(name);
			try {
				return await fn();
			} finally {
				rt.pendingActions.delete(name);
			}
		},
		timers: {
			setInterval: (fn, ms) => {
				const timer = setInterval(fn, ms);
				timer.unref?.();
				return timer;
			},
		},
		nextJobId() {
			sequence += 1;
			return `wz-${Date.now().toString(36)}-${sequence.toString(36)}`;
		},
		persist() {
			const db = rt.openDb();
			persistRuns(db, rt.sessionId, rt.jobs.values(), runSnapshots);
		},
		readRegistry() {
			const db = rt.openDb();
			return loadRuns(db, runSnapshots);
		},
		openDb() {
			// The state directory can change when a test host replaces it. A
			// handle for another directory must not be reused.
			const file = databaseFile(rt.config.stateDir);
			if (rt.db && rt.dbFile === file) return rt.db;
			rt.db?.close();
			rt.db = openDatabase(file);
			rt.dbFile = file;
			runSnapshots = new WeakMap();
			return rt.db;
		},
		closeDb() {
			rt.db?.close();
			rt.db = null;
			rt.dbFile = null;
			rt.pollPausedUntil = 0;
			rt.recovery.registryLoaded = false;
			rt.recovery.registryStateDir = null;
			rt.recovery.restoredAlive = [];
			runSnapshots = new WeakMap();
		},
		registerWorkerTool(definition) {
			rt.workerTools.set(definition.name, definition);
		},
		registerOwnerTool(definition) {
			rt.ownerTools.set(definition.name, definition);
		},
		exec,
		paneRuntime: selectPaneRuntime(process.env, DEFAULT_CONFIG.runtime),
		sourcePaneId: process.env.HERDR_PANE_ID ?? null,
		sourceWorkspaceId: process.env.HERDR_WORKSPACE_ID ?? workspaceOf(process.env.HERDR_PANE_ID ?? null),
		herdr: async (args, env) => {
			if (args[0] === LAYOUT_APPLY_VERB) return runLayoutApply(args[1] ?? "{}");
			return exec(rt.config.herdrBin, args, undefined, env);
		},
		wezterm: async (args, env) => exec(rt.config.weztermBin, ["cli", ...args], undefined, env),
		isProcessAlive,
		git: (cwd, args) => exec("git", args, cwd),
		startInterval(fn, ms) {
			return rt.timers.setInterval(() => {
				if (Date.now() < rt.pollPausedUntil) return;
				try {
					fn();
				} catch (e) {
					// A failed poll must never end the session.
					rt.errors.push(e instanceof Error ? e.message : String(e));
					if (isDatabaseLockedError(e)) rt.pausePolls();
				}
			}, ms);
		},
		stopMonitor(jobId) {
			for (const key of [jobId, `${jobId}:reports`]) {
				const timer = rt.monitors.get(key);
				if (!timer) continue;
				clearInterval(timer);
				rt.monitors.delete(key);
			}
			const job = rt.jobs.get(jobId);
			if (job) evictJobTranscripts(rt.transcriptCache, job);
		},
	};
	return rt;
}

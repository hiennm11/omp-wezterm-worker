/**
 * Declined call settlement in the Claude Code mod.
 *
 * The tests load the real hook files of the mod and verify that a declined
 * permission box or a dismissed question settles through session.append or
 * through the turn boundary backstop without settling a running subagent.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import {
	type ModDollar,
	type ModEvent,
	type ModHandler,
	type ModMatcher,
	type ModOn,
	register,
} from "../extensions/claude-mod/hooks/register.js";

/** One handler of the mod. */
type Handler = ModHandler;

/** The address that the launch gives to the worker. */
const LAUNCH_URL = "http://127.0.0.1:9999";
/** The token that the launch gives to the worker. */
const LAUNCH_TOKEN = "token-1";

/** The response of a fake fetch. */
interface FetchResponse {
	ok: boolean;
	status: number;
	text: string;
}

/** The dollar of the fake host. */
type FakeDollar = ModDollar & {
	http: {
		fetch: (url: string, options?: { body?: string }) => Promise<FetchResponse>;
	};
	env: { get: (name: string) => Promise<string | null> };
	fs: {
		read: (path: string) => Promise<string | null>;
		write: (path: string, text: string) => Promise<void>;
	};
	session: { id: () => Promise<string | null> };
	tool: { register: () => Promise<void> };
	clock: { every: (ms: number, fn: () => Promise<void>) => Promise<void> };
	prompt: { submit: (input: { text: string }) => Promise<{ drop?: string | null }> };
};

/** The state that the fake host exposes to a test. */
interface FakeHost {
	command: { id: string; text: string } | null;
	commandResults: Array<{ id: string; phase: string; error: string | null }>;
}

/** One mod instance with its handlers ready. */
interface Mod {
	handler(event: string): Handler;
	dollar: FakeDollar;
	observations(): Array<{ source: string; payload: Record<string, unknown> }>;
	poll(): Promise<void>;
}

/** Start the real mod against a fake host. */
async function startMod(host: FakeHost): Promise<Mod> {
	const handlers = new Map<string, Handler>();
	const observations: Array<{ source: string; payload: Record<string, unknown> }> = [];
	let pollFn: (() => Promise<void>) | null = null;
	const on: ModOn = (event: string, matcher: ModMatcher | ModHandler | undefined, handler?: ModHandler) => {
		if (typeof matcher === "function") {
			handlers.set(event, matcher);
			return;
		}
		handlers.set(`${event}:${matcher?.tool ?? ""}`, handler as Handler);
	};
	register(on);
	const env: Record<string, string> = {
		WEZTERM_WORKER_URL: LAUNCH_URL,
		WEZTERM_WORKER_TOKEN: LAUNCH_TOKEN,
		WEZTERM_WORKER_RUN_ID: "run-1",
		WEZTERM_WORKER_HANDOVER: "/tmp/handover.json",
	};
	const dollar: FakeDollar = {
		env: { get: async (name: string) => env[name] ?? null },
		http: {
			fetch: async (url: string, options?: { body?: string }) => {
				if (url.includes("/commands")) {
					const command = host.command;
					host.command = null;
					return { ok: true, status: 200, text: JSON.stringify(command ? { command } : {}) };
				}
				const body = options?.body ? JSON.parse(options.body) : {};
				if (url.includes("/command-results")) {
					host.commandResults.push({
						id: body.id,
						phase: body.phase,
						error: body.error ?? null,
					});
					return { ok: true, status: 202, text: "{}" };
				}
				observations.push({ source: body.source, payload: body.payload ?? {} });
				return { ok: true, status: 202, text: "{}" };
			},
		},
		fs: {
			read: async () => null,
			write: async () => undefined,
		},
		session: { id: async () => "session-1" },
		tool: { register: async () => undefined },
		clock: {
			every: async (_ms: number, fn: () => Promise<void>) => {
				pollFn = fn;
			},
		},
		prompt: { submit: async () => ({}) },
	};
	const start = handlers.get("session.start");
	assert.ok(start, "the mod registers a session start handler");
	await start(dollar, { cwd: "/repo", isInteractive: true }, () => undefined);
	return {
		handler(event) {
			const fn = handlers.get(event);
			assert.ok(fn, `the mod registers a handler for ${event}`);
			return fn;
		},
		dollar,
		observations: () => observations,
		poll: async () => {
			assert.ok(pollFn, "the mod registers a poll");
			await pollFn();
		},
	};
}

/** Open a tool call whose next promise never settles, matching a declined box. */
function openHangingCall(mod: Mod, callId: string, tool: string, agentId?: string): void {
	const never = new Promise<void>(() => undefined);
	void mod.handler("tool.call")(
		mod.dollar,
		{ tool_use_id: callId, tool, ...(agentId ? { agentId } : {}) } as ModEvent,
		() => never,
	);
}

test("session.append tool-result with is_error settles a declined call and unblocks steer", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	await mod.handler("turn.start")(mod.dollar, { turnId: "turn-1", text: "run" }, () => undefined);
	openHangingCall(mod, "call-1", "Bash");
	await mod.handler("tool.check")(
		mod.dollar,
		{ tool_use_id: "call-1", tool: "Bash" } as ModEvent,
		async () => ({ decision: "ask" }),
	);
	await mod.handler("session.append")(
		mod.dollar,
		{
			uuid: "row-1",
			door: "tool-result",
			origin: { kind: "tool", tool: "Bash" },
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "call-1",
						is_error: true,
						content: "The user doesn't want to proceed with this tool use. The tool use was rejected.",
					},
				],
			},
		} as ModEvent,
		() => undefined,
	);

	const settled = mod
		.observations()
		.find((o) => o.source === "tool.call.settled" && o.payload.callId === "call-1");
	assert.ok(settled, "the mod emits tool.call.settled for the declined call");
	assert.equal(settled.payload.denied, true);
	assert.equal(settled.payload.isError, true);

	host.command = { id: "cmd-1", text: "keep going" };
	await mod.poll();
	assert.equal(
		host.commandResults.some((r) => r.id === "cmd-1" && r.phase === "accepted"),
		true,
	);
});

test("turn.complete clears a declined call when session.append was skipped", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	await mod.handler("turn.start")(mod.dollar, { turnId: "turn-1", text: "run" }, () => undefined);
	openHangingCall(mod, "call-2", "AskUserQuestion");
	await mod.handler("tool.check")(
		mod.dollar,
		{ tool_use_id: "call-2", tool: "AskUserQuestion" } as ModEvent,
		async () => ({ decision: "ask" }),
	);
	await mod.handler("turn.complete")(mod.dollar, { turnId: "turn-1", reason: "answer" }, () => undefined);

	host.command = { id: "cmd-2", text: "continue" };
	await mod.poll();
	assert.equal(
		host.commandResults.some((r) => r.id === "cmd-2" && r.phase === "accepted"),
		true,
	);
});

test("turn.complete of the main agent keeps a running subagent approval open", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	await mod.handler("turn.start")(mod.dollar, { turnId: "turn-1", text: "run" }, () => undefined);
	openHangingCall(mod, "call-sub", "Bash", "sub-1");
	await mod.handler("tool.check")(
		mod.dollar,
		{ tool_use_id: "call-sub", tool: "Bash", agentId: "sub-1" } as ModEvent,
		async () => ({ decision: "ask" }),
	);
	await mod.handler("turn.complete")(mod.dollar, { turnId: "turn-1", reason: "answer" }, () => undefined);

	host.command = { id: "cmd-3", text: "should refuse" };
	await mod.poll();
	assert.equal(
		host.commandResults.some((r) => r.id === "cmd-3" && r.phase === "refused"),
		true,
	);

	/* Clean up the subagent approval so shared module state is empty. */
	await mod.handler("turn.complete")(
		mod.dollar,
		{ turnId: "sub-turn-1", agentId: "sub-1", reason: "answer" },
		() => undefined,
	);
});

test("an open approval of the current turn still refuses a steer in the mod", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	await mod.handler("turn.start")(mod.dollar, { turnId: "turn-1", text: "run" }, () => undefined);
	openHangingCall(mod, "call-open", "Bash");
	await mod.handler("tool.check")(
		mod.dollar,
		{ tool_use_id: "call-open", tool: "Bash" } as ModEvent,
		async () => ({ decision: "ask" }),
	);

	host.command = { id: "cmd-4", text: "too early" };
	await mod.poll();
	assert.equal(
		host.commandResults.some((r) => r.id === "cmd-4" && r.phase === "refused"),
		true,
	);

	await mod.handler("turn.complete")(mod.dollar, { turnId: "turn-1", reason: "answer" }, () => undefined);
});

test("session.append error tool_result without denial proof omits denied", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	await mod.handler("turn.start")(mod.dollar, { turnId: "turn-1", text: "run" }, () => undefined);
	openHangingCall(mod, "call-err", "Bash");
	await mod.handler("session.append")(
		mod.dollar,
		{
			uuid: "row-err",
			door: "tool-result",
			origin: { kind: "tool", tool: "Bash" },
			message: {
				role: "user",
				content: [
					{
						type: "tool_result",
						tool_use_id: "call-err",
						is_error: true,
						content: "Exit code 1\ncommand failed",
					},
				],
			},
		} as ModEvent,
		() => undefined,
	);

	const settled = mod
		.observations()
		.find((o) => o.source === "tool.call.settled" && o.payload.callId === "call-err");
	assert.ok(settled, "the mod emits tool.call.settled for the error tool result");
	assert.equal(settled.payload.isError, true);
	assert.equal("denied" in settled.payload, false);
});

test("state.snapshot includes callAgents for open calls and pending approvals", async () => {
	const host: FakeHost = { command: null, commandResults: [] };
	const mod = await startMod(host);
	mod.dollar.fs.read = async () => JSON.stringify({ url: "http://127.0.0.1:9998", token: "token-2" });
	openHangingCall(mod, "call-sub-snap", "Bash", "sub-9");
	await mod.handler("tool.check")(
		mod.dollar,
		{ tool_use_id: "call-sub-snap", tool: "Bash", agentId: "sub-9" } as ModEvent,
		async () => ({ decision: "ask" }),
	);
	await mod.poll();

	const snap = mod.observations().find((o) => o.source === "state.snapshot");
	assert.ok(snap, "the mod sends a state.snapshot on owner handover");
	assert.deepEqual(snap.payload.callAgents, [["call-sub-snap", "sub-9"]]);

	await mod.handler("turn.complete")(
		mod.dollar,
		{ turnId: "sub-turn-9", agentId: "sub-9", reason: "answer" },
		() => undefined,
	);
});

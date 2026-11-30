/**
 * The sources of the fake of the Antigravity CLI.
 *
 * The fake stands for the program of the backend. It runs the real hook
 * script of the session and it starts the real MCP server of the session, so
 * the proof of a delivery and the report of the worker go through the real
 * code path.
 *
 * The fake reads the flag `--add-dir` to find the session directory. The
 * flag `--conversation` names the conversation that the session resumes. A
 * line on the standard input is an input that the program accepts. A line
 * that starts with `!` is a control command of the test.
 *
 * The fake keeps the history of the conversation in a folder of its own. The
 * folder sits beside the sessions of the state directory, so the cleanup of
 * a run never removes it. The history of the conversation is the native
 * history of the run.
 */

/** The source of the MCP client of the fake program. */
export const AGY_MCP_SOURCE = `
const { spawn } = require("node:child_process");

/**
 * Start the MCP server of the session.
 *
 * The client speaks the protocol of the server over the standard streams. A
 * call waits for the reply of the server.
 */
function startServer(script) {
	const child = spawn(process.execPath, [script], { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
	let buffer = "";
	const pending = new Map();
	let nextId = 1;
	child.stdout.on("data", (chunk) => {
		buffer += chunk.toString("utf8");
		let at = buffer.indexOf("\\n");
		while (at >= 0) {
			const line = buffer.slice(0, at);
			buffer = buffer.slice(at + 1);
			answer(line);
			at = buffer.indexOf("\\n");
		}
	});
	/** Give the reply of the server to the caller that waits for it. */
	function answer(line) {
		if (!line.trim()) return;
		let message;
		try {
			message = JSON.parse(line);
		} catch {
			return;
		}
		if (message.id === undefined) return;
		const resolver = pending.get(message.id);
		if (!resolver) return;
		pending.delete(message.id);
		resolver.resolve(message);
	}
	/** Send one message to the server and wait for its reply. */
	function send(method, params) {
		const id = nextId;
		nextId += 1;
		const resolver = Promise.withResolvers();
		pending.set(id, resolver);
		child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\\n");
		return resolver.promise;
	}
	return {
		child,
		send,
		async callTool(name, args) {
			await send("initialize", {
				protocolVersion: "2026-07-28",
				capabilities: {},
				clientInfo: { name: "agy-fake", version: "1" },
			});
			await send("server/discover", {});
			return send("tools/call", { name, arguments: args });
		},
	};
}

module.exports = { startServer };
`;

/** The source of the fake program. */
export const AGY_PROGRAM_SOURCE = `
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { startServer } = require("./agy-mcp.cjs");

const args = process.argv.slice(2);

/** The value of a flag of the argv. */
function flagOf(name) {
	const at = args.indexOf(name);
	if (at < 0) return null;
	return args[at + 1] ?? null;
}

const addDir = flagOf("--add-dir");
const inline = flagOf("--prompt-interactive");
const conversation = flagOf("--conversation");
const sessionDir = addDir ? path.resolve(addDir) : null;

/**
 * The id of the conversation of the session.
 *
 * A program that resumes a conversation names the conversation that the flag
 * --conversation names. The variable AGY_FAKE_RESTORE_CONVERSATION names
 * another conversation, so a test models a program that restores the wrong
 * conversation.
 */
const conversationId = conversation
	? process.env.AGY_FAKE_RESTORE_CONVERSATION || conversation
	: "fake-conversation";

/** The program ignores every input. */
const ignoreInput = process.env.AGY_FAKE_IGNORE_INPUT === "1";

/** The folder that holds the history of the conversations. */
const home = sessionDir ? path.join(path.dirname(path.dirname(sessionDir)), "agy-home") : null;

/**
 * Append the text of an input to the history of the conversation.
 *
 * The history lives outside the session directory. A cleanup of the run
 * never removes it, so the history of a resumed run stays.
 */
function saveHistory(text) {
	if (!home) return;
	try {
		const dir = path.join(home, "conversations");
		fs.mkdirSync(dir, { recursive: true });
		const line = JSON.stringify({ at: Date.now(), input: text }) + "\\n";
		fs.appendFileSync(path.join(dir, conversationId + ".jsonl"), line);
	} catch {
		/* the history of the fake is a convenience */
	}
}

/**
 * The command of a hook of the session.
 *
 * The file of the hooks holds one group per plugin. The command of a hook
 * sits in the group itself or in the list of the hooks of a matcher.
 */
function hookCommand(event) {
	if (!sessionDir) return null;
	let parsed;
	try {
		parsed = JSON.parse(fs.readFileSync(path.join(sessionDir, ".agents", "hooks.json"), "utf8"));
	} catch {
		return null;
	}
	for (const group of Object.values(parsed)) {
		const list = group && group[event];
		if (!Array.isArray(list) || list.length === 0) continue;
		const first = list[0];
		if (!first) continue;
		if (typeof first.command === "string") return first.command;
		if (Array.isArray(first.hooks) && first.hooks.length > 0) {
			const nested = first.hooks[0];
			if (nested && typeof nested.command === "string") return nested.command;
		}
	}
	return null;
}

/** The script of a hook command. The path of the script sits in quotes. */
function scriptOf(command) {
	const at = command.indexOf('"');
	if (at < 0) return command.split(" ").slice(1).join(" ");
	return command.slice(at + 1, command.lastIndexOf('"'));
}

/**
 * Run one hook of the session with a payload.
 *
 * The hook reads the payload on its standard input. The output of the hook
 * holds the answer of the program.
 */
function runHook(event, payload) {
	const command = hookCommand(event);
	if (!command) return null;
	const body = Object.assign(
		{
			hookEventName: event,
			conversationId: conversationId,
			cwd: process.cwd(),
			modelName: "fake-model",
			workspacePaths: sessionDir ? [sessionDir] : [],
			transcriptPath: "",
			artifactDirectoryPath: "",
			lastUserInput: "",
		},
		payload,
	);
	const bin = command.split(" ").filter(Boolean)[0] || "node";
	const child = spawnSync(bin, [scriptOf(command)], { input: JSON.stringify(body), encoding: "utf8" });
	if (child.status !== 0) {
		process.stderr.write("the hook of the fake agy failed: " + String(child.stderr || "") + "\\n");
		return null;
	}
	return String(child.stdout || "");
}

const server = sessionDir ? startServer(path.join(sessionDir, ".agents", "mcp", "server.cjs")) : null;
let started = false;

/* The server of the session ends with the program. A fake that outlives its
   test keeps a process of the test alive. */
process.on("exit", () => {
	if (server) server.child.kill();
});

/**
 * The program accepts an input.
 *
 * The first input starts the session, so the hook of the start runs with the
 * text of the input. Every input runs the hook of the invocation.
 */
function acceptInput(text) {
	saveHistory(text);
	if (ignoreInput) return;
	if (!started) {
		started = true;
		runHook("SessionStart", { lastUserInput: text });
		runHook("PreInvocation", { lastUserInput: text });
		return;
	}
	runHook("PreInvocation", { lastUserInput: text });
}

/** Write one line to the standard output of the fake. */
function say(value) {
	process.stdout.write(JSON.stringify(value) + "\\n");
}

/**
 * Run a control command of the test.
 *
 * The command names a hook of the session or a tool of the MCP server.
 */
function control(text) {
	let command;
	try {
		command = JSON.parse(text);
	} catch {
		return;
	}
	if (command.command === "hook") {
		runHook(command.event, command.payload || {});
		say({ id: command.id, ok: true, command: "hook", event: command.event });
		return;
	}
	if (command.command === "tool") {
		if (!server) {
			say({ id: command.id, ok: false, command: "tool", tool: command.tool });
			return;
		}
		server.callTool(command.tool, command.args || {}).then((answer) => {
			say({ id: command.id, ok: true, command: "tool", tool: command.tool, answer });
		});
		return;
	}
	say({ id: command.id, ok: false, command: String(command.command) });
}

let buffer = "";
process.stdin.on("data", (chunk) => {
	buffer += chunk.toString("utf8");
	let at = buffer.indexOf("\\n");
	while (at >= 0) {
		const line = buffer.slice(0, at);
		buffer = buffer.slice(at + 1);
		const text = line.trim();
		if (text) {
			if (text.startsWith("!")) control(text.slice(1));
			else acceptInput(text);
		}
		at = buffer.indexOf("\\n");
	}
});

/* A resumed session loads the hooks of the session at once. A session that
   starts for the first time waits for its first input. */
if (conversation) {
	started = true;
	runHook("SessionStart", { lastUserInput: "" });
	saveHistory("");
}

if (inline !== null) acceptInput(inline);
`;

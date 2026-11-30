/**
 * The MCP server of an Antigravity CLI session.
 *
 * The server exposes the report tool of the worker, the four channel tools
 * of ADR 0024 and the fact tool of ADR 0037. Every call goes to the
 * loopback bridge of the owner, so the bridge owns the state of the run.
 *
 * The client of the program speaks the protocol version `2026-07-28`. It
 * starts with the method `server/discover`, and it calls the method
 * `tools/call` for a tool of the server.
 *
 * The server script runs through the command processor of Windows, so it is
 * a CommonJS script. The program starts it with `node`.
 */

const fs = require("node:fs");
const path = require("node:path");

/** The protocol version that the client of the program speaks. */
const PROTOCOL_VERSION = "2026-07-28";

/** The file that holds the address and the token of the owner. */
const HANDOVER_FILE = ".wezterm-worker-bridge.json";

/** The states that the report tool accepts. */
const REPORT_STATES = ["working", "waiting", "needs_input", "completed"];

/** The name of the report tool. */
const REPORT_TOOL = "wezterm_worker_report";

/**
 * Read the address and the token of the owner.
 *
 * The environment of the session holds both. The handover file holds them
 * for a new owner.
 */
function readOwner() {
	let url = process.env.WEZTERM_WORKER_URL || "";
	let token = process.env.WEZTERM_WORKER_TOKEN || "";
	const dir = process.env.WEZTERM_WORKER_SESSION_DIR || "";
	if (dir) {
		try {
			const raw = fs.readFileSync(path.join(dir, HANDOVER_FILE), "utf8");
			const parsed = JSON.parse(raw);
			if (typeof parsed.url === "string") url = parsed.url;
			if (typeof parsed.token === "string") token = parsed.token;
		} catch {
			/* the environment holds the address of the owner */
		}
	}
	return { url, token };
}

/** Send one message to the client. */
function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
}

/** The tools that the server exposes. */
function tools() {
	return [
		{
			name: REPORT_TOOL,
			description:
				"Report the state of your task. Use this tool once per instruction cycle. " +
				"A report is the only evidence that the owner accepts. " +
				"Report completed only when every task-owned work has finished and you observed every background result.",
			inputSchema: {
				type: "object",
				properties: {
					state: { type: "string", enum: REPORT_STATES },
					result: { type: "string" },
					dependency: { type: "string" },
					resumeCondition: { type: "string" },
					needs: { type: "string" },
					detail: { type: "string" },
				},
				required: ["state"],
			},
		},
		{
			name: "wezterm_worker_note_to_main",
			description:
				"Write a short note to the main session. " +
				"A note changes no state of the task and it does not wake the main session. " +
				"The main session reads the notes with its own tool.",
			inputSchema: {
				type: "object",
				properties: { text: { type: "string", description: "The text of the note. At most 4000 characters." } },
				required: ["text"],
			},
		},
		{
			name: "wezterm_worker_notes_from_main",
			description:
				"Read the notes that the main session wrote for you. " +
				"Call it at the start of each instruction cycle and before you report completed. " +
				"Pass the number of the last note that you read, or 0 for the first read.",
			inputSchema: {
				type: "object",
				properties: {
					afterSeq: {
						type: "number",
						description: "The number of the last note that you read. The default is 0, which gives every note.",
					},
				},
			},
		},
		{
			name: "wezterm_worker_propose_fact",
			description:
				"Propose a fact to the main session. " +
				"The fact waits in your session directory until the main session promotes it. " +
				"A proposed fact changes nothing for another worker.",
			inputSchema: {
				type: "object",
				properties: {
					key: { type: "string", description: "The key of the fact. A short name that is unique in the store." },
					text: { type: "string", description: "The text of the fact. At most 4000 characters." },
				},
				required: ["key", "text"],
			},
		},
	];
}

/**
 * The reason that a report is invalid, or null when it is valid.
 */
function reportProblem(args) {
	if (!REPORT_STATES.includes(args.state)) return `the state must be one of ${REPORT_STATES.join(", ")}`;
	if (args.state === "completed" && !args.result) return "a completed report needs the result of the task";
	if (args.state === "waiting" && (!args.dependency || !args.resumeCondition)) {
		return "a waiting report needs the dependency and the condition that resumes the work";
	}
	if (args.state === "needs_input" && !args.needs) {
		return "a needs input report needs the decision or information that the worker needs";
	}
	return null;
}

/**
 * Send one request to the bridge of the owner.
 *
 * The function returns the parsed body of the answer, or null when the
 * bridge did not answer.
 */
async function call(pathname, init) {
	const { url, token } = readOwner();
	if (!url || !token) return null;
	try {
		const response = await fetch(`${url}${pathname}`, {
			...init,
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${token}`,
			},
		});
		if (!response.ok) return null;
		return JSON.parse(await response.text());
	} catch {
		return null;
	}
}

/**
 * Run the report tool.
 *
 * The report is the only evidence that the owner accepts. The bridge writes
 * it into the file of the run.
 */
async function runReport(args) {
	const problem = reportProblem(args);
	if (problem) return { isError: true, text: problem };
	const runId = process.env.WEZTERM_WORKER_RUN_ID || "";
	const body = await call("/observations", {
		method: "POST",
		body: JSON.stringify({
			backend: "agy",
			runId,
			sessionId: null,
			source: "report",
			payload: {
				runId,
				cycleId: null,
				state: args.state,
				result: args.result ?? null,
				dependency: args.dependency ?? null,
				resumeCondition: args.resumeCondition ?? null,
				needs: args.needs ?? null,
				detail: args.detail ?? null,
			},
		}),
	});
	if (!body) return { isError: true, text: "the owner of the run did not answer" };
	return { text: `The task state is now ${args.state}.` };
}

/**
 * Write a note of the worker to the channel of the main session.
 */
async function runNoteToMain(args) {
	const runId = process.env.WEZTERM_WORKER_RUN_ID || "";
	const body = await call("/channel/notes", {
		method: "POST",
		body: JSON.stringify({ runId, text: typeof args.text === "string" ? args.text : "" }),
	});
	if (!body) return { isError: true, text: "the note was not saved" };
	return { text: String(body.text ?? "The note is in the channel of the main session.") };
}

/**
 * Read the notes of the main session.
 */
async function runNotesFromMain(args) {
	const runId = process.env.WEZTERM_WORKER_RUN_ID || "";
	const afterSeq = Number(args.afterSeq ?? 0);
	const body = await call(`/channel/notes?runId=${encodeURIComponent(runId)}&afterSeq=${afterSeq}`, {
		method: "GET",
	});
	if (!body) return { isError: true, text: "the notes were not read" };
	return { text: String(body.text ?? "") };
}

/**
 * Propose a fact of the worker.
 */
async function runProposeFact(args) {
	const runId = process.env.WEZTERM_WORKER_RUN_ID || "";
	const body = await call("/facts/propose", {
		method: "POST",
		body: JSON.stringify({ runId, key: args.key ?? "", text: args.text ?? "" }),
	});
	if (!body) return { isError: true, text: "the fact was not proposed" };
	return { text: String(body.text ?? "The fact is proposed. The main session promotes it.") };
}

/**
 * Run the tool that the client named.
 */
async function runTool(name, args) {
	if (name === REPORT_TOOL) return runReport(args);
	if (name === "wezterm_worker_note_to_main") return runNoteToMain(args);
	if (name === "wezterm_worker_notes_from_main") return runNotesFromMain(args);
	if (name === "wezterm_worker_propose_fact") return runProposeFact(args);
	return { isError: true, text: `the tool ${name} does not exist` };
}

let buffer = "";

process.stdin.on("data", (chunk) => {
	buffer += chunk;
	let index = buffer.indexOf("\n");
	while (index >= 0) {
		const line = buffer.slice(0, index);
		buffer = buffer.slice(index + 1);
		if (line.trim()) void handle(line);
		index = buffer.indexOf("\n");
	}
});

/**
 * Answer one message of the client.
 */
async function handle(line) {
	let message;
	try {
		message = JSON.parse(line);
	} catch {
		return;
	}
	const id = message.id;
	const method = message.method;
	if (method === "initialize") {
		send({
			jsonrpc: "2.0",
			id,
			result: {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: "wezterm-worker", version: "1.0" },
			},
		});
		return;
	}
	if (method === "server/discover") {
		send({
			jsonrpc: "2.0",
			id,
			result: {
				protocolVersion: PROTOCOL_VERSION,
				capabilities: { tools: {} },
				serverInfo: { name: "wezterm-worker", version: "1.0" },
				tools: tools(),
			},
		});
		return;
	}
	if (method === "tools/list") {
		send({ jsonrpc: "2.0", id, result: { tools: tools() } });
		return;
	}
	if (method === "tools/call") {
		const params = message.params ?? {};
		const result = await runTool(String(params.name ?? ""), params.arguments ?? {});
		const content = { type: "text", text: result.text };
		send({
			jsonrpc: "2.0",
			id,
			result: { content: [content], isError: result.isError === true },
		});
		return;
	}
	if (id !== undefined) send({ jsonrpc: "2.0", id, result: {} });
}

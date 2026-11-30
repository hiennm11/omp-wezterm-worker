/**
 * The MCP server of an Antigravity CLI session.
 *
 * The server exposes the report tool of the worker, the four channel tools
 * of ADR 0024 and the fact tool of ADR 0037. Every call goes to the
 * loopback bridge of the owner, so the bridge owns the state of the run.
 *
 * The report is the only evidence that the owner accepts. The server writes
 * the report into the report file of the run, so a later reader finds it in
 * one place. The report binds to the run and to the instruction cycle that
 * was open when the worker sent it.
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

const { REPORT_STATES, REPORT_TOOL, tools } = require("./tools.cjs");

/** The protocol version that the client of the program speaks. */
const PROTOCOL_VERSION = "2026-07-28";

/** The file that holds the address and the token of the owner. */
const HANDOVER_FILE = ".wezterm-worker-bridge.json";

/** The file that holds the instruction cycle of the run. */
const CYCLE_FILE = ".wezterm-worker-cycle.json";

/**
 * Read the address and the token of the owner.
 *
 * The environment of the session holds both. A new owner writes them into
 * the handover file of the session directory.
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

/** The session directory of the run. */
function sessionDir() {
	return process.env.WEZTERM_WORKER_SESSION_DIR || "";
}

/** The id of the run. */
function runId() {
	return process.env.WEZTERM_WORKER_RUN_ID || "";
}

/**
 * The instruction cycle of the run, or null when the run has no cycle.
 *
 * The hook of the session owns the cycle. The server reads the file that the
 * hook writes, so the report binds to the cycle that was open.
 */
function currentCycleId() {
	const dir = sessionDir();
	if (!dir) return null;
	try {
		const parsed = JSON.parse(fs.readFileSync(path.join(dir, CYCLE_FILE), "utf8"));
		if (!parsed || typeof parsed.cycleId !== "string" || !parsed.cycleId) return null;
		return parsed.cycleId;
	} catch {
		return null;
	}
}

/**
 * The file of the reports of the run.
 *
 * The name of the file carries the id of the run, so the reports of two runs
 * of the same session directory stay apart.
 */
function reportFile() {
	const dir = sessionDir();
	if (!dir) return "";
	return path.join(dir, `.wezterm-worker-reports-${runId()}.jsonl`);
}

/**
 * Append one report to the report file of the run.
 *
 * The write is one append, so a partial line never appears in the middle of
 * the file. The file adds the time of the write, because the owner binds a
 * report to a cycle with that time.
 */
function saveReport(report) {
	const file = reportFile();
	if (!file) throw new Error("the report file path is unavailable");
	const line = JSON.stringify({ ...report, at: Date.now() });
	fs.appendFileSync(file, `${line}\n`, "utf8");
}

/** Send one message to the client. */
function send(message) {
	process.stdout.write(`${JSON.stringify(message)}\n`);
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
 * The report is the only evidence that the owner accepts. The server writes
 * it into the file of the run, and it posts it to the bridge, so the owner
 * of the run learns about it at once.
 */
async function runReport(args) {
	const problem = reportProblem(args);
	if (problem) return { isError: true, text: problem };
	const report = {
		runId: runId(),
		cycleId: currentCycleId(),
		state: args.state,
		result: args.result ?? null,
		dependency: args.dependency ?? null,
		resumeCondition: args.resumeCondition ?? null,
		needs: args.needs ?? null,
		detail: args.detail ?? null,
	};
	try {
		saveReport(report);
	} catch (error) {
		return { isError: true, text: `the report was not saved: ${String(error && error.message)}` };
	}
	const body = await call("/observations", {
		method: "POST",
		body: JSON.stringify({
			backend: "agy",
			runId: report.runId,
			sessionId: null,
			source: "report",
			payload: report,
		}),
	});
	if (!body) return { isError: true, text: "the owner of the run did not answer" };
	return { text: `The task state is now ${args.state}.` };
}

/**
 * Write a note of the worker to the channel of the main session.
 */
async function runNoteToMain(args) {
	const body = await call("/channel/notes", {
		method: "POST",
		body: JSON.stringify({ runId: runId(), text: typeof args.text === "string" ? args.text : "" }),
	});
	if (!body) return { isError: true, text: "the note was not saved" };
	return { text: String(body.text ?? "The note is in the channel of the main session.") };
}

/**
 * Read the notes of the main session.
 */
async function runNotesFromMain(args) {
	const afterSeq = Number(args.afterSeq ?? 0);
	const body = await call(`/channel/notes?runId=${encodeURIComponent(runId())}&afterSeq=${afterSeq}`, {
		method: "GET",
	});
	if (!body) return { isError: true, text: "the notes were not read" };
	return { text: String(body.text ?? "") };
}

/**
 * Propose a fact of the worker.
 */
async function runProposeFact(args) {
	const body = await call("/facts/propose", {
		method: "POST",
		body: JSON.stringify({ runId: runId(), key: args.key ?? "", text: args.text ?? "" }),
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

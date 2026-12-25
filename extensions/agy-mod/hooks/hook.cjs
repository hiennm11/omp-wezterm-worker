/**
 * The hook of an Antigravity CLI session.
 *
 * The hook reads the JSON of the program on stdin. It posts that JSON to the
 * loopback bridge of the owner. The bridge binds to 127.0.0.1 and needs a
 * bearer token. The address and the token arrive in the environment of the
 * session, and the handover file of the session directory holds them for a
 * new owner.
 *
 * The hook owns the instruction cycle of the run. The cycle starts at the
 * first `SessionStart` or `PreInvocation` hook that holds the accepted text
 * in the field `lastUserInput`. The cycle ends at a `Stop` hook with the
 * field `fullyIdle` and the value true. A `Stop` hook with another value
 * leaves the cycle open.
 *
 * The hook never approves a call and never refuses a call. The value `allow`
 * lets the call proceed and delegates to the next hook or to the default
 * policy of the program.
 *
 * The hook script runs through the command processor of Windows, so it is a
 * CommonJS script. The program starts it with `node`.
 */

const fs = require("node:fs");
const path = require("node:path");

/** The value that lets a call proceed. */
const ALLOW = "allow";

/** The file that holds the address and the token of the owner. */
const HANDOVER_FILE = ".wezterm-worker-bridge.json";

/** The file that holds the instruction cycle of the run. */
const CYCLE_FILE = ".wezterm-worker-cycle.json";

/**
 * Read the address and the token of the owner.
 *
 * The environment of the session holds both. The handover file holds them
 * for a new owner, so a worker that outlives its owner finds the new one.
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

/**
 * The name of the event of the payload.
 *
 * The program sends the name in the field `hookEventName`. A payload without
 * the field has no name.
 */
function eventNameOf(payload) {
	if (payload && typeof payload === "object" && typeof payload.hookEventName === "string") {
		return payload.hookEventName;
	}
	return "unknown";
}

/**
 * The text of the input of the user that the session holds.
 *
 * The field `lastUserInput` holds the text of the accepted input. The launch
 * uses that text as the proof of the delivery of the task.
 */
function lastUserInputOf(payload) {
	if (payload && typeof payload === "object" && typeof payload.lastUserInput === "string") {
		return payload.lastUserInput;
	}
	return "";
}

/** The session directory of the run. */
function sessionDir() {
	return process.env.WEZTERM_WORKER_SESSION_DIR || "";
}

/** The file of the instruction cycle of the run. */
function cycleFile() {
	const dir = sessionDir();
	return dir ? path.join(dir, CYCLE_FILE) : "";
}

/**
 * The instruction cycle of the run, or null when the run has no cycle.
 *
 * A missing file or a malformed file gives null. The caller then treats the
 * run as a run without a cycle.
 */
function readCycle() {
	const file = cycleFile();
	if (!file) return null;
	let parsed;
	try {
		parsed = JSON.parse(fs.readFileSync(file, "utf8"));
	} catch {
		return null;
	}
	if (!parsed || typeof parsed.cycleId !== "string" || !parsed.cycleId) return null;
	const cycle = {
		cycleId: parsed.cycleId,
		startedAt: typeof parsed.startedAt === "number" ? parsed.startedAt : 0,
		closedAt: typeof parsed.closedAt === "number" ? parsed.closedAt : null,
		input: typeof parsed.input === "string" ? parsed.input : "",
	};
	if (typeof parsed.stopError === "string" && parsed.stopError.length > 0) {
		cycle.stopError = parsed.stopError;
	}
	return cycle;
}

/** Write the instruction cycle of the run. */
function writeCycle(cycle) {
	const file = cycleFile();
	if (!file) return;
	try {
		fs.writeFileSync(file, JSON.stringify(cycle), "utf8");
	} catch {
		/* the cycle stays unknown when the file cannot be written */
	}
}

/**
 * The cycle that an accepted input opens.
 *
 * The hook of the start of a session and the hook of the first invocation
 * hold the same text. The same text opens no second cycle, so one input
 * keeps one cycle. A different text opens a new cycle.
 */
function cycleForInput(text) {
	const current = readCycle();
	if (current && current.input === text && current.closedAt === null) return current;
	const cycle = {
		cycleId: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
		startedAt: Date.now(),
		closedAt: null,
		input: text,
	};
	writeCycle(cycle);
	return cycle;
}

/** Close the instruction cycle of the run. */
function closeCycle(stopError) {
	const current = readCycle();
	if (!current || current.closedAt !== null) return current;
	const closed = { ...current, closedAt: Date.now() };
	if (typeof stopError === "string" && stopError.length > 0) {
		closed.stopError = stopError;
	}
	writeCycle(closed);
	return closed;
}

/**
 * Post one observation to the bridge of the owner.
 *
 * The function never throws. A bridge that does not answer must not break the
 * session of the worker.
 */
async function observe(source, payload) {
	const { url, token } = readOwner();
	if (!url || !token) return;
	try {
		await fetch(`${url}/observations`, {
			method: "POST",
			headers: {
				"content-type": "application/json",
				authorization: `Bearer ${token}`,
			},
			body: JSON.stringify({
				backend: "agy",
				runId: process.env.WEZTERM_WORKER_RUN_ID || null,
				sessionId: null,
				source,
				payload,
			}),
		});
	} catch {
		/* the owner records the loss */
	}
}

/**
 * The output of a hook that gates a call.
 *
 * The value `allow` lets the call proceed. The value delegates to the next
 * hook or to the default policy of the program, so the permission of the
 * person stays.
 */
function allowOutput() {
	return JSON.stringify({ decision: ALLOW });
}

/**
 * The output of the hook that starts a session.
 *
 * The output puts the contract of the worker into the session. The contract
 * travels in the file of the session directory, and the program reads the
 * file before the first turn of the model.
 */
function sessionStartOutput() {
	const file = process.env.WEZTERM_WORKER_CONTRACT_FILE || "";
	let text = "";
	if (file) {
		try {
			text = fs.readFileSync(file, "utf8");
		} catch {
			/* a session without a contract still runs */
		}
	}
	if (!text) return JSON.stringify({});
	return JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
}

/**
 * The payload that the observation of the owner holds.
 *
 * The payload names the cycle of the run, the time of the hook, the text of
 * the accepted input and the call of a tool. The owner reads the cycle from
 * it.
 */
function observationPayload(event, payload, cycle) {
	const body = {
		event,
		at: Date.now(),
		lastUserInput: lastUserInputOf(payload),
		cycleId: cycle ? cycle.cycleId : null,
	};
	if (payload && typeof payload === "object") {
		if (typeof payload.conversationId === "string") body.conversationId = payload.conversationId;
		if (typeof payload.fullyIdle === "boolean") body.fullyIdle = payload.fullyIdle;
		if (typeof payload.error === "string") body.error = payload.error;
		const call = payload.toolCall;
		if (call && typeof call === "object") {
			body.toolCall = {
				id: typeof call.id === "string" ? call.id : null,
				name: typeof call.name === "string" ? call.name : null,
			};
		}
	}
	return body;
}

async function main() {
	const raw = fs.readFileSync(0, "utf8");
	let payload = {};
	try {
		payload = raw.trim() ? JSON.parse(raw) : {};
	} catch {
		payload = { raw };
	}
	const event = eventNameOf(payload);
	const text = lastUserInputOf(payload);
	let cycle = readCycle();
	if ((event === "SessionStart" || event === "PreInvocation") && text) {
		cycle = cycleForInput(text);
	}
	if (event === "Stop" && payload.fullyIdle === true) {
		cycle = closeCycle(payload.error);
	}
	await observe(`agy.${event.toLowerCase()}`, observationPayload(event, payload, cycle));
	if (event === "SessionStart") {
		process.stdout.write(sessionStartOutput());
		return;
	}
	if (event === "PreToolUse") {
		process.stdout.write(allowOutput());
		return;
	}
	process.stdout.write("{}");
}

main().catch(() => {
	process.stdout.write("{}");
});

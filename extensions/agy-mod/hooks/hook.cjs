/**
 * The hook of an Antigravity CLI session.
 *
 * The hook reads the JSON of the program on stdin. It posts that JSON to the
 * loopback bridge of the owner. The bridge binds to 127.0.0.1 and needs a
 * bearer token. The address and the token arrive in the environment of the
 * session, and the handover file of the session directory holds them for a
 * new owner.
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

/**
 * Post one observation to the bridge of the owner.
 *
 * The function never throws. A bridge that does not answer must not break
 * the session of the worker.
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

async function main() {
	const raw = fs.readFileSync(0, "utf8");
	let payload = {};
	try {
		payload = raw.trim() ? JSON.parse(raw) : {};
	} catch {
		payload = { raw };
	}
	const event = eventNameOf(payload);
	await observe(`agy.${event.toLowerCase()}`, {
		event,
		lastUserInput: lastUserInputOf(payload),
		payload,
	});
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

/**
 * Local stub OpenAI-compatible model server for OMP integration tests.
 *
 * Runs the HTTP server in a child Node process so synchronous child calls in
 * the test harness (such as `currentPanes()`) can never deadlock the server.
 * Creates an isolated `PI_CODING_AGENT_DIR` in a temporary folder so the user's
 * OMP configuration is never read or modified.
 */

import { type ChildProcess, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Handle for a running local stub model server. */
export interface StubModel {
	/** Isolated `PI_CODING_AGENT_DIR` containing `models.yml` and `config.yml`. */
	agentDir: string;
	/** Model identifier to pass to `wezterm_spawn_worker` (`stub/stub-model`). */
	model: string;
	/** Release the held first response so the stub answers immediately from now on. */
	release: () => Promise<void>;
	/** Serialized `messages` arrays from every chat completion request received so far. */
	requests: () => Promise<string[]>;
	/** Stop the child process and remove the temporary `agentDir`. */
	close: () => Promise<void>;
}

/** Run the stub HTTP server when invoked as a child process with `--serve`. */
function runServerProcess(): void {
	let released = false;
	let reqCount = 0;
	const requests: string[] = [];
	const waiters: Array<() => void> = [];

	const respond = (res: import("node:http").ServerResponse, body: string, idx: number) => {
		if (res.writableEnded) return;
		const replyText = body.includes("Do not reply DONE") ? "STEERED" : "DONE";
		res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
		const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
			`data: ${JSON.stringify({
				id: `chatcmpl_stub_${idx}`,
				object: "chat.completion.chunk",
				created: 1,
				model: "stub-model",
				choices: [{ index: 0, delta, finish_reason: finish }],
			})}\n\n`;
		res.write(chunk({ role: "assistant", content: replyText }));
		res.write(chunk({}, "stop"));
		res.write("data: [DONE]\n\n");
		res.end();
	};

	const server = createServer((req, res) => {
		if (req.method === "POST" && req.url === "/_control/release") {
			released = true;
			while (waiters.length > 0) waiters.shift()?.();
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ released: true }));
			return;
		}
		if (req.method === "GET" && req.url === "/_control/requests") {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ requests }));
			return;
		}
		let body = "";
		req.on("data", (chunk) => {
			body += String(chunk);
		});
		req.on("end", () => {
			reqCount += 1;
			const idx = reqCount;
			let rawMessages = body;
			try {
				const parsed = JSON.parse(body) as { messages?: unknown };
				rawMessages = JSON.stringify(parsed.messages ?? []);
			} catch {
				/* keep raw body */
			}
			requests.push(rawMessages);
			if (released) {
				respond(res, rawMessages, idx);
			} else {
				waiters.push(() => respond(res, rawMessages, idx));
			}
		});
	});

	server.listen(0, "127.0.0.1", () => {
		const addr = server.address();
		const port = typeof addr === "object" && addr ? addr.port : 0;
		process.stdout.write(`PORT=${port}\n`);
	});
}

if (process.argv.includes("--serve")) {
	runServerProcess();
}

/**
 * Start a local stub model server in its own Node process.
 *
 * The server holds its first model response until `release()` is called.
 */
export async function startStubModel(): Promise<StubModel> {
	const agentDir = mkdtempSync(join(tmpdir(), "wt-stub-agent-"));
	const child: ChildProcess = spawn(process.execPath, [import.meta.filename, "--serve"], {
		stdio: ["ignore", "pipe", "pipe"],
		windowsHide: true,
	});

	const port = await new Promise<number>((resolvePort, rejectPort) => {
		let buf = "";
		const timer = setTimeout(() => {
			child.kill();
			rejectPort(new Error("Stub model server did not print its port within 10s"));
		}, 10_000);
		child.stdout?.on("data", (chunk) => {
			buf += String(chunk);
			const match = /PORT=(\d+)/.exec(buf);
			if (match) {
				clearTimeout(timer);
				resolvePort(Number(match[1]));
			}
		});
		child.once("exit", (code) => {
			clearTimeout(timer);
			rejectPort(new Error(`Stub model server exited early with code ${code}`));
		});
	});

	writeFileSync(
		join(agentDir, "models.yml"),
		`providers:\n  stub:\n    baseUrl: http://127.0.0.1:${port}/v1\n    apiKey: stub-key\n    api: openai-completions\n    models:\n      - id: stub-model\n`,
		"utf8",
	);
	writeFileSync(
		join(agentDir, "config.yml"),
		`startup:\n  setupWizard: false\nsetupVersion: 1\nmodelRoles:\n  default: stub/stub-model\n`,
		"utf8",
	);

	const baseUrl = `http://127.0.0.1:${port}`;
	return {
		agentDir,
		model: "stub/stub-model",
		async release() {
			await fetch(`${baseUrl}/_control/release`, { method: "POST" });
		},
		async requests() {
			const res = await fetch(`${baseUrl}/_control/requests`);
			const data = (await res.json()) as { requests?: string[] };
			return data.requests ?? [];
		},
		async close() {
			try {
				child.kill();
			} catch {
				/* already exited */
			}
			rmSync(agentDir, { recursive: true, force: true });
		},
	};
}

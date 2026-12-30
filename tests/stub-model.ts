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
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A scripted model reply: plain text or a single tool call. */
export type StubReply =
	| { type: "text"; text: string }
	| { type: "tool_call"; name: string; arguments: Record<string, unknown>; id?: string };

/** Message-driven rule that selects a scripted reply for an incoming chat request. */
export interface StubRule {
	includes?: string;
	allIncludes?: string[];
	excludes?: string[];
	toolResultCount?: number;
	userMessageCount?: number;
	lastToolResultIncludes?: string;
	holdUntilRelease?: boolean;
	reply: StubReply;
}

/** Recorded details of one chat completion request received by the stub. */
export interface StubRequestRecord {
	messages: string;
	toolNames: string[];
	toolResults: Array<{ name: string | null; content: string }>;
}

/** Handle for a running local stub model server. */
export interface StubModel {
	/** Isolated `PI_CODING_AGENT_DIR` containing `models.yml` and `config.yml`. */
	agentDir: string;
	/** Model identifier to pass to `wezterm_spawn_worker` (`stub/stub-model`). */
	model: string;
	/** Release held responses so the stub answers immediately from now on. */
	release: () => Promise<void>;
	/** Serialized `messages` arrays from every chat completion request received so far. */
	requests: () => Promise<string[]>;
	/** Structured request records including tool names and tool results. */
	requestDetails: () => Promise<StubRequestRecord[]>;
	/** Stop the child process and remove the temporary `agentDir`. */
	close: () => Promise<void>;
}

interface ParsedMessage {
	role?: string;
	name?: string;
	content?: unknown;
}

interface ParsedTool {
	function?: { name?: string };
	name?: string;
}

function serializeContent(content: unknown): string {
	return typeof content === "string" ? content : JSON.stringify(content ?? "");
}

function extractRecord(body: string): {
	record: StubRequestRecord;
	userMessageCount: number;
} {
	let messages: ParsedMessage[] = [];
	let tools: ParsedTool[] = [];
	try {
		const parsed = JSON.parse(body) as { messages?: ParsedMessage[]; tools?: ParsedTool[] };
		if (Array.isArray(parsed.messages)) messages = parsed.messages;
		if (Array.isArray(parsed.tools)) tools = parsed.tools;
	} catch {
		/* keep empty arrays */
	}
	const toolNames = tools.map((t) => t.function?.name ?? t.name ?? "").filter((name) => name.length > 0);
	const toolResults = messages
		.filter((m) => m.role === "tool")
		.map((m) => ({
			name: typeof m.name === "string" ? m.name : null,
			content: serializeContent(m.content),
		}));
	const userMessageCount = messages.filter((m) => m.role === "user").length;
	return {
		record: { messages: JSON.stringify(messages), toolNames, toolResults },
		userMessageCount,
	};
}

function matchRule(rules: StubRule[], record: StubRequestRecord, userMessageCount: number): StubRule | null {
	const lastTool = record.toolResults.at(-1)?.content ?? "";
	for (const rule of rules) {
		if (rule.includes !== undefined && !record.messages.includes(rule.includes)) continue;
		if (rule.allIncludes && !rule.allIncludes.every((s) => record.messages.includes(s))) continue;
		if (rule.excludes?.some((s) => record.messages.includes(s))) continue;
		if (rule.toolResultCount !== undefined && record.toolResults.length !== rule.toolResultCount) {
			continue;
		}
		if (rule.userMessageCount !== undefined && userMessageCount !== rule.userMessageCount) continue;
		if (rule.lastToolResultIncludes !== undefined && !lastTool.includes(rule.lastToolResultIncludes)) {
			continue;
		}
		return rule;
	}
	return null;
}

function streamReply(res: ServerResponse, reply: StubReply, idx: number): void {
	if (res.writableEnded) return;
	res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
	const chunk = (delta: Record<string, unknown>, finish: string | null = null) =>
		`data: ${JSON.stringify({
			id: `chatcmpl_stub_${idx}`,
			object: "chat.completion.chunk",
			created: 1,
			model: "stub-model",
			choices: [{ index: 0, delta, finish_reason: finish }],
		})}\n\n`;
	if (reply.type === "tool_call") {
		const id = reply.id ?? `call_stub_${idx}`;
		res.write(
			chunk({
				role: "assistant",
				content: null,
				tool_calls: [
					{
						index: 0,
						id,
						type: "function",
						function: { name: reply.name, arguments: JSON.stringify(reply.arguments) },
					},
				],
			}),
		);
		res.write(chunk({}, "tool_calls"));
	} else {
		res.write(chunk({ role: "assistant", content: reply.text }));
		res.write(chunk({}, "stop"));
	}
	res.write(
		`data: ${JSON.stringify({
			id: `chatcmpl_stub_${idx}`,
			object: "chat.completion.chunk",
			created: 1,
			model: "stub-model",
			choices: [],
			usage: { prompt_tokens: 120, completion_tokens: 24, total_tokens: 144 },
		})}\n\n`,
	);
	res.write("data: [DONE]\n\n");
	res.end();
}

/** Run the stub HTTP server when invoked as a child process with `--serve`. */
function runServerProcess(): void {
	let released = false;
	let reqCount = 0;
	let rules: StubRule[] = [];
	const records: StubRequestRecord[] = [];
	const waiters: Array<() => void> = [];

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
			res.end(JSON.stringify({ requests: records.map((r) => r.messages), details: records }));
			return;
		}
		let body = "";
		req.on("data", (chunk) => {
			body += String(chunk);
		});
		req.on("end", () => {
			if (req.method === "POST" && req.url === "/_control/script") {
				const parsed = JSON.parse(body) as { rules?: StubRule[] };
				rules = Array.isArray(parsed.rules) ? parsed.rules : [];
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, count: rules.length }));
				return;
			}
			reqCount += 1;
			const idx = reqCount;
			const { record, userMessageCount } = extractRecord(body);
			records.push(record);
			const matched = matchRule(rules, record, userMessageCount);
			if (!matched) {
				res.writeHead(400, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: {
							message: `Stub model has no matching rule for request #${idx} (toolResults=${record.toolResults.length}, users=${userMessageCount}): ${record.messages.slice(0, 300)}`,
						},
					}),
				);
				return;
			}
			if (matched.holdUntilRelease && !released) {
				waiters.push(() => streamReply(res, matched.reply, idx));
			} else {
				streamReply(res, matched.reply, idx);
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
 * Start a local stub model server in its own Node process with a scripted list
 * of message-driven rules.
 */
export async function startStubModel(rules: StubRule[] = []): Promise<StubModel> {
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

	const baseUrl = `http://127.0.0.1:${port}`;
	await fetch(`${baseUrl}/_control/script`, {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ rules }),
	});

	writeFileSync(
		join(agentDir, "models.yml"),
		`providers:\n  stub:\n    baseUrl: ${baseUrl}/v1\n    apiKey: stub-key\n    api: openai-completions\n    models:\n      - id: stub-model\n`,
		"utf8",
	);
	writeFileSync(
		join(agentDir, "config.yml"),
		`startup:\n  setupWizard: false\nsetupVersion: 1\nmodelRoles:\n  default: stub/stub-model\n`,
		"utf8",
	);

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
		async requestDetails() {
			const res = await fetch(`${baseUrl}/_control/requests`);
			const data = (await res.json()) as { details?: StubRequestRecord[] };
			return data.details ?? [];
		},
		async close() {
			try {
				child.kill();
			} catch {
				/* already exited */
			}
			try {
				rmSync(agentDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
			} catch {
				/* Windows may briefly hold agent.db while a pane closes */
			}
		},
	};
}

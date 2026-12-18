/**
 * wezterm_worker_facts
 *
 * The main session controls the store of the facts. It lists the promoted
 * facts, it writes a fact of its own, and it retracts a promoted fact.
 *
 * The promoted file lives in the state directory. Only the main session
 * writes it. The extension never removes it, because a promoted fact is a
 * work product.
 */

import {
	factKeyRefusal,
	factTextRefusal,
	formatFacts,
	NO_SESSION_IDENTITY,
	RETRACTION_NOTICE,
} from "../lib/facts-model.ts";
import {
	appendPromotedFact,
	appendRetraction,
	promotedFactsFile,
	readPromotedFacts,
} from "../lib/facts-store.ts";
import type { ToolCtx } from "../lib/host.ts";
import type { WorkerRuntime } from "../lib/runtime.ts";
import { reply, type ToolDeps } from "./kit.ts";

/** The actions that the tool accepts. */
const ACTIONS = ["list", "set", "retract"];

export function registerFactsTool({ pi, rt }: ToolDeps): void {
	const z = pi.zod;
	pi.registerTool({
		name: "wezterm_worker_facts",
		label: "Facts Of The Main Session",
		description:
			"Manage the facts of the main session. " +
			"The action 'list' shows the promoted facts. " +
			"The action 'set' writes a fact that you name. " +
			"The action 'retract' withdraws a promoted fact.",
		parameters: z.object({
			action: z.string().describe(`The action to take. One of: ${ACTIONS.join(", ")}.`),
			key: z.string().optional().describe("The key of the fact. Required for set and retract."),
			text: z.string().optional().describe("The text of the fact. Required for set."),
		}),
		loadMode: "essential",
		async execute(
			_toolCallId: string,
			params: { action?: string; key?: string; text?: string },
			_signal: unknown,
			_onUpdate: unknown,
			_ctx?: ToolCtx,
		) {
			const action = String(params.action ?? "");
			if (!ACTIONS.includes(action)) {
				return reply(`The action must be one of ${ACTIONS.join(", ")}.`, { action }, true);
			}
			if (!rt.sessionId) {
				return reply(NO_SESSION_IDENTITY, { action, refused: "session" }, true);
			}
			if (action === "list") {
				const facts = readPromotedFacts(rt.config.stateDir, rt.sessionId);
				return reply(formatFacts(facts), { action, count: facts.length, facts });
			}
			if (action === "set") return setFact(rt, params);
			return retractFact(rt, params);
		},
	});
}

/** Write a fact that the main session names itself. */
function setFact(rt: WorkerRuntime, params: { key?: string; text?: string }) {
	const key = String(params.key ?? "").trim();
	const text = String(params.text ?? "");
	const keyRefusal = factKeyRefusal(key);
	if (keyRefusal) return reply(keyRefusal, { action: "set", written: false }, true);
	const textRefusal = factTextRefusal(text);
	if (textRefusal) return reply(textRefusal, { action: "set", written: false }, true);
	const fact = appendPromotedFact(rt.config.stateDir, rt.sessionId as string, {
		key,
		text: text.trim(),
		writer: rt.sessionId as string,
		at: Date.now(),
	});
	return reply(`The fact '${fact.key}' is promoted.`, { action: "set", written: true, key: fact.key });
}

/** Withdraw a promoted fact. */
function retractFact(rt: WorkerRuntime, params: { key?: string }) {
	const key = String(params.key ?? "").trim();
	const keyRefusal = factKeyRefusal(key);
	if (keyRefusal) return reply(keyRefusal, { action: "retract", retracted: false }, true);
	const fact = appendRetraction(rt.config.stateDir, rt.sessionId as string, {
		key,
		writer: rt.sessionId as string,
		at: Date.now(),
	});
	if (!fact) {
		return reply(
			`The store holds no fact with the key '${key}'.`,
			{ action: "retract", retracted: false, key },
			true,
		);
	}
	return reply(`The fact '${key}' is retracted. ${RETRACTION_NOTICE}`, {
		action: "retract",
		retracted: true,
		key,
		file: promotedFactsFile(rt.config.stateDir, rt.sessionId as string),
	});
}

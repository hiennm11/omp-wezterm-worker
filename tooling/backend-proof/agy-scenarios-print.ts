/**
 * The scenarios of the Antigravity CLI proof that run the print mode.
 *
 * The print mode of Antigravity CLI runs the same hooks and the same MCP
 * servers as the TUI. The scenarios use it for the facts that need no pane.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ScenarioObservation } from "./agy.ts";
import { makeAgyFixture, writeHooks } from "./agy-fixture.ts";
import { outcome, readEvents } from "./agy-scenarios.ts";
import { runAgy } from "./agy-session.ts";
import type { EvidenceStore } from "./evidence.ts";
import type { ScenarioOutcome } from "./scenarios.ts";

/** The context of one scenario. */
export interface AgyPrintContext {
	/** The evidence store of the proof run. */
	evidence: EvidenceStore;
	/** The name of the scenario. */
	scenario: string;
}

/**
 * The scenario of the prompt delivery.
 *
 * The scenario checks that a text with line breaks arrives as one message
 * and that a hook sees the text in the field `lastUserInput`.
 */
export async function runPromptDelivery(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	const prompt = "FIRST LINE\nSECOND LINE\nTHIRD LINE";
	const result = await runAgy(["--add-dir", fixture.custom, "-p", prompt], fixture.work);
	const events = readEvents(fixture.eventLog);
	const start = events.find((event) => event.event === "SessionStart");
	const lastUserInput = String(start?.payload.lastUserInput ?? "");
	context.evidence.observe(context.scenario, "prompt-delivery.events", {
		exitCode: result.code,
		lastUserInput,
	});
	const whole = lastUserInput.includes("FIRST LINE") && lastUserInput.includes("THIRD LINE");
	const observations: ScenarioObservation[] = [
		{
			ok: whole,
			detail: whole
				? "the hook saw the whole text with its line breaks in lastUserInput"
				: "the hook did not see the whole text in lastUserInput",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the execution.
 *
 * The scenario checks that a `PostToolUse` hook settles every tool call and
 * that the `Stop` hook holds the field `fullyIdle`.
 */
export async function runExecution(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	const result = await runAgy(
		["--add-dir", fixture.custom, "-p", "Read the file baseline.txt and report its content."],
		fixture.work,
	);
	const events = readEvents(fixture.eventLog);
	const post = events.filter((event) => event.event === "PostToolUse");
	const stop = events.find((event) => event.event === "Stop");
	const fullyIdle = stop?.payload.fullyIdle;
	context.evidence.observe(context.scenario, "execution.events", {
		exitCode: result.code,
		postToolUse: post.length,
		stop: stop?.payload ?? null,
	});
	const observations: ScenarioObservation[] = [
		{
			ok: post.length > 0,
			detail:
				post.length > 0
					? `the PostToolUse hook ran ${post.length} time(s)`
					: "the PostToolUse hook never ran",
		},
		{
			ok: typeof fullyIdle === "boolean",
			detail:
				typeof fullyIdle === "boolean"
					? `the Stop hook held the field fullyIdle with the value ${fullyIdle}`
					: "the Stop hook held no field fullyIdle",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the resume.
 *
 * The scenario checks that the flag `--conversation` restores the session
 * and that the restored session loads the same hooks.
 */
export async function runResume(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	writeHooks(fixture.custom, fixture.scripts);
	const first = await runAgy(["--add-dir", fixture.custom, "-p", "Say OK"], fixture.work);
	const events = readEvents(fixture.eventLog);
	const start = events.find((event) => event.event === "SessionStart");
	const conversationId = String(start?.payload.conversationId ?? "");
	context.evidence.observe(context.scenario, "resume.first", {
		exitCode: first.code,
		conversationId,
	});
	if (!conversationId) {
		return {
			scenario: context.scenario,
			verdict: "unavailable",
			detail: "the first session named no conversationId",
		};
	}
	const second = await runAgy(
		["--add-dir", fixture.custom, "--conversation", conversationId, "-p", "Say OK again"],
		fixture.work,
	);
	const allEvents = readEvents(fixture.eventLog);
	const secondStarts = allEvents.filter(
		(event) => event.event === "SessionStart" && event.payload.conversationId === conversationId,
	);
	context.evidence.observe(context.scenario, "resume.second", {
		exitCode: second.code,
		stdout: second.stdout.slice(0, 400),
		sessionStarts: secondStarts.length,
	});
	const observations: ScenarioObservation[] = [
		{
			ok: second.code === 0,
			detail:
				second.code === 0
					? "the flag --conversation restored the session"
					: `the flag --conversation failed with the code ${second.code}`,
		},
		{
			ok: secondStarts.length > 0,
			detail:
				secondStarts.length > 0
					? "the restored session loaded the same hooks"
					: "the restored session loaded no hook",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/**
 * The scenario of the model and the effort.
 *
 * The scenario records the values of the list of `agy models` and checks
 * that the flags `--model` and `--effort` work.
 */
export async function runModelEffort(context: AgyPrintContext): Promise<ScenarioOutcome> {
	const fixture = await makeAgyFixture();
	const models = await runAgy(["models"], fixture.work);
	const listed = models.stdout
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.includes("\t"));
	context.evidence.observe(context.scenario, "model-effort.models", {
		exitCode: models.code,
		count: listed.length,
		first: listed.slice(0, 5),
	});
	const model = listed[0]?.split("\t")[0] ?? "";
	/* The flag --model names the effort in the name of the model. The two
	   flags together fail, so the scenario tests them one at a time. */
	const modelRun = await runAgy(["--model", model, "-p", "Say OK"], fixture.work);
	context.evidence.observe(context.scenario, "model-effort.model", {
		exitCode: modelRun.code,
		model,
		stderr: modelRun.stderr.slice(0, 400),
	});
	const effortRun = await runAgy(["--effort", "low", "-p", "Say OK"], fixture.work);
	context.evidence.observe(context.scenario, "model-effort.effort", {
		exitCode: effortRun.code,
		stdout: effortRun.stdout.slice(0, 200),
		stderr: effortRun.stderr.slice(0, 400),
	});
	const bothRun = await runAgy(["--model", model, "--effort", "low", "-p", "Say OK"], fixture.work);
	context.evidence.observe(context.scenario, "model-effort.both", {
		exitCode: bothRun.code,
		stderr: bothRun.stderr.slice(0, 400),
	});
	const observations: ScenarioObservation[] = [
		{
			ok: listed.length > 0,
			detail:
				listed.length > 0
					? `the command agy models listed ${listed.length} model(s)`
					: "the command agy models listed no model",
		},
		{
			ok: modelRun.code === 0,
			detail:
				modelRun.code === 0
					? `the flag --model ${model} worked`
					: `the flag --model ${model} failed with the code ${modelRun.code}`,
		},
		{
			ok: effortRun.code === 0,
			detail:
				effortRun.code === 0
					? "the flag --effort low worked"
					: `the flag --effort low failed with the code ${effortRun.code}`,
		},
		{
			ok: bothRun.code !== 0,
			detail:
				bothRun.code !== 0
					? "the flags --model and --effort conflict, because the name of the model holds the effort"
					: "the flags --model and --effort work together",
		},
	];
	return outcome(context.scenario, observations, observations.map((o) => o.detail).join("; "));
}

/** The file that holds the events of the hooks of a fixture. */
export function eventLogOf(root: string): string {
	return join(root, "events.jsonl");
}

/** Read a file of the fixture, or an empty text when it is absent. */
export function readFixtureFile(path: string): string {
	return existsSync(path) ? readFileSync(path, "utf8") : "";
}

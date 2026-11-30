/**
 * The pure parts of the Antigravity CLI proof.
 *
 * The module holds the verdict of a scenario, the redaction of the report and
 * the list of the scenarios. It never starts a program and never opens a
 * pane, so a test can check it without Antigravity CLI.
 */

import { homedir } from "node:os";

/** One observation of one scenario. */
export interface ScenarioObservation {
	/** The observation proves the scenario. */
	ok: boolean;
	/** The text that names the evidence of the observation. */
	detail?: string;
}

/** The verdict of one scenario. */
export type Verdict = "pass" | "fail" | "unavailable";

/** The result of one scenario of the proof. */
export interface ScenarioResult {
	/** The name of the scenario. */
	scenario: string;
	/** The verdict of the scenario. */
	verdict: Verdict;
	/** The reason of the verdict. */
	detail: string;
}

/** The part of the evidence store that holds a verdict. */
export interface VerdictSink {
	/** Record the result of one scenario. */
	verdict: (scenario: string, verdict: Verdict, detail: string) => void;
}

/**
 * Name the result of a scenario and record its verdict.
 *
 * The function gives the result the name of its scenario, so the report of a
 * run names the scenario and not the selection of the request. The function
 * records the verdict in the evidence store, so the file of the verdicts
 * holds the result of every scenario.
 */
export function recordVerdict(evidence: VerdictSink, name: string, result: ScenarioResult): ScenarioResult {
	const named = { ...result, scenario: name };
	evidence.verdict(name, named.verdict, named.detail);
	return named;
}

/** The scenarios of the Antigravity CLI proof. */
export const AGY_SCENARIOS = [
	"scope",
	"contract",
	"report",
	"identity",
	"prompt-delivery",
	"steering",
	"startup-block",
	"permission",
	"execution",
	"resume",
	"model-effort",
	"usage",
	"argv",
] as const;

/** One scenario of the Antigravity CLI proof. */
export type AgyScenario = (typeof AGY_SCENARIOS)[number];

/**
 * The verdict of a scenario.
 *
 * A scenario with no observation has the verdict `unavailable`. The proof
 * never writes `pass` without an observation.
 */
export function scenarioVerdict(observations: ScenarioObservation[]): Verdict {
	if (observations.length === 0) return "unavailable";
	if (observations.some((observation) => !observation.ok)) return "fail";
	return "pass";
}

/**
 * Hide the secret of the owner and the path of the home of the user.
 *
 * The report of a proof is public. It must not hold the token of the owner
 * and it must not hold the path of the home of the user. The function hides
 * the home folder of the user and each secret that the caller names.
 */
export function redactReport(text: string, secrets: string[] = []): string {
	let out = text;
	for (const secret of secrets) {
		if (secret) out = out.split(secret).join("[redacted]");
	}
	const home = homedir();
	if (home) out = out.split(home).join("[redacted]");
	out = out.replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[redacted]");
	return out;
}

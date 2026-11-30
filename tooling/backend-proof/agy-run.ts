/**
 * The runner of the Antigravity CLI proof.
 *
 * The runner calls the scenarios that the request names. It records the hash
 * of the protected files before the run and after the run. A change of a
 * hash is a failure of the run.
 */

import { changedFiles, protectedHashes } from "./agy-home.ts";
import type { AgyContext } from "./agy-scenarios.ts";
import { runContract, runIdentity, runReport, runScope } from "./agy-scenarios.ts";
import { runArgv } from "./agy-scenarios-argv.ts";
import { type AgyPaneContext, runPermission, runSteering, runUsage } from "./agy-scenarios-pane.ts";
import {
	type AgyPrintContext,
	runExecution,
	runModelEffort,
	runPromptDelivery,
	runResume,
} from "./agy-scenarios-print.ts";
import { runStartupBlock } from "./agy-scenarios-startup.ts";
import type { EvidenceStore } from "./evidence.ts";
import type { ScenarioOutcome } from "./scenarios.ts";
import type { ProofArgs } from "./shared.ts";

/** The options of the run of the Antigravity CLI proof. */
export interface AgyProofOptions {
	/** The arguments of the runner. */
	args: ProofArgs;
	/** The proof run id. */
	runId: string;
	/** The evidence store of the run. */
	evidence: EvidenceStore;
}

/** The result of one proof run. */
export interface ProofOutcome {
	/** The verdict of the run. */
	verdict: "pass" | "fail" | "unavailable";
	/** The result of each scenario. */
	results: ScenarioOutcome[];
}

/**
 * Run the Antigravity CLI proof.
 *
 * The function runs the scenarios that the request names. Every scenario
 * records its own evidence.
 */
export async function runAgyProof(options: AgyProofOptions): Promise<ProofOutcome> {
	const results: ScenarioOutcome[] = [];
	const scenario = options.args.scenario;
	const context: AgyContext = { evidence: options.evidence, scenario };
	const printContext: AgyPrintContext = { evidence: options.evidence, scenario };
	const paneContext: AgyPaneContext = { evidence: options.evidence, scenario };

	const before = protectedHashes();
	options.evidence.observe(scenario, "runner.hashes.before", before);

	const wants = (name: string) => scenario === "all" || scenario === name;

	if (wants("scope")) results.push(await runScope(context));
	if (wants("contract")) results.push(await runContract(context));
	if (wants("report")) results.push(await runReport(context));
	if (wants("identity")) results.push(await runIdentity(context));
	if (wants("prompt-delivery")) results.push(await runPromptDelivery(printContext));
	if (wants("steering")) results.push(await runSteering(paneContext));
	if (wants("startup-block")) results.push(await runStartupBlock(paneContext));
	if (wants("permission")) results.push(await runPermission(paneContext));
	if (wants("execution")) results.push(await runExecution(printContext));
	if (wants("resume")) results.push(await runResume(printContext));
	if (wants("model-effort")) results.push(await runModelEffort(printContext));
	if (wants("usage")) results.push(await runUsage(paneContext));
	if (wants("argv")) results.push(await runArgv(paneContext));

	const after = protectedHashes();
	const changed = changedFiles(before, after);
	options.evidence.observe(scenario, "runner.hashes.after", { after, changed });
	if (changed.length > 0) {
		results.push({
			scenario: "protected-files",
			verdict: "fail",
			detail: `the proof changed ${changed.length} protected file(s)`,
		});
	}

	const verdict: ProofOutcome["verdict"] = results.some((result) => result.verdict === "fail")
		? "fail"
		: results.some((result) => result.verdict === "unavailable")
			? "unavailable"
			: "pass";
	return { verdict, results };
}

/**
 * The runner of the Antigravity CLI proof.
 *
 * The runner calls the scenarios that the request names. It records the hash
 * of the protected files before the run and after the run. A change of a
 * hash is a failure of the run.
 */

import { recordVerdict } from "./agy.ts";
import { removeFixture } from "./agy-cleanup.ts";
import { createdFixtureRoots } from "./agy-fixture.ts";
import { changedFiles, protectedHashes } from "./agy-home.ts";
import type { AgyContext } from "./agy-scenarios.ts";
import { runContract, runIdentity, runScope } from "./agy-scenarios.ts";
import { runArgv } from "./agy-scenarios-argv.ts";
import { runExecution, runReport } from "./agy-scenarios-execution.ts";
import { type AgyPaneContext, runPermission, runUsage } from "./agy-scenarios-pane.ts";
import { type AgyPrintContext, runModelEffort, runPromptDelivery, runResume } from "./agy-scenarios-print.ts";
import { runStartupBlock } from "./agy-scenarios-startup.ts";
import { runSteering } from "./agy-scenarios-steering.ts";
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
	const run = async (name: string, action: () => Promise<ScenarioOutcome>) => {
		if (!wants(name)) return;
		results.push(recordVerdict(options.evidence, name, await action()));
	};

	try {
		await run("scope", () => runScope(context));
		await run("contract", () => runContract(context));
		await run("report", () => runReport(context));
		await run("identity", () => runIdentity(context));
		await run("prompt-delivery", () => runPromptDelivery(printContext));
		await run("steering", () => runSteering(printContext));
		await run("startup-block", () => runStartupBlock(paneContext));
		await run("permission", () => runPermission(paneContext));
		await run("execution", () => runExecution(printContext));
		await run("resume", () => runResume(printContext));
		await run("model-effort", () => runModelEffort(printContext));
		await run("usage", () => runUsage(paneContext));
		await run("argv", () => runArgv(paneContext));
	} finally {
		/* The proof removes only the folders that it built itself. */
		for (const root of createdFixtureRoots()) {
			removeFixture(root);
		}
	}

	const after = protectedHashes();
	const changed = changedFiles(before, after);
	options.evidence.observe(scenario, "runner.hashes.after", { after, changed });
	if (changed.length > 0) {
		const detail = `the proof changed ${changed.length} protected file(s)`;
		options.evidence.verdict("protected-files", "fail", detail);
		results.push({ scenario: "protected-files", verdict: "fail", detail });
	}

	const verdict: ProofOutcome["verdict"] = results.some((result) => result.verdict === "fail")
		? "fail"
		: results.some((result) => result.verdict === "unavailable")
			? "unavailable"
			: "pass";
	return { verdict, results };
}

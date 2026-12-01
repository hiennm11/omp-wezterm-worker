/**
 * The smoke test of the production Antigravity CLI backend.
 *
 * The script runs the real extension through its own tools against the real
 * Antigravity CLI program and the real Herdr. It proves what the extension
 * does.
 *
 * The script never touches the checkout of the user. It uses a temporary
 * state directory and a temporary fixture. It closes only the panes and the
 * processes that it created. A pane or a process of the user is never
 * closed, and the script never ends a process by its name alone.
 *
 * The script never answers the trust dialog of the program. A worker in a
 * folder that the program does not trust waits at that dialog, and the step
 * stops there. The owner decides.
 *
 * Run it with:
 *
 *   node tooling/agy-smoke.ts
 */

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/* The module must load before the extension. It removes the variables that
   make the extension a worker. */
import "./claude-smoke-env.ts";
import { sessionContext } from "../tests/harness.ts";
import { geminiHomeHashes } from "./agy-smoke-home.ts";
import { weztermExists } from "./agy-smoke-machine.ts";
import { fixtureMayBeRemoved, geminiHomeDifference, panesToClose, WEZTERM_PATH } from "./agy-smoke-rules.ts";
import { type AgyObservation, runVerdict } from "./agy-smoke-rules-run.ts";
import {
	cleanUp,
	makeHost,
	makeRepo,
	observationsOf,
	report,
	type SmokeState,
	sessionDirOf,
	userPanesBefore,
	writeSmokeConfig,
} from "./agy-smoke-shared.ts";
import { STEP_NAMES } from "./agy-smoke-steps.ts";
import { stepChannelTools, stepReportReachesOwner, stepSpawnAndReport } from "./agy-smoke-steps-herdr.ts";
import {
	stepCancel,
	stepNote,
	stepResume,
	stepSteer,
	stepTrustDialog,
} from "./agy-smoke-steps-herdr-life.ts";
import {
	stepWeztermCancel,
	stepWeztermNote,
	stepWeztermResume,
	stepWeztermSpawn,
	stepWeztermSteer,
} from "./agy-smoke-steps-wezterm.ts";

/**
 * The name that every folder of the smoke test holds.
 *
 * The cleanup removes a folder only when its name starts with this text.
 */
const FIXTURE_NAME = "agy-smoke-fixture-";

/** The session id of the smoke test. The release needs an owner. */
const SESSION_ID = "agy-smoke-session";

/**
 * Build the state of the smoke test.
 *
 * The function builds the host, the temporary state directory and the
 * temporary fixture. The fixture sits in a new folder under the temporary
 * folder of the machine, so the smoke test never writes into a checkout of
 * the user.
 */
function makeState(runtime: string): SmokeState {
	const stateDir = mkdtempSync(join(tmpdir(), "agy-smoke-state-"));
	const fixture = mkdtempSync(join(tmpdir(), FIXTURE_NAME));
	const repo = makeRepo(fixture);
	writeSmokeConfig(stateDir, runtime);
	return {
		host: makeHost(stateDir, repo, SESSION_ID),
		stateDir,
		fixture,
		repo,
		ownPanes: [],
		ownWorkers: [],
		sessionDirs: new Map(),
		lines: [],
		homeBefore: geminiHomeHashes(),
		userPanesBefore: [],
		firstWorkerId: null,
		firstConversationId: null,
		stoppedAtTrustDialog: false,
		trustDialogText: "",
	};
}

/**
 * Remove the fixture folder of the smoke test.
 *
 * The guard keeps the cleanup away from every other folder of the machine.
 * The folder holds no work of the user, so the cleanup removes it.
 */
function removeFixture(state: SmokeState): void {
	if (!fixtureMayBeRemoved(state.fixture, tmpdir(), FIXTURE_NAME)) {
		console.log(`note: the fixture folder ${state.fixture} stays, because its name does not match`);
		return;
	}
	try {
		rmSync(state.fixture, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
	} catch {
		console.log(`note: the fixture folder ${state.fixture} is still held by the program`);
	}
}

/**
 * The observations of every run of the smoke test.
 *
 * The function gathers the observations of the runs, so the steps that
 * check the calls of the client read one list.
 */
function allObservations(state: SmokeState): AgyObservation[] {
	const found: AgyObservation[] = [];
	for (const workerId of state.ownWorkers) {
		found.push(...observationsOf(sessionDirOf(state, workerId), workerId));
	}
	return found;
}

/**
 * Run the smoke test on one runtime.
 *
 * The function runs every step and prints the report. It gives 0 only when
 * every step passed.
 */
async function runSteps(state: SmokeState, runtime: "herdr" | "wezterm"): Promise<void> {
	if (runtime === "herdr") {
		await stepSpawnAndReport(state);
		if (state.stoppedAtTrustDialog) return;
		await stepChannelTools(state);
		await stepReportReachesOwner(state);
		await stepSteer(state);
		await stepNote(state);
		await stepResume(state);
		await stepCancel(state);
		await stepTrustDialog(state);
		return;
	}
	await stepWeztermSpawn(state);
	await stepWeztermSteer(state);
	await stepWeztermNote(state);
	await stepWeztermResume(state);
	await stepWeztermCancel(state);
}

/**
 * Run the smoke test.
 *
 * The function runs the steps of Herdr, and then the steps of WezTerm when
 * the program of WezTerm exists. A step that cannot run is listed as not
 * run. The function gives 0 only when every step passed.
 */
async function runSmoke(): Promise<number> {
	const state = makeState("herdr");
	state.userPanesBefore = await userPanesBefore();
	const weztermPath = WEZTERM_PATH;
	const weztermPresent = weztermExists(weztermPath);

	try {
		await state.host.fire("session_start", sessionContext(state.repo, SESSION_ID));
		await runSteps(state, "herdr");
		if (state.stoppedAtTrustDialog) {
			console.log(
				`STOPPED: the run waits at the trust dialog of the program. The owner decides. ` +
					`The dialog held: ${state.trustDialogText.replace(/\n/g, " | ").slice(0, 400)}`,
			);
		}
		if (!weztermPresent) {
			report(
				state,
				"not-run",
				STEP_NAMES.weztermSpawn,
				`the program of WezTerm is absent at ${weztermPath}, so no step of WezTerm ran`,
			);
			for (const name of [
				STEP_NAMES.weztermSteer,
				STEP_NAMES.weztermNote,
				STEP_NAMES.weztermResume,
				STEP_NAMES.weztermCancel,
			]) {
				report(state, "not-run", name, `the program of WezTerm is absent at ${weztermPath}`);
			}
		} else {
			const weztermState = makeState("wezterm");
			weztermState.ownPanes = [];
			try {
				await weztermState.host.fire("session_start", sessionContext(weztermState.repo, SESSION_ID));
				await runSteps(weztermState, "wezterm");
			} finally {
				await cleanUp(weztermState);
				await weztermState.host.cleanup().catch(() => undefined);
				removeFixture(weztermState);
			}
			state.lines.push(...weztermState.lines);
		}
	} catch (error) {
		console.log(
			`FAIL: the smoke test stopped on an error (${error instanceof Error ? error.message : String(error)})`,
		);
	} finally {
		await cleanUp(state);
		await state.host.cleanup().catch(() => undefined);
		removeFixture(state);
	}

	const homeAfter = geminiHomeHashes();
	const difference = geminiHomeDifference(state.homeBefore, homeAfter);
	if (difference.configChanged) {
		report(
			state,
			"fail",
			STEP_NAMES.homeUnchanged,
			`the folder ~/.gemini/config changed: ${state.homeBefore.configHash} -> ${homeAfter.configHash}`,
		);
	} else if (difference.settingsChanged) {
		report(
			state,
			"fail",
			STEP_NAMES.homeUnchanged,
			`the file ~/.gemini/antigravity-cli/settings.json changed: ${state.homeBefore.settingsHash} -> ${homeAfter.settingsHash}`,
		);
	} else {
		report(
			state,
			"pass",
			STEP_NAMES.homeUnchanged,
			`the folder ~/.gemini/config keeps the hash ${homeAfter.configHash}; the settings keep the hash ${homeAfter.settingsHash}`,
		);
	}

	const closed = panesToClose(state.ownPanes, state.userPanesBefore, []);
	console.log(`the panes of the smoke test: ${closed.join(", ") || "none"}`);
	console.log(`the observations of the runs: ${allObservations(state).length}`);

	const verdict = runVerdict(state.lines);
	if (verdict.reason !== null) console.log(`FAIL: ${verdict.reason}`);
	return verdict.code;
}

process.exit(await runSmoke());

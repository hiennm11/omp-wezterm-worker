import assert from "node:assert/strict";
import { test } from "node:test";

import { redactReport, scenarioVerdict } from "../tooling/backend-proof/agy.ts";
import { hashOfFile } from "../tooling/backend-proof/agy-home.ts";
import { BACKENDS, parseArgs, SCENARIOS } from "../tooling/backend-proof/shared.ts";

test("the argument parser accepts the backend agy", () => {
	const args = parseArgs([
		"--backend",
		"agy",
		"--scenario",
		"all",
		"--evidence-dir",
		"C:\\proof\\agy",
	]);
	assert.equal(args.backend, "agy");
	assert.equal(args.scenario, "all");
	assert.equal(args.evidenceDir, "C:\\proof\\agy");
});

test("the argument parser refuses an unknown backend", () => {
	assert.throws(
		() => parseArgs(["--backend", "gemini", "--scenario", "all", "--evidence-dir", "C:\\p"]),
		/unknown backend|backend must be/i,
	);
});

test("the argument parser refuses a missing evidence directory", () => {
	assert.throws(
		() => parseArgs(["--backend", "agy", "--scenario", "all"]),
		/--evidence-dir/,
	);
});

test("the backend list holds agy", () => {
	assert.ok(BACKENDS.includes("agy"), "the parser must accept the backend agy");
});

test("the scenario list holds the thirteen scenarios of the proof", () => {
	const expected = [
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
	];
	for (const name of expected) {
		assert.ok(SCENARIOS.includes(name as never), `the scenario ${name} must exist`);
	}
});

test("the hash of a missing file is the text missing", () => {
	assert.equal(hashOfFile("C:\\proof\\does-not-exist.json"), "missing");
});

test("the verdict of a scenario with no observation is unavailable", () => {
	assert.equal(scenarioVerdict([]), "unavailable");
});

test("the verdict of a scenario with a passing observation is pass", () => {
	assert.equal(scenarioVerdict([{ ok: true }]), "pass");
});

test("the verdict of a scenario with a failing observation is fail", () => {
	assert.equal(scenarioVerdict([{ ok: true }, { ok: false }]), "fail");
});

test("the report hides the secret of the owner", () => {
	const report = redactReport("token=abc123secret", ["abc123secret"]);
	assert.ok(!report.includes("abc123secret"), "the report must hide the token");
	assert.ok(report.includes("[redacted]"), "the report must name the redaction");
});

test("the report hides the path of the home of the user", () => {
	const report = redactReport("the file C:\\Users\\Admin\\.gemini\\settings.json changed", []);
	assert.ok(!report.includes("C:\\Users\\Admin"), "the report must hide the home path");
	assert.ok(report.includes("[redacted]"), "the report must name the redaction");
});

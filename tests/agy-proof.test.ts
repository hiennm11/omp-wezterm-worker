import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { test } from "node:test";

import { recordVerdict, redactReport, scenarioVerdict } from "../tooling/backend-proof/agy.ts";
import { mayRemove, removeFixture } from "../tooling/backend-proof/agy-cleanup.ts";
import { createdFixtureRoots } from "../tooling/backend-proof/agy-fixture.ts";
import { changedFiles, hashOfFile, protectedFiles } from "../tooling/backend-proof/agy-home.ts";
import { createEvidenceStore, verdictFile } from "../tooling/backend-proof/evidence.ts";
import { BACKENDS, parseArgs, SCENARIOS } from "../tooling/backend-proof/shared.ts";

test("the argument parser accepts the backend agy", () => {
	const args = parseArgs(["--backend", "agy", "--scenario", "all", "--evidence-dir", "C:\\proof\\agy"]);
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
	assert.throws(() => parseArgs(["--backend", "agy", "--scenario", "all"]), /--evidence-dir/);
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

test("the evidence store writes the verdict of a scenario into its file", () => {
	const dir = mkdtempSync(join(tmpdir(), "proof-agy-test-"));
	const store = createEvidenceStore(dir, "agy", "run-1");
	store.verdict("scope", "pass", "the hook ran");
	assert.equal(existsSync(verdictFile(dir)), true, "the store must write the file of the verdicts");
	const written = JSON.parse(readFileSync(verdictFile(dir), "utf8")) as {
		backend: string;
		results: Array<{ scenario: string; verdict: string; detail: string }>;
	};
	assert.equal(written.backend, "agy");
	assert.deepEqual(written.results, [{ scenario: "scope", verdict: "pass", detail: "the hook ran" }]);
});

test("the runner records the verdict of a scenario under the name of the scenario", () => {
	const recorded: Array<{ scenario: string; verdict: string; detail: string }> = [];
	const sink = {
		verdict: (scenario: string, verdict: string, detail: string) => {
			recorded.push({ scenario, verdict, detail });
		},
	};
	const result = recordVerdict(sink, "scope", {
		scenario: "all",
		verdict: "pass",
		detail: "the hook ran",
	});
	assert.equal(result.scenario, "scope", "the result must name its scenario");
	assert.deepEqual(recorded, [{ scenario: "scope", verdict: "pass", detail: "the hook ran" }]);
});

test("the cleanup accepts a folder of the proof under the temporary folder", () => {
	const folder = join(tmpdir(), "proof-agy-abc123");
	assert.equal(mayRemove(folder), true, "the cleanup must accept a folder of the proof");
});

test("the cleanup refuses a folder with another name", () => {
	assert.equal(mayRemove(join(tmpdir(), "other-proof-abc123")), false);
	assert.equal(mayRemove(join(tmpdir(), "proof-claude-abc123")), false);
	assert.equal(mayRemove(join(tmpdir(), "abc123")), false);
});

test("the cleanup refuses a folder of the proof outside the temporary folder", () => {
	assert.equal(mayRemove(join("C:\\Users\\Admin", "proof-agy-abc123")), false);
	assert.equal(
		mayRemove(join("C:\\Users\\Admin\\AppData\\Local\\Temp\\proof-agy-abc123", "..", "..")),
		false,
	);
});

test("the cleanup keeps a folder that it must not remove", () => {
	const folder = join(tmpdir(), "keep-me-abc123");
	mkdirSync(folder, { recursive: true });
	try {
		assert.equal(removeFixture(folder), null, "the cleanup must keep a folder with another name");
		assert.equal(existsSync(folder), true, "the cleanup must not remove a folder with another name");
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

test("the cleanup removes a folder of the proof", () => {
	const folder = mkdtempSync(join(tmpdir(), "proof-agy-"));
	try {
		assert.equal(removeFixture(folder), folder, "the cleanup must remove a folder of the proof");
		assert.equal(existsSync(folder), false, "the cleanup must remove the folder of the proof");
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});

test("the cleanup removes only the folders that the proof built", () => {
	const roots = createdFixtureRoots();
	assert.ok(Array.isArray(roots), "the proof must list the folders that it built");
	for (const root of roots) {
		assert.ok(
			basename(root).startsWith("proof-agy-"),
			"the proof must build its fixture under the name of the proof",
		);
		assert.ok(
			resolve(root).startsWith(resolve(tmpdir()) + sep),
			"the proof must build its fixture under the temporary folder",
		);
	}
});

test("the proof protects the hooks of the user and the trust of the user", () => {
	const files = protectedFiles();
	assert.ok(
		files.some((file) => file.endsWith(".gemini\\config\\hooks.json")),
		"the proof must protect the hooks of the user",
	);
	assert.ok(
		files.some((file) => file.endsWith(".gemini\\antigravity-cli\\settings.json")),
		"the proof must protect the trust of the user",
	);
});

test("an unchanged hash gives no changed file", () => {
	const before = { "C:\\a.json": "abc", "C:\\b.json": "def" };
	assert.deepEqual(changedFiles(before, { ...before }), []);
});

test("a changed hash gives the changed file", () => {
	const before = { "C:\\a.json": "abc", "C:\\b.json": "def" };
	assert.deepEqual(changedFiles(before, { "C:\\a.json": "abc", "C:\\b.json": "xyz" }), ["C:\\b.json"]);
});

test("a file that appears gives the new file", () => {
	assert.deepEqual(changedFiles({ "C:\\a.json": "abc" }, { "C:\\a.json": "abc", "C:\\b.json": "x" }), [
		"C:\\b.json",
	]);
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
	const home = homedir();
	const report = redactReport(`the file ${join(home, ".gemini", "settings.json")} changed`, []);
	assert.ok(!report.includes(home), "the report must hide the home path");
	assert.ok(report.includes("[redacted]"), "the report must name the redaction");
});

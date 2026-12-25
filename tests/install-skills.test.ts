/**
 * Tests for safe skill install and uninstall in `scripts/install.sh` and `scripts/uninstall.sh`.
 *
 * Every test runs the real shell script through Git Bash with isolated
 * `OMP_AGENT_DIR` and `OMP_BIN` inside a temporary directory.
 */

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = join(import.meta.dirname, "..");
const GIT_BASH = "C:/Program Files/Git/bin/bash.exe";
const CHECKSUM_FILE = ".installed.sha256";

function normalizeEol(text: string): string {
	return text.replace(/\r/g, "");
}

function sha256Normalized(text: string): string {
	return createHash("sha256").update(normalizeEol(text), "utf8").digest("hex");
}

function flipEol(text: string): string {
	const lf = normalizeEol(text);
	return text.includes("\r\n") ? lf : lf.replace(/\n/g, "\r\n");
}

function readChecksums(filePath: string): Map<string, string> {
	const map = new Map<string, string>();
	if (!existsSync(filePath)) return map;
	for (const line of readFileSync(filePath, "utf8").split(/\r?\n/)) {
		const match = /^([0-9a-f]{64})\s+(.+)$/.exec(line.trim());
		if (match) map.set(match[2], match[1]);
	}
	return map;
}

function toPosixOrWin(p: string): string {
	return p.replace(/\\/g, "/");
}

interface Sandbox {
	root: string;
	agentDir: string;
	ompBin: string;
	runScript: (script: string, args?: string[]) => { code: number; out: string };
}

function withSandbox(fn: (box: Sandbox) => void): void {
	const root = mkdtempSync(join(tmpdir(), "wt-install-skills-"));
	const agentDir = join(root, "home", "agent");
	const ompBin = join(root, "fake-omp.sh");
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(ompBin, "#!/usr/bin/env bash\nexit 0\n", "utf8");
	const env: NodeJS.ProcessEnv = {
		...process.env,
		OS: "Windows_NT",
		OMP_AGENT_DIR: toPosixOrWin(agentDir),
		OMP_BIN: toPosixOrWin(ompBin),
	};
	const runScript = (script: string, args: string[] = []) => {
		const res = spawnSync(GIT_BASH, [script, ...args], {
			cwd: ROOT,
			encoding: "utf8",
			env,
		});
		assert.equal(res.error, undefined, `bash failed to start: ${res.error?.message}`);
		return { code: res.status ?? 1, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
	};
	try {
		fn({ root, agentDir, ompBin, runScript });
	} finally {
		rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
	}
}

function pathExistsOrLink(p: string): boolean {
	try {
		lstatSync(p);
		return true;
	} catch {
		return false;
	}
}

test("first install writes the skill files and checksums", () => {
	withSandbox((box) => {
		const res = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(res.code, 0, res.out);

		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		const evalSkillDir = join(box.agentDir, "skills", "worker-eval");
		const paneSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "SKILL.md"), "utf8");
		const tplSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "task-template.md"), "utf8");
		const evalSrc = readFileSync(join(ROOT, "skills", "worker-eval", "SKILL.md"), "utf8");

		assert.equal(normalizeEol(readFileSync(join(paneSkillDir, "SKILL.md"), "utf8")), normalizeEol(paneSrc));
		assert.equal(
			normalizeEol(readFileSync(join(paneSkillDir, "task-template.md"), "utf8")),
			normalizeEol(tplSrc),
		);
		assert.equal(normalizeEol(readFileSync(join(evalSkillDir, "SKILL.md"), "utf8")), normalizeEol(evalSrc));

		const paneSums = readChecksums(join(paneSkillDir, CHECKSUM_FILE));
		assert.equal(paneSums.get("SKILL.md"), sha256Normalized(paneSrc));
		assert.equal(paneSums.get("task-template.md"), sha256Normalized(tplSrc));

		const evalSums = readChecksums(join(evalSkillDir, CHECKSUM_FILE));
		assert.equal(evalSums.get("SKILL.md"), sha256Normalized(evalSrc));
	});
});

test("install over an unchanged file updates it and records the new checksum", () => {
	withSandbox((box) => {
		assert.equal(box.runScript("scripts/install.sh", ["--no-config"]).code, 0);

		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		const oldContent = "# Older installed skill\n";
		const tplSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "task-template.md"), "utf8");
		writeFileSync(join(paneSkillDir, "SKILL.md"), oldContent, "utf8");
		writeFileSync(
			join(paneSkillDir, CHECKSUM_FILE),
			`${sha256Normalized(oldContent)}  SKILL.md\n${sha256Normalized(tplSrc)}  task-template.md\n`,
			"utf8",
		);

		const res = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(res.code, 0, res.out);

		const paneSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "SKILL.md"), "utf8");
		assert.equal(normalizeEol(readFileSync(join(paneSkillDir, "SKILL.md"), "utf8")), normalizeEol(paneSrc));
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), false);
		assert.equal(readChecksums(join(paneSkillDir, CHECKSUM_FILE)).get("SKILL.md"), sha256Normalized(paneSrc));
	});
});

test("install over a changed file keeps it, writes .new, prints both names, and cleans .new later", () => {
	withSandbox((box) => {
		assert.equal(box.runScript("scripts/install.sh", ["--no-config"]).code, 0);

		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		const localEdit = "# Local custom edit\n";
		const origSums = readChecksums(join(paneSkillDir, CHECKSUM_FILE));
		writeFileSync(join(paneSkillDir, "SKILL.md"), localEdit, "utf8");

		const res = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(res.code, 0, res.out);

		const paneSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "SKILL.md"), "utf8");
		assert.equal(readFileSync(join(paneSkillDir, "SKILL.md"), "utf8"), localEdit);
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), true);
		assert.equal(
			normalizeEol(readFileSync(join(paneSkillDir, "SKILL.md.new"), "utf8")),
			normalizeEol(paneSrc),
		);
		assert.ok(res.out.includes("SKILL.md"), `output must name SKILL.md: ${res.out}`);
		assert.ok(res.out.includes("SKILL.md.new"), `output must name SKILL.md.new: ${res.out}`);

		const afterSums = readChecksums(join(paneSkillDir, CHECKSUM_FILE));
		assert.notEqual(afterSums.get("SKILL.md"), sha256Normalized(localEdit));
		assert.equal(afterSums.get("SKILL.md"), origSums.get("SKILL.md"));

		writeFileSync(join(paneSkillDir, "SKILL.md"), paneSrc, "utf8");
		const second = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(second.code, 0, second.out);
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), false);
		assert.equal(readChecksums(join(paneSkillDir, CHECKSUM_FILE)).get("SKILL.md"), sha256Normalized(paneSrc));
	});
});

test("install without a checksum file keeps a different file and records an equal file", () => {
	withSandbox((box) => {
		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		mkdirSync(paneSkillDir, { recursive: true });
		const custom = "# Pre-existing local file\n";
		const tplSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "task-template.md"), "utf8");
		writeFileSync(join(paneSkillDir, "SKILL.md"), custom, "utf8");
		writeFileSync(join(paneSkillDir, "task-template.md"), tplSrc, "utf8");

		const res = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(res.code, 0, res.out);

		assert.equal(readFileSync(join(paneSkillDir, "SKILL.md"), "utf8"), custom);
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), true);
		assert.ok(res.out.includes("SKILL.md"), `output must name SKILL.md: ${res.out}`);
		assert.ok(res.out.includes("SKILL.md.new"), `output must name SKILL.md.new: ${res.out}`);

		const sums = readChecksums(join(paneSkillDir, CHECKSUM_FILE));
		assert.equal(sums.has("SKILL.md"), false);
		assert.equal(sums.get("task-template.md"), sha256Normalized(tplSrc));
		assert.equal(existsSync(join(paneSkillDir, "task-template.md.new")), false);
	});
});

test("a file that differs only in its line endings is not a changed file", () => {
	withSandbox((box) => {
		assert.equal(box.runScript("scripts/install.sh", ["--no-config"]).code, 0);

		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		const paneSrc = readFileSync(join(ROOT, "skills", "wezterm-omp-pane-ops", "SKILL.md"), "utf8");
		writeFileSync(join(paneSkillDir, "SKILL.md"), flipEol(paneSrc), "utf8");

		const res = box.runScript("scripts/install.sh", ["--no-config"]);
		assert.equal(res.code, 0, res.out);
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), false);
		assert.equal(readChecksums(join(paneSkillDir, CHECKSUM_FILE)).get("SKILL.md"), sha256Normalized(paneSrc));
	});
});

test("uninstall of a junction removes only the junction and keeps every target file", () => {
	withSandbox((box) => {
		assert.equal(box.runScript("scripts/install.sh", ["--no-config"]).code, 0);

		const skillsRoot = join(box.agentDir, "skills");
		const paneSkillDir = join(skillsRoot, "wezterm-omp-pane-ops");
		const evalSkillDir = join(skillsRoot, "worker-eval");
		const targetDir = join(box.root, "external-skill");
		mkdirSync(targetDir, { recursive: true });
		writeFileSync(join(targetDir, "keep.md"), "# Keep target file\n", "utf8");

		rmSync(paneSkillDir, { recursive: true, force: true });
		symlinkSync(targetDir, paneSkillDir, "junction");

		const res = box.runScript("scripts/uninstall.sh", ["--keep-config", "--keep-state"]);
		assert.equal(res.code, 0, res.out);

		assert.equal(pathExistsOrLink(paneSkillDir), false, "junction must be removed");
		assert.equal(readFileSync(join(targetDir, "keep.md"), "utf8"), "# Keep target file\n");
		assert.equal(pathExistsOrLink(evalSkillDir), false, "worker-eval skill must be removed");
	});
});

test("uninstall of a real folder keeps changed and untracked files and removes unchanged files", () => {
	withSandbox((box) => {
		assert.equal(box.runScript("scripts/install.sh", ["--no-config"]).code, 0);

		const paneSkillDir = join(box.agentDir, "skills", "wezterm-omp-pane-ops");
		const evalSkillDir = join(box.agentDir, "skills", "worker-eval");
		writeFileSync(join(paneSkillDir, "SKILL.md"), "# Local override\n", "utf8");
		writeFileSync(join(paneSkillDir, "SKILL.md.new"), "# Stale new\n", "utf8");
		writeFileSync(join(paneSkillDir, "notes.md"), "# Extra user file\n", "utf8");

		const res = box.runScript("scripts/uninstall.sh", ["--keep-config", "--keep-state"]);
		assert.equal(res.code, 0, res.out);

		assert.equal(readFileSync(join(paneSkillDir, "SKILL.md"), "utf8"), "# Local override\n");
		assert.equal(readFileSync(join(paneSkillDir, "notes.md"), "utf8"), "# Extra user file\n");
		assert.ok(res.out.includes("SKILL.md"), `output must name SKILL.md: ${res.out}`);
		assert.ok(res.out.includes("notes.md"), `output must name notes.md: ${res.out}`);
		assert.equal(existsSync(join(paneSkillDir, "task-template.md")), false);
		assert.equal(existsSync(join(paneSkillDir, "SKILL.md.new")), false);
		assert.equal(existsSync(join(paneSkillDir, CHECKSUM_FILE)), false);
		assert.equal(existsSync(paneSkillDir), true, "non-empty skill folder must stay");
		assert.equal(existsSync(evalSkillDir), false, "empty skill folder must be removed");
	});
});

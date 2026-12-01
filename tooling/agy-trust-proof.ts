/**
 * The proof of the trust of the folder of an isolated Antigravity CLI worker.
 *
 * The script runs the real Antigravity CLI program against the real Herdr in
 * a throwaway session. It starts the program with the file of the settings
 * of a session that holds the key `trustedWorkspaces` with the path of a
 * fresh worktree.
 *
 * The script never answers a dialog. It reads the pane and never sends a
 * key. It never writes under the home folder of the user, and it records the
 * hash of the file of the user before the run and after it.
 *
 * Run it with:
 *
 *   node tooling/agy-trust-proof.ts
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/** The socket of the session of Herdr. */
const SOCKET = process.env.HERDR_SOCKET_PATH ?? "";

/** The text of the trust dialog of the program. */
const TRUST_DIALOG = "Do you trust the contents of this project?";

/** The name of the folder of the proof. */
const FIXTURE_NAME = "agy-trust-proof-";

/** The directory of the binary of the program. */
const AGY_BIN_DIR = "C:\\Users\\Admin\\AppData\\Local\\agy\\bin";

/** The directory of the binary of Herdr. */
const HERDR_BIN_DIR =
	"C:\\Users\\Admin\\.herdr\\packages\\standalone\\releases\\0.9.5-x86_64-pc-windows-msvc";

/** The directory of the command processor of Windows. */
const SYSTEM32_DIR = "C:\\Windows\\System32";

/** The file of the settings of the user. */
function userSettingsFile(): string {
	return join(homedir(), ".gemini", "antigravity-cli", "settings.json");
}

/** The hash of a file, or the text `missing` when the file is absent. */
function hashOfFile(file: string): string {
	if (!existsSync(file)) return "missing";
	return createHash("sha256").update(readFileSync(file)).digest("hex");
}

/** The trusted workspaces of the user. */
function userTrustedWorkspaces(): string[] {
	if (!existsSync(userSettingsFile())) return [];
	const parsed: unknown = JSON.parse(readFileSync(userSettingsFile(), "utf8"));
	if (typeof parsed !== "object" || parsed === null) return [];
	if (!("trustedWorkspaces" in parsed)) return [];
	const value = parsed.trustedWorkspaces;
	if (!Array.isArray(value)) return [];
	return value.filter((entry): entry is string => typeof entry === "string");
}

/** The PATH of a pane that finds the program and the command processor. */
function panePath(): string {
	const parts = (process.env.PATH ?? "").split(";").filter(Boolean);
	const wanted = [AGY_BIN_DIR, HERDR_BIN_DIR, SYSTEM32_DIR];
	const kept = parts.filter((part) => !wanted.some((dir) => part.toLowerCase() === dir.toLowerCase()));
	return [...wanted, ...kept].join(";");
}

/** Run a command of Herdr with the socket of the session. */
function herdr(args: string[]): string {
	return execFileSync("herdr", args, {
		encoding: "utf8",
		windowsHide: true,
		env: { ...process.env, HERDR_SOCKET_PATH: SOCKET },
	});
}

/**
 * Run a command of Herdr and return its answer.
 *
 * A command that fails returns the text of the answer and the code. The
 * control run of the proof expects the failure `agent_not_ready`.
 */
function herdrAnswer(args: string[]): { code: number; text: string } {
	try {
		return { code: 0, text: herdr(args) };
	} catch (error) {
		const failure = error as { stdout?: string; stderr?: string };
		return { code: 1, text: `${failure.stdout ?? ""}${failure.stderr ?? ""}` };
	}
}

/**
 * Open a workspace of Herdr and return the id of its pane.
 *
 * A throwaway session holds no pane, so the proof creates a workspace. The
 * pane of the workspace runs in the folder of the worktree.
 */
function openPane(cwd: string): string {
	const out = herdr([
		"workspace",
		"create",
		"--cwd",
		cwd,
		"--label",
		"proof",
		"--no-focus",
		"--env",
		`PATH=${panePath()}`,
	]);
	const reply = JSON.parse(out) as { result?: { root_pane?: { pane_id?: string } } };
	const paneId = reply.result?.root_pane?.pane_id;
	if (!paneId) throw new Error(`the reply of Herdr holds no pane id: ${out}`);
	return paneId;
}

/** The text of a pane. */
function paneText(paneId: string): string {
	try {
		return herdr(["pane", "read", paneId, "--lines", "80"]);
	} catch {
		return "";
	}
}

/** Close a pane. */
function closePane(paneId: string): void {
	try {
		herdr(["pane", "close", paneId]);
	} catch {
		/* the pane may already be gone */
	}
}

/** Wait for a number of milliseconds. */
function wait(ms: number): Promise<void> {
	const { promise, resolve } = Promise.withResolvers<void>();
	setTimeout(resolve, ms);
	return promise;
}

/** Build a repository under the temporary folder of the machine. */
function makeRepo(parent: string): string {
	const dir = join(parent, "repo");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "baseline.txt"), "BASELINE\n", "utf8");
	execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
	execFileSync("git", ["config", "user.name", "Proof"], { cwd: dir });
	execFileSync("git", ["config", "user.email", "proof@example.invalid"], { cwd: dir });
	execFileSync("git", ["add", "-A"], { cwd: dir });
	execFileSync("git", ["commit", "-m", "init"], { cwd: dir });
	return dir;
}

/**
 * The path of the worktree of the proof.
 *
 * The worktree is a checkout of the repository of the proof. The extension
 * creates such a worktree for an isolated worker.
 */
function makeWorktree(repo: string, parent: string): string {
	const dir = join(parent, "worktree");
	execFileSync("git", ["worktree", "add", "-b", "omp/worker/proof", dir, "HEAD"], { cwd: repo });
	return dir;
}

/** Run the proof and report the result. */
async function main(): Promise<number> {
	const parent = join(tmpdir(), `${FIXTURE_NAME}${process.pid}`);
	mkdirSync(parent, { recursive: true });
	const settingsFile = join(parent, "settings.json");
	const hashBefore = hashOfFile(userSettingsFile());
	const workspacesBefore = userTrustedWorkspaces();
	let paneId: string | null = null;
	try {
		const repo = makeRepo(parent);
		const worktree = makeWorktree(repo, parent);
		/* The settings of the session hold the path of the worktree in the
		   form that the proof tests. The form `windows` holds backslashes
		   like the trust store of the user, and the form `slash` holds
		   forward slashes. */
		const form = process.env.AGY_TRUST_FORM ?? "windows";
		const trusted = form === "slash" ? worktree.replace(/\\/g, "/") : worktree;
		writeFileSync(settingsFile, JSON.stringify({ trustedWorkspaces: [trusted] }, null, 2), "utf8");
		console.log(`the form of the path: ${form}`);
		console.log(`the worktree of the proof: ${worktree}`);
		console.log(`the settings of the session: ${settingsFile}`);

		/* The control run starts the program without the flag. It must
		   show the trust dialog, so the run with the flag proves that the
		   flag skips the dialog. */
		if (process.env.AGY_TRUST_CONTROL === "1") {
			const controlPane = openPane(worktree);
			try {
				const controlName = `proofctl${controlPane
					.replace(/[^a-zA-Z0-9]/g, "")
					.toLowerCase()
					.slice(0, 18)}`;
				const control = herdrAnswer([
					"agent",
					"start",
					controlName,
					"--kind",
					"agy",
					"--pane",
					controlPane,
					"--timeout",
					"90000",
				]);
				await wait(20_000);
				const controlText = paneText(controlPane);
				console.log(`the answer of the control start: ${control.text.trim()}`);
				console.log(`the control run holds the trust dialog: ${controlText.includes(TRUST_DIALOG)}`);
				console.log(`the control pane text: ${controlText.slice(-800)}`);
			} finally {
				closePane(controlPane);
			}
		}

		paneId = openPane(worktree);
		const name = `prooftrust${paneId
			.replace(/[^a-zA-Z0-9]/g, "")
			.toLowerCase()
			.slice(0, 20)}`;
		const start = herdr([
			"agent",
			"start",
			name,
			"--kind",
			"agy",
			"--pane",
			paneId,
			"--timeout",
			"90000",
			"--",
			"--settings",
			settingsFile,
		]);
		console.log(`the answer of the start: ${start.trim()}`);
		await wait(20_000);
		const text = paneText(paneId);
		const dialog = text.includes(TRUST_DIALOG);
		console.log(`the pane holds the trust dialog: ${dialog}`);
		console.log(`the pane text: ${text.slice(-1500)}`);

		const hashAfter = hashOfFile(userSettingsFile());
		const workspacesAfter = userTrustedWorkspaces();
		console.log(`the hash of the file of the user before: ${hashBefore}`);
		console.log(`the hash of the file of the user after:  ${hashAfter}`);
		console.log(`the trusted workspaces of the user before: ${JSON.stringify(workspacesBefore)}`);
		console.log(`the trusted workspaces of the user after:  ${JSON.stringify(workspacesAfter)}`);

		const unchanged = hashBefore === hashAfter;
		const sameList = JSON.stringify(workspacesBefore) === JSON.stringify(workspacesAfter);
		console.log(`the file of the user stayed the same: ${unchanged}`);
		console.log(`the trust store of the user stayed the same: ${sameList}`);
		return dialog || !unchanged || !sameList ? 1 : 0;
	} finally {
		if (paneId) closePane(paneId);
		rmSync(parent, { recursive: true, force: true, maxRetries: 10, retryDelay: 250 });
	}
}

process.exit(await main());

/**
 * The document check of this repository.
 *
 * The command runs the checker of the ste100 skill on every document that an
 * agent reads. The skill is the only checker of this repository. The command
 * gives the score of every document and fails below the minimum score.
 */

import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { REPORTING_CONTRACT } from "../extensions/lib/bootstrap-prompt.ts";
import { loadConfig } from "../extensions/lib/config.ts";
import { type RunFn, run } from "../extensions/lib/process.ts";

/** The score a document must reach. */
export const REQUIRED_SCORE = 80;

/** The documents the agents read. Their score must reach the limit. */
export const CHECKED_DOCUMENTS = [
	"AGENTS.md",
	"GLOSSARY.md",
	"README.md",
	"docs/backends.md",
	"docs/channel-and-facts.md",
	"docs/concurrency.md",
	"docs/configuration.md",
	"docs/development.md",
	"docs/handoff.md",
	"docs/lifecycle.md",
	"docs/repository-layout.md",
	"docs/successor-rules.md",
	"docs/usage.md",
	"skills/wezterm-omp-pane-ops/SKILL.md",
	"skills/wezterm-omp-pane-ops/task-template.md",
	"skills/worker-eval/SKILL.md",
	"docs/adr/0001-transcript-is-the-result-source.md",
	"docs/adr/0002-never-delete-a-workers-work.md",
	"docs/adr/0003-extension-and-script-not-a-fork.md",
	"docs/adr/0004-deliver-with-send-user-message.md",
	"docs/adr/0005-use-the-host-managed-timers.md",
	"docs/adr/0006-stopped-means-confirmed.md",
	"docs/adr/0007-limits-and-usage-enforced-in-code.md",
	"docs/adr/0008-scripts-live-outside-the-omp-tool-directories.md",
	"docs/adr/0009-recoverable-omp-supervision.md",
	"docs/adr/0010-native-backend-workers.md",
	"docs/adr/0011-the-ste100-skill-is-the-only-checker.md",
	"docs/adr/0012-codex-backend-workers.md",
	"docs/adr/0013-a-worker-that-loses-its-pane-delivers-its-result.md",
	"docs/adr/0014-a-subagent-does-not-take-the-authority-of-the-main-session.md",
	"docs/adr/0015-spawn-thinking-level.md",
	"docs/adr/0016-wake-the-main-session-for-an-event.md",
	"docs/adr/0017-expire-the-stale-events-of-a-run-that-ended.md",
	"docs/adr/0018-spawn-presets-from-the-configuration-file.md",
	"docs/adr/0019-a-closing-session-releases-its-running-tasks.md",
	"docs/adr/0020-the-codex-approval-policy-is-a-setting.md",
	"docs/adr/0023-a-claude-worker-keeps-its-report-while-its-task-is-released.md",
	"docs/adr/0022-a-session-switch-releases-the-tasks-of-the-old-session.md",
	"docs/adr/0024-the-main-session-and-a-worker-exchange-notes-on-a-channel.md",
	"docs/adr/0025-herdr-replaces-wezterm-as-the-pane-runtime.md",
	"docs/adr/0026-the-codex-backend-is-removed.md",
	"docs/adr/0027-two-pane-runtimes.md",
	"docs/adr/0028-the-extension-reminds-a-worker-that-ends-a-cycle-without-a-report.md",
	"docs/adr/0029-the-transcript-settles-a-background-job.md",
	"docs/adr/0030-a-launch-proves-that-the-worker-took-its-task.md",
	"docs/adr/0031-prune-removes-the-work-that-is-already-merged.md",
	"docs/adr/0032-a-rate-limit-of-a-claude-worker-raises-an-event.md",
	"docs/adr/0033-a-claude-worker-starts-bare-and-takes-its-task-by-prompt.md",
	"docs/adr/0034-a-vacant-task-is-claimed-on-demand.md",
	"docs/adr/0035-the-spawn-asks-omp-for-the-advisor.md",
	"docs/adr/0036-the-removal-of-a-worktree-waits-for-its-empty-directory.md",
	"docs/adr/0037-the-main-session-promotes-facts-and-the-spawn-injects-them.md",
	"docs/adr/0038-the-antigravity-backend.md",
	"docs/adr/0039-the-extension-trusts-the-folder-it-creates-for-an-agy-worker.md",
	"docs/adr/0040-a-launch-waits-for-a-program-that-accepts-an-instruction.md",
	"docs/adr/0041-the-orchestrator-answers-the-permission-box-of-an-agy-worker.md",
	"docs/adr/0042-cancel-a-run-without-a-runtime-with-owner-attestation.md",
	"docs/adr/0043-superseded-orphan-foreground-row-does-not-block-agy-completion.md",
	"docs/adr/0044-a-session-writes-only-a-run-that-it-changed.md",
	"docs/adr/0045-the-prune-finds-the-default-branch-of-a-repository-that-has-no-origin-head.md",
	"docs/adr/0046-the-cleanup-removes-the-transcript-only-when-no-worktree-remains.md",
	"docs/adr/0047-an-agy-worker-can-bypass-permissions.md",
	"docs/adr/0048-the-parameter-askbeforecommands-gives-an-agy-worker-the-permission-box.md",
	"docs/adr/0049-stall-rules-live-in-the-monitor.md",
	"docs/adr/0050-lost-wakes-leave-a-mark.md",
	"docs/adr/0051-a-session-switch-recovers-the-results-it-owns.md",
	"docs/adr/0052-herdr-blocked-state-signals-a-dialog.md",
	"docs/adr/0053-a-handoff-note-is-generated-from-the-database-without-a-model.md",
	"docs/adr/0054-the-active-worker-count-reads-the-database-and-the-pane-list.md",
	"docs/adr/0055-the-worker-no-longer-proposes-facts.md",
	"docs/adr/0056-a-launch-retries-a-start-that-a-busy-pane-refuses.md",
	"docs/adr/0057-block-git-reset-hard-in-an-omp-worker.md",
	"docs/adr/0058-the-extension-answers-the-startup-dialogs-of-a-native-worker.md",
	"docs/adr/0059-a-locked-database-delays-the-end-of-a-run.md",
	"docs/adr/0060-the-recovery-of-a-session-survives-a-locked-database.md",
	"docs/adr/0061-a-blocked-completion-wakes-the-owner.md",
	"docs/adr/0062-a-known-outcome-gives-no-second-message.md",
	"docs/adr/0063-a-wezterm-pane-belongs-to-its-instance.md",
	"docs/adr/0064-a-launch-reserves-its-slot-in-the-database.md",
	"docs/adr/0065-old-session-directories-go-by-hand.md",
	"docs/adr/0066-a-declined-call-of-a-claude-worker-settles.md",
	"docs/adr/0067-an-open-permission-request-wakes-the-owner-after-a-delay.md",
	"docs/adr/0068-the-orchestrator-answers-the-bash-box-of-a-claude-worker.md",
	"docs/plans/recoverable-omp-supervision.md",
	"docs/plans/worker-eval-v0.1.md",
	"docs/evidence/agy-main-feasibility.md",
	"docs/evidence/agy-mcp-process.md",
	"docs/evidence/agy-report-tool.md",
	"docs/evidence/claude-bash-permission-box.md",
	"docs/evidence/claude-declined-call.md",
	"docs/evidence/claude-permission-box.md",
	"docs/evidence/dialog-capture.md",
	"docs/evidence/omp-delivery-signal.md",
	"docs/evidence/watcher-backtest.md",
	"docs/evidence/watcher-gaps.md",
	"docs/evidence/watcher-research.md",
];

/** The steps that install the skill on a machine that does not hold it. */
const INSTALL_STEPS = [
	"The ste100 skill is not built on this machine.",
	"Install it and build it:",
	"  git clone <the ste100 skill> ~/.claude/skills/ste100",
	"  cd ~/.claude/skills/ste100 && npm install && npm run build",
	"Then run the command again.",
];

/**
 * The command that scores every document.
 *
 * The command starts the checker of the skill with node. It gives the skill
 * every document and the reporting contract. The exit code of the checker is
 * the exit code of the command.
 */
export async function main(exec: RunFn, skill: string, root: string): Promise<number> {
	const cli = join(skill, "dist", "cli.js");
	if (!existsSync(cli)) {
		for (const line of INSTALL_STEPS) console.log(line);
		return 2;
	}
	const contract = join(tmpdir(), `wt-ste100-contract-${process.pid}.md`);
	try {
		writeFileSync(contract, REPORTING_CONTRACT, "utf8");
		const args = [cli, ...CHECKED_DOCUMENTS, contract];
		const result = await exec("node", args, root);
		if (result.stdout) console.log(result.stdout.trimEnd());
		if (result.stderr) console.log(result.stderr.trimEnd());
		return result.code;
	} finally {
		rmSync(contract, { force: true });
	}
}

// Run only when this file is the entry point. A test imports the command.
if (process.argv[1] && import.meta.filename === process.argv[1]) {
	const config = loadConfig();
	process.exit(await main(run, config.ste100Skill, process.cwd()));
}

# A launch waits for a program that accepts an instruction

Status: accepted. The owner chose this design on 2026-12-01.

## Context

Issue 270 reported a spawn of a Claude Code worker that failed with the
message `The task was not delivered to the worker in pane w1:pC`.

The message came from the launch. The launch sends the task with
`herdr agent prompt` right after `herdr agent start` returns. It then waits
for the submit that the mod of Claude Code reports to the bridge. The wait
ends without that submit, so the launch fails.

One run in 25 of `tests/native-worktree.integration.test.ts` failed on master.
Two runs of `tests/mixed-backends.integration.test.ts` failed on a branch.

The evidence of the failed runs shows the cause. Every failed run left a
Claude Code session transcript without a user row. A passing run left the
user row that holds the prompt. The prompt never reached the session.

A Claude Code session in a new folder shows its trust dialog. The
dialog holds no composer. Herdr refuses a prompt in that state with
`agent_blocked`. The measurements of 2026-12-01 show the same.

- a send while the dialog is up gives `agent_blocked`, and the session
  transcript holds no user row.
- a send after the composer appears gives no refusal, and the session
  transcript holds the user row.

The pane of the composer appears about 3 seconds after the dialog is gone.
Herdr reports the agent as ready before that time.

## The decision

A launch waits for the program before it sends the task.

The wait ends when the program accepts an instruction. The proof of that
state is a function of the pane. The Claude Code launch passes the proof of
the composer of `claude-session.ts`. A program with no startup question
shows its composer at once, so the wait ends at once.

The wait sends no text. The launch sends the task text once only, so
ADR 0030 holds.

A launch that gives up on the program closes the pane that it opened and
reports the reason. It never reports a running worker that took no task.

The wait uses the bound of the delivery. The bound is a parameter of the
runtime, so a test needs no long wait.

## Consequences

A spawn of a Claude Code worker in a new folder waits for the trust dialog
of the person. The task reaches the session, and the launch reports the
worker as running.

The proof of the composer is a pane read. The pane text stays a diagnostic
view. It never proves that the worker took the task. The submit of the mod
proves that.

The OMP launch waits for no program. Its program has no startup question,
and its task is a pasted block that needs one Enter. The wait of the OMP
launch stays the one of ADR 0030.

## Consequences for the tests

The fake of the Herdr CLI shows a startup question for a while. The pane
read of that fake returns the question instead of the composer row, and the
agent prompt of that fake refuses the prompt with `agent_blocked`. The test
of the readiness of a launch uses that fake.

The test fails on master and passes on the branch.

## Amendment: a blocked Claude start keeps its pane

Status: accepted on 2026-12-08.

A Claude worker starts with `--add-dir <session directory>`.
Claude Code can show a trust question that blocks the composer.
The launch keeps the pane open when `awaitReady` stops on that question.
The launch also keeps the pane open when `herdr agent start` returns `agent_not_ready`.

The job stays `running` so the monitor can record `startup_blocked`.
The extension never answers the question.
The person answers the question in the pane.
After the composer becomes ready, the monitor sends the task prompt once.
The monitor checks the delivery with `promptSubmitted` on the bridge.
A start that fails for another reason still closes the pane and fails.

ADR 0058 replaces the rule that the extension never answers startup trust or
add-directory dialogs. The extension now answers allowed startup dialogs
automatically and keeps this fallback when it cannot answer.

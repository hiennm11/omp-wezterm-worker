# The Bash permission box of a Claude Code worker

This document records the pane text and tool replies of a real Claude Code
worker on Herdr. The runs belong to issue 361.

## Environment

- Claude Code: `2.1.358`
- Herdr: `0.9.5`
- Model: `haiku`
- Server: throwaway `herdr server` with isolated `APPDATA`, `LOCALAPPDATA`,
  `XDG_STATE_HOME` and `HERDR_SOCKET_PATH` under `scratch/`.
- Verification: `herdr pane list` returned 0 panes before workspace creation.

## Fixture hook

The fixture repository held a project `PreToolUse` hook for `Bash` in
`.claude/settings.json`. The hook returned `permissionDecision: "ask"` for
every shell command.

## Captured boxes

Each run spawned a worker with `backend: "claude"` and `model: "haiku"`. The
probe read each pane with
`herdr pane read <pane> --source recent-unwrapped --lines 200`.

| Case | Fixture file | Layout details |
|---|---|---|
| Short command | `tests/fixtures/claude/bash-permission-short.txt` | Header `Bash command`, dashed dividers `╌`, command `echo probe` without `│` prefix, rows `1. Yes` and `2. No`. |
| Long wrapped command | `tests/fixtures/claude/bash-permission-long-wrapped.txt` | Header `Bash command`, wrapped inside the word `upsilon`, each command row prefixed with ` │ `. |
| Multi-line command | `tests/fixtures/claude/bash-permission-multiline.txt` | Header `Bash command`, three lines, each command row prefixed with ` │ `. |

All three boxes ended with the question `Do you want to proceed?`, the
numbered rows `1. Yes` and `2. No`, and the footer
`tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`.

## Real tool runs

Two fresh workers ran on the same throwaway Herdr server and answered their
open boxes with `wezterm_worker_answer_permission`.

### Run 1: allow_once

- Worker: `wz-my9mxbh6-1`, pane `w1:p2`
- Command: `echo probe-allowed > allowed.txt`
- Tool reply: `Sent 1 to worker wz-my9mxbh6-1 in pane w1:p2. The permission box closed.`
- Result: the file `allowed.txt` appeared with the text `probe-allowed`.

### Run 2: deny

- Worker: `wz-my9mxwhr-2`, pane `w1:p3`
- Command: `echo probe-denied > denied.txt`
- Tool reply: `Sent 2 to worker wz-my9mxwhr-2 in pane w1:p3. The permission box closed.`
- Result: the file `denied.txt` did not appear on disk.

## Limits of the probe

- The probe ran on Claude Code `2.1.358` and Herdr `0.9.5`. Another build can
  change the text or layout of the box.
- The probe did not test WezTerm.
- The probe did not trigger a box with a third permanent-allow row; unit tests
  cover that layout.

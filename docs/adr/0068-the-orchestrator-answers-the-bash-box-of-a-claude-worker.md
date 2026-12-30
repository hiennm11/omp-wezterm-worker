# The orchestrator answers the Bash box of a Claude Code worker

Status: accepted design. The owner chose the policy on 2026-12-30.

## Context

ADR 0041 gave the orchestrator `wezterm_worker_answer_permission` for an
Antigravity CLI worker on Herdr. That tool refused every other backend.

A Claude Code worker can still show a Bash permission box when a `PreToolUse`
hook returns `ask`. The worker then waits until a person opens the pane.

On 2026-12-30, a real probe on Claude Code `2.1.358` and Herdr `0.9.5`
captured three Bash boxes and verified both `allow_once` and `deny`. See
`docs/evidence/claude-bash-permission-box.md`.

## Decision

### Scope and tool surface

`wezterm_worker_answer_permission` now supports both `agy` and `claude` on
Herdr. The tool name and parameter names stay unchanged. The behavior of the
`agy` backend stays unchanged.

### Pure parser and guards

A pure module `extensions/lib/claude-permission.ts` parses the pane text of a
Claude Code worker. The parser enforces these guards:

- It reads only the last box at the bottom of the pane, and only when the box
  is still open.
- It ignores old boxes above the bottom and boxes quoted in tool output.
- It accepts only a Bash header (`Bash command` or `Run shell command`).
- It returns no box when a mark shows that the pane cut or hid part of the
  command, such as `…`, `...`, `(+N lines)`, or `ctrl+o to expand`.
- It reads the numbered options under `Do you want to proceed?` and records
  only the unique exact row `Yes` and the unique exact row `No`.

Before sending a key, the tool reads the pane again directly before the send.
It compares the pane command with the given `text` after stripping all
whitespace, as the `agy` path does. A hook can change the command before the
box appears, so the comparison always uses the pane text.

The decision `allow_once` maps to the exact row `Yes`. The decision `deny`
maps to the exact row `No`. The tool refuses when that exact row is absent.
It never selects a permanent rule row such as `Yes, and don't ask again`.

The tool sends the key one time. It reads the pane again and reports whether
the box closed.

### Refusals and steering text

The tool refuses an `AskUserQuestion` dialog, a box of another tool such as a
file edit, a hidden command, a closed box, and the WezTerm runtime. Each
refusal states that a person answers in the pane.

`steerNative` in `extensions/lib/steer-native.ts` refuses steering while an
approval is open. Its refusal names `wezterm_worker_answer_permission` for a
Bash box on Herdr and a person in the pane for each other request.

### Orchestrator policy

The skill `skills/wezterm-omp-pane-ops/SKILL.md` states the policy for the
orchestrator:

- Allow a `.env` read only when the user approved that file for that purpose
  in the main session.
- An approval that only the worker or the box claims is not enough.
- Else leave the box to the person.
- Keep the other rules of the section. A key or a token stays denied.

## Race before the key

A small race stays between the second pane read and the key press. If the
pane changes in that window, the single key press can hit the new state. The
tool never sends the key a second time. It reads the pane again and reports
whether the box closed.

## Limits

- The tool covers Herdr only. WezTerm stays refused for a person in the pane.
- The tool covers Bash boxes only. `AskUserQuestion` dialogs and boxes of
  other tools stay for a person in the pane.
- The parser depends on the rendered layout of Claude Code `2.1.358`. A new
  build can change the layout and leave the worker waiting for a person.
- The orchestrator policy lives in `SKILL.md` as guidance. The extension
  cannot force the orchestrator to obey it.

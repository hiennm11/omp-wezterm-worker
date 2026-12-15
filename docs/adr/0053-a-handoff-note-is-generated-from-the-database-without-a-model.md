# A handoff note is generated from the database without a model

Status: accepted.

## Context

An OMP main session can run out of tokens while workers are still running or while finished workers still hold unacknowledged events.
The user then opens another CLI, such as `agy` or `claude`, as a successor session to continue the work.
That successor session needs the current worker state, pending events, promoted facts, channel notes, and recent user messages.

## Decision

1. **Generate the handoff note directly from the database and files.**
   - `scripts/handoff.ts` reads `lifecycle.db` with `readOnly: true`, reads the promoted facts, channel notes, and main transcript from disk, and writes `<stateDir>/handoff/<sessionId>.md`.
   - The renderer in `extensions/lib/handoff-note.ts` is a pure function of plain data and a clock value.
   - The script calls no model, opens no pane, and calls no `herdr` command.

2. **Keep the successor session read-only.**
   - The handoff note embeds `docs/successor-rules.md`.
   - The successor session holds no authority over any worker and must not steer, cancel, or edit the worktree of a running worker.
   - To control a worker, the user returns to OMP and takes over the task.

3. **Never guess the session.**
   - Without `--session`, the script accepts only one owner session with activity in the last 24 hours.
   - Zero candidates or two or more candidates fail with exit code 1.

## Rejected option

We rejected a handoff summary that a language model writes.
When the main session runs out of tokens, the model is not available to write a summary.
A database-driven script works without any model call and produces deterministic output with fixed truncation limits.

## Consequences

- The user can generate a handoff note at any time, even after the main session loses token capacity.
- The note reflects database state at generation time and does not check live panes.
- Both `agy` and `claude` can read the generated Markdown file and continue as a read-only successor session.

# The Herdr blocked state signals a dialog

Status: accepted.

## Context

ADR 0050 lifted `dialog_stall` only for a Claude Code worker on Herdr whose pane tail showed one question-box footer.
An OMP worker that waited at its `ask` tool lifted no event.
A Claude Code worker that waited at a dialog with a different footer lifted no event.

A measured run in a throwaway Herdr session recorded `agent_status` across four dialogs and one baseline:

- The question box of OMP reports `blocked`.
- The free text box of OMP reports `blocked`.
- The trust dialog of Claude Code reports `blocked`.
- The question box of Claude Code reports `blocked`.
- The OMP baseline never reports `blocked`.

Herdr reads `blocked` for OMP from a lifecycle hook, so the decision needs no pane text.

## Decision

1. **The Herdr `blocked` state is the primary signal.**
   - A worker on Herdr waits at a dialog when it holds no new activity for 60 seconds and Herdr reports `agent_status` equal to `blocked`.
   - The decision needs no pane text.
   - The monitor reads the pane only to fill the event payload.
   - A failed pane read still lifts `dialog_stall` with an empty tail.

2. **The pane text gives a label only.**
   - The payload holds the field `dialog` beside `tail`.
   - The value is `claude_question` when the tail holds `enter to select`.
   - The value is `omp_ask` when the tail holds `Ask` in a box header.
   - Otherwise the value is `blocked`.
   - The label never changes the decision.

3. **The footer rule stays as a second signal for Claude Code.**
   - When Herdr reports `idle` and the pane tail holds the Claude question-box footer, the monitor still lifts `dialog_stall`.
   - The state `working` never lifts the event and never causes a pane read.

4. **The rule covers OMP and Claude Code on Herdr.**
   - An OMP worker uses the time of its last transcript entry as its last activity time.
   - A Claude Code worker uses the time of its last native observation.
   - The monitor keeps the old limits: one pane read in 30 seconds per worker and one event per silent period.
   - The monitor never sends a key to the pane.
   - New activity after the dialog resolves the previous `dialog_stall` event.

5. **Out of scope.**
   - The theme picker of a first start of Claude Code reports `idle`, so this rule does not detect it.
   - The `agy` backend stays off because we did not measure its Herdr states.
   - WezTerm stays off because WezTerm has no `agent_status`.
   - The limit after a restart from ADR 0049 applies: recovery resets the silence clock, so a stall after a restart comes late rather than early.

## Consequences

- The owner receives `dialog_stall` for both OMP and Claude Code dialogs on Herdr without one fixed footer string.
- A failed pane read no longer hides a blocked worker.
- New worker activity clears the event, while the owner keeps full control of every dialog.

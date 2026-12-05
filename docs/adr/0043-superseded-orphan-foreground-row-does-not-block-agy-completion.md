# A superseded orphan foreground row does not block Antigravity CLI completion

Status: accepted. The owner approved this design on 2026-12-06.

## Context

A worker of the Antigravity CLI reports `completed`, but the run ends as
`failed` with an empty result. The error says that the pane closed before the
session re-attached and that one or more executions have no settlement
evidence.

Measured on 2026-12-06 in `lifecycle.db`:

- Four runs hit this failure (`wz-mx8dax5r-7`, `wz-mx8hsn9n-b`, `wz-mx8zicta-i`
  and `wz-mx95ou2v-j`). Each report file held a `completed` report with a
  commit hash and a result.
- Each run held 1 to 3 executions with `start_evidence = agy.pretooluse`,
  `state = unknown` and no settlement evidence. The tool was `run_command`.
- The worker kept working after each such call. Between 11 and 163 later calls
  of the same run settled.
- The run stayed `running` for hours after the report because the live monitor
  also refused completion on the same open row.
- Two of the three unknown rows of `wz-mx8zicta-i` occurred 13 to 20 seconds
  before a `permission_box` event. The orchestrator refused the command
  (ADR 0041), and a refused command can miss its `PostToolUse` hook.
- Six of 1492 foreground Antigravity CLI rows were unknown. The other 1486
  settled.

ADR 0006 requires confirmed stop evidence before a worker ends. ADR 0013
delivers the result of a worker whose pane closed only when the ledger holds no
blocking row. Together, these rules leave a completed Antigravity CLI run stuck
or failed whenever one refused foreground call leaves an orphan row.

## The decision

This ADR adds a narrow exception to ADR 0006 and ADR 0013 for an orphan
foreground row of an Antigravity CLI run.

### Superseded orphan foreground rows

An Antigravity CLI foreground row (`kind = tool` and
`start_evidence = agy.pretooluse`) can stay `open` or `unknown`. It does not
block a `completed` report of the current cycle when a later settled foreground
call of the same run supersedes it.

This rule applies in the live monitor, in `settleDetachedAgyJob`, in the
in-memory run state (`agyRunBlocker`) and in the status blocker line. The
database keeps the original row untouched as evidence.

### Rows that still block completion

A background row (`kind = background` and `start_evidence = agy.stop`) that is
not settled still blocks completion, even when later foreground calls settle.

A foreground row that is the last row of the run, with no later settled
foreground call, still blocks completion.

Rows of other backends (OMP and Claude Code) do not use `agy.pretooluse` and
keep the existing rule unchanged.

### Permission box

A `permission_box` event for a shell command explains why an orphan foreground
row exists. The extension never answers the permission box on its own
(ADR 0041).

## Consequences

A completed Antigravity CLI worker finishes with its reported result when the
only unsettled rows are foreground rows that later settled calls superseded.
The run no longer stays active for hours or fails when its pane closes.

Background tasks (`agy.stop`) and trailing foreground calls keep the strict
blocker rules of ADR 0006 and ADR 0013.

Risk: a command that opened an orphan foreground row without a `PostToolUse`
hook can still run after the pane closed. The ledger holds no settlement
evidence for that command. The owner accepts this risk only when a later
settled foreground call of the same run supersedes that foreground row.

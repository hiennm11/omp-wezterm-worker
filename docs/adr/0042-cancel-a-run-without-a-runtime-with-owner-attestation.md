# Cancel a run without a runtime with an owner attestation

Status: accepted. The owner chose this design on 2026-12-05.

## Context

A run from a version before ADR 0027 has no `runtime` field. The tool
`wezterm_worker_cancel` refuses such a run because its pane runtime is unknown.
The extension cannot read or close the pane of that run.

Measured on 2026-12-05: three runs (`wz-mvxztvr0-4`, `wz-mvxztvqb-3` and
`wz-mvxnebog-2`) stayed `running` for more than 33 days. No process held their
session directory. `wezterm_worker_takeover` worked for them, and only
`wezterm_worker_cancel` failed. The monitor then retried the stop on every poll.

ADR 0006 says that a worker ends only after the pane list shows that its pane
is gone. ADR 0027 says that the extension never guesses Herdr for a run without
a runtime. Together, those two rules leave a run without a runtime stuck in
`running` forever.

## The decision

This ADR adds a narrow exception to ADR 0006 for a run that has no `runtime`
field. ADR 0063 extends the same owner attestation to a WezTerm run that has no
recorded instance.

### The parameter

`wezterm_worker_cancel` takes an optional string parameter `evidenceNote`. The
note holds the owner attestation that the worker stopped.

### A run with a known runtime

A run with a known pane runtime keeps the rule of ADR 0006. The tool ignores
`evidenceNote` for that run. It calls the runtime of the run and makes sure
that the pane is gone before the run ends.

### A run without a runtime

A run without a runtime and without a non-empty `evidenceNote` gets a refusal.
The refusal names `evidenceNote`. The run stays `running`, and the extension
calls no pane runtime.

A run without a runtime and with a non-empty `evidenceNote` ends as `cancelled`.
The error reason says that the stop is unconfirmed and that the owner attested
it. The reason also keeps the text of `evidenceNote`.

The extension calls no pane runtime for this run and never guesses Herdr
(ADR 0027). The extension clears any pending stop and stops the monitor for
this run, so the monitor stops retrying it. The extension closes no pane, keeps
`paneClosed` as `false`, and never removes the worktree or the branch
(ADR 0002).

## Consequences

ADR 0006 stays true for every run that has a pane runtime. No run with a known
runtime can bypass pane confirmation with `evidenceNote`.

A pre-ADR-0027 run no longer stays stuck in `running` forever. The owner checks
that no process holds the run and records that evidence in `evidenceNote`.

The database keeps the unconfirmed stop reason and the owner attestation in the
run row. The worktree and the branch stay on disk until the owner cleans them
up.

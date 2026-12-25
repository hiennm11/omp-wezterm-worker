# A WezTerm pane belongs to its instance

Status: accepted.

## Context

Each WezTerm GUI process starts its pane, tab, and window numbers again from 0.
It sets `WEZTERM_UNIX_SOCKET` in every pane that it opens. The socket path ends
with `gui-sock-<process id>`.

When a WezTerm GUI process exits and a new GUI process starts, the new process
assigns low pane numbers again. A saved worker run from the old GUI process
still holds its old numeric pane id. Without an instance check, a cancel, a
deadline, or a normal end can close a pane of the user. A steer or a peek can
also reach that pane.

## Evidence

- In the lifecycle database, 6 pane ids of old WezTerm runs occur more than one
  time across runs.
- In the same database, no Herdr pane id of 241 runs occurs more than one time.
- A `wezterm cli` command to the socket of a dead process ends with exit code 1
  and the text `failed to connect to Socket`.

## Decision

1. **Record the WezTerm instance at launch.** At every WezTerm launch, record
   `weztermInstance` on the job with three fields: `socket`, `processId`, and
   `processStartedAt`. Parse `processId` from `gui-sock-<process id>`. Read
   `processStartedAt` with `readProcessStart`. Store the record in the `payload`
   column of the run. Do not change the database schema.
2. **Reset on resume.** A resume opens a new pane, so `freshRunState` resets
   `weztermInstance` to `null`. The new launch records the new instance.
3. **Scope every CLI command.** Send every `wezterm cli` command for a run with
   `WEZTERM_UNIX_SOCKET` set to the recorded socket.
4. **Verify the process before a command.** Before any command, check that the
   recorded process still lives. A dead process makes the pane `gone`. A live
   process with a different start time is a different program, so the pane is
   also `gone`.
5. **Cache the start time check.** Read the start time at most one time for
   each run in one OMP process, because that read is slow. Use
   `process.kill(pid, 0)` on the other calls.
6. **Keep unreadable and missing records safe.** When the probe fails to read
   the start time, return `unknown`, never `gone`. A run without a recorded
   instance also gives `unknown`, and its message says that the instance is
   unknown.
7. **Block commands and confirm dead closes.** A `gone` or `unknown` instance
   sends no `kill-pane`, no `send-text`, and no `get-text`. A dead instance
   confirms a pane close, because the pane does not exist.
8. **Handle sockets without a process id and unscoped launches.** A socket name
   without a process id records the socket only. That run uses its socket and
   skips the process check. A launch without `WEZTERM_UNIX_SOCKET` records
   `socket: null` so it differs from an old run and keeps the present behavior.
9. **Keep the decision pure.** Put the decision in a pure function
   (`decideWeztermInstance`) of the record and the probe result in
   `extensions/lib/wezterm-instance.ts`.
10. **Key pane state maps by job id.** `paneStatesOf` and `weztermPaneStatesOf`
    key their map by job id, not pane id. Two WezTerm instances can hold the
    same pane number, so keying by job id stops one run from overwriting the
    state of another run.
11. **Cancel unrecorded runs with owner attestation.** When a WezTerm run has
    no instance record, `wezterm_worker_cancel` accepts `evidenceNote`, follows
    the path of ADR 0042, and sends no pane command. Without `evidenceNote`,
    the refusal names `evidenceNote`. A run with a live or gone instance
    ignores `evidenceNote`.

## Consequences

- A pane number in a new WezTerm GUI process never receives `kill-pane`,
  `send-text`, or `get-text` from an old worker run.
- A cancel, a deadline, or a normal end for a dead WezTerm instance ends as
  confirmed without touching any live pane.
- A live run sends every command to its own WezTerm instance even when the
  session uses a different socket.
- **Cost:** Old WezTerm runs stored before this change report an unknown
  instance until the owner cancels them with `evidenceNote` or resolves them.

## Rejected options

- **Tab and window ids.** Rejected because a new WezTerm GUI process restarts
  tab and window numbers from 0 too, so they collide at the same time as the
  pane id.
- **Pane or tab title.** Rejected because a split pane shares the user's tab
  and a shell or program can change the title at any time.
- **Working directory.** Rejected because the user can open a pane in the same
  working directory or a worker can change directory while it runs.

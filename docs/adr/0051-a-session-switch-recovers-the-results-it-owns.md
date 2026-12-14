# A session switch recovers the results it owns

Status: accepted design. The runtime follows this contract.

## The problem

A finished worker can have no sent delivery row in the database. The startup
handler calls `recoverTask` once at `session_start`. If the process starts in
another session, `recoverTask` skips the finished runs that the other session
does not own.

When the user then switches to the owning session through `session_switch` or
`session_branch`, `switchSession` only checks running jobs. It never calls
`recoverTask`. So the owning session never receives the undelivered result of
its finished worker.

## The decision

`switchSession` calls `recoverTask` after it attaches the running tasks of the
new session.

The recovery sends every undelivered result of a finished run that the newly
bound session owns and that ended at or after `delivery_replay_since`. It also
expires stale events of ended runs.

## Which session collects which result

- The owning session collects the results of its own finished runs at
  `session_start`, at `session_switch`, and at `session_branch`.
- Another session does not collect a released running task or a finished run
  that it does not own. That preserves ADR 0022 and prevents a second session
  from stealing tasks or receiving results that belong to another session.
- Another session can still read a finished result with `wezterm_worker_result`
  and `wezterm_worker_status`.

## Why

The ownership rule keeps each result with the session that started the task.
Calling `recoverTask` during a session switch keeps that boundary intact while
ensuring that returning to the owning session delivers any result that was not
sent before.

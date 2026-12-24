# The recovery of a session survives a locked database

Status: accepted. The owner approved this design on 2026-12-24.

## Context

Two or more OMP sessions share one SQLite file (`lifecycle.db`).
ADR 0059 made the monitors and the end of a run safe against lock errors.
The extension still failed at load, at session start, at session switch, and at shutdown when another process held the write lock.

Measured evidence from issue #329 on `master`:

- A load while the lock stayed failed, and no tool existed.
- A session start while the lock stayed failed after 2 seconds, and the later steps did not run.
- One recovery step that failed stopped every later step.
- A shutdown while the lock stayed took 2.6 seconds, and the ownership row stayed `active`.
- A lock between `beginRelease` and `commitRelease` left the row at `releasing`, and a second release skipped it.

## Decision

1. **Read-only schema check at open.** `openDatabase` reads `sqlite_master` first and checks every table and index name from `SCHEMA`. It runs `BEGIN IMMEDIATE` only when a table or an index is missing. Each failure closes the SQLite handle. Each lock error in the open or in `db.write` names the database file, keeps `database is locked` in the message, and keeps the original error as `cause`.
2. **Safe extension load.** The factory catches each error of the registry read, writes it to the log, and loads all tools and handlers. `findJob`, `wezterm_worker_status`, and `/wezterm-workers` try the read again while the registry is missing. They return an error that names the database file when the read fails. A late registry read never replaces a job that is already in `rt.jobs`.
3. **Separate recovery steps with retry.** `session_start`, `session_switch`, and `session_branch` share `extensions/lib/session-recovery.ts`. The identity of the session binds before the first step. Each step and each worker runs on its own. A non-lock error goes to `rt.errors` and does not stop later steps. A lock error stops the current pass after one lock wait. A managed timer tries the remaining steps again every 5000 ms without a limit.
4. **Late pass guards.** The retry ignores the poll pause and stops on completion, on switch, or on shutdown. Late passes skip launch attempts, stop intents, and finished runs that started after recovery began. Each worker step reads the live worker state again before it attaches a monitor. `wakeEvent` queues `markSent` through `runWriteStep`, and `replayEvents` skips events with a waiting step.
5. **Safe native re-attach.** `attachWorker` never stops a worker on a lock error. It throws the lock error to the recovery so the step runs again. During observation replay in `restoreRunState` and `restoreAgyRunState`, the first lock error ends the step and leaves no bridge and no run state. Observations that arrive later through the bridge keep catching errors.
6. **Single-transaction release and switch.** `releaseOwnership` moves a row from `active` to `released` in one transaction after external actions settle. One worker failure does not stop the next worker. After the first lock error, no more database writes run, while every worker still closes its bridge and clears its handover. At a switch, locked releases queue in `write-retry.ts` with the old session id and generation. Old monitors always stop, and the new session binds and starts its recovery.
7. **Bounded shutdown.** `extensions/lib/session-end.ts` runs persist, release, and shutdown write flush in order. After the first lock error, later database writes do not run, and the log names the skipped steps. Shutdown ignores the poll pause, stops every monitor and timer, and always closes the database handle. A row that stays `active` is acceptable because a new process adopts the worker once the old process exits.

## Consequences

- The extension loads all tools even while another process locks a new database file.
- A session start, switch, or branch survives a locked database and finishes recovery once the lock clears.
- A release never leaves an ownership row at `releasing`.
- A shutdown blocks for at most one lock wait (about 1 second) and always closes its handles and timers.
- **Cost:** A worker has no monitor until the retry succeeds.
- **Cost:** A start can block for about 1 second when a recovery step meets a write lock.

## Rejected options

- **Failing the load when the database is locked.** Rejected because the user loses all worker tools for the whole session.
- **Running more recovery steps after a lock error in the same pass.** Rejected because each step could block the event loop for another second.
- **Skipping shutdown release during an active poll pause.** Rejected because an old pause would skip a release even after the lock cleared.
- **Keeping `beginRelease` and `commitRelease` as two transactions during session release.** Rejected because a lock between them left rows at `releasing`.

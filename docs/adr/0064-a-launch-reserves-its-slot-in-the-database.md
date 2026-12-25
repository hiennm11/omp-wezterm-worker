# A launch reserves its slot in the database

Two tabs or two parallel tool calls can start workers at the same time.
Before this change, `admitLaunch` checked the database and the pane list, then
returned a worker id without a durable record. Both launches saw the same free
slot and both passed `maxActiveWorkers`.

The extension now records each active launch in the `launch_reservations` table
of `lifecycle.db`:

- The table holds `job_id` as the primary key, `process_id`,
  `process_started_at`, and `created_at`.
- Opening the database creates the table automatically when it is missing.
  `SCHEMA_VERSION` stays unchanged.
- When `maxActiveWorkers` is positive, `admitLaunch` reads the active runs,
  the pane states, and the reservations first. It calls `ensureOwnProcessStart`
  before it checks each foreign process.
- For each reservation of another process, `admitLaunch` calls
  `readProcessStart`. A process that does not exist, or that has a different
  start time, is gone. Its reservation does not count, and the launch removes
  that row. When the probe fails, the state of the process is unknown, so its
  reservation still counts.
- `admitLaunch` then runs one synchronous write transaction with no `await`.
  Inside the transaction, it reads the active runs and the reservations again
  and removes stale rows. It counts each worker id one time, checks the limit,
  and inserts the new reservation row.
- When `maxActiveWorkers` is `0`, `admitLaunch` reads and writes no database,
  as ADR 0054 specifies.
- The `spawn` and `resume` tools call `releaseLaunchReservation` in a `finally`
  block directly after `admitLaunch` returns an id. The function removes the
  row through `runWriteStep`. It also removes the id from `rt.requestLaunches`
  when no job with that id exists.

## Rejected alternative: `launch_attempts`

The extension did not store slot reservations in `launch_attempts`. Recovery in
another tab reads open rows in `launch_attempts` and treats them as crashed
launches. Putting a slot reservation there would make another tab create a
wrong `unresolved_launch` event while a normal launch runs.

## Launch attempt states on failure

A launch that fails before a pane exists must leave its `launch_attempts` row
in the state `unused`. `resumeWorker` no longer calls `attachAttempt` after a
failed launch. `spawnAgyWorker` calls `markUnused` on every failure path after
`reserveAttempt` that opens no pane.

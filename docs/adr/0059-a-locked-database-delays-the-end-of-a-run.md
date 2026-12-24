# A locked database delays the end of a run

Status: accepted. The owner approved this design on 2026-12-24.

## Context

Two or more OMP sessions share one SQLite file (`lifecycle.db`).
A worker can report `completed` while another session holds the write lock.
Before this change, the extension set no `busy_timeout`, so SQLite refused the write at once.
The end of a run updated memory before it wrote to the database.
The refused write left an unhandled rejection, kept the database row as `running`, and stopped delivery.

Measured evidence from issue #328:

- Host logs from 2026-12-21 to 2026-12-24 held 100 `database is locked` errors.
- 300 small writes on a copy of the database took 1.55 ms at the median and 7.69 ms at the maximum.
- A `busy_timeout` of 1000 ms blocked for about 1.1 seconds in the OMP runtime.
- A `busy_timeout` of 2000 ms blocked for about 2.5 seconds.

## Decision

The rules apply to the OMP, Claude Code and Antigravity CLI monitors.

1. **Fixed lock wait.** Each SQLite connection sets `PRAGMA busy_timeout = 1000` before every other statement. The value is a constant with no configuration key.
2. **Session poll pause.** After one lock error in a poll, a monitor action, a write step, an event wake, or an unmonitored run end, all polls pause for 5000 ms. During the pause, new write steps, result deliveries, and event wakes queue without touching the database. A monitor action never leaves an unhandled rejection.
3. **Database first.** The end of a run writes one `db.write` transaction before the first `await`. That transaction commits the final job fields, any confirmed stop intent, the result event, and the run row. When that transaction fails for a monitored run, memory rolls back and the pane stays open. A later poll retries without a limit on the number of attempts.
4. **Exception for a run without a monitor.** A run with no monitor (for example, a failed launch) has no poll to retry it. On a lock error, the run keeps its final status in memory. It frees its capacity slot at once and queues its database write for retry.
5. **Deferred post-end writes.** After a run commits and its monitor stops, later steps run through a named retry map. Those steps are group release, ledger close, final persist, and delivery. A retry round runs every 5000 ms, ignores the pause, and stops at its first lock error. The other steps stay in the map in their order, so any number of workers blocks for at most about 1 second per 5 seconds.
6. **Delivery and event wake safety on shutdown.** A lock before `sendToMainSession` queues a `deliver` step that retries the delivery or event wake because nothing went out. A waiting event wake reads the event, the handling, the result delivery, and the owner again before it sends. A lock after `sendToMainSession` queues a `db` step that retries only `markSent` and never sends the text again. While the host runs, `replayUndelivered` and `replayEvents` skip an item that has a waiting step. At `session_shutdown`, the extension flushes only `db` steps (including `markSent`) and never calls `sendToMainSession`. Unstarted deliveries and event wakes stay without a `sent` attempt so the next start replays them. The shutdown flush also stops at its first lock error and logs one line that names every step that stays. After a crash, one duplicate delivery is permitted.

## Consequences

- Short locks resolve inside the 1000 ms wait and keep every result.
- Long locks keep memory and the database in agreement for monitored runs. A later poll finishes and delivers the run one time.
- **Cost:** A lock wait blocks the event loop of the main session for up to about 1 second.
- **Cost:** A run without a monitor can briefly show `failed` in memory while the database still holds `queued` until the deferred write succeeds.
- **Cost:** A crash between `sendToMainSession` and `markSent` can cause one duplicate delivery on restart. A duplicate is better than a missing result.

## Rejected options

- **Longer `busy_timeout` (2000 ms or more).** Rejected because 2000 ms blocked the main session for about 2.5 seconds in the OMP runtime.
- **Configurable `busy_timeout`.** Rejected to avoid extra configuration for one constant safety bound.
- **Retry limit on monitored runs.** Rejected because stopping retries after a fixed count would still miss results during a long lock.
- **Ending a monitored run in memory first.** Rejected because memory and the database diverge, the monitor stops, and no later poll repairs the delivery.

# A blocked completion wakes the owner

Status: accepted.

## Context

A worker can report `completed` while an open row or an open native turn blocks
completion. Before this change, each monitor returned without an event when it
saw a blocker. The owner got no wake until the worker hit its deadline.

When the deadline fired, `stopJob` gave `job.result` to `finalizeJob`. That
field was `null` for a running worker. The stop lost the result that the worker
reported. `formatDelivery` also showed only the error for a failed run.

## Decision

1. **Blocked completion event.** Add `completion_blocked` to `EventCondition`
   and to `EXPIRABLE_CONDITIONS`. Put the pure decision in
   `extensions/lib/blocked-completion.ts`. Set `COMPLETION_BLOCKED_MS` to
   `120_000` (120 seconds). Add no configuration key.
2. **One event per cycle.** Each monitor (`monitorJob`, `monitorNativeJob` and
   `monitorAgyJob`) starts the clock when a cycle first shows a `completed`
   report and a blocker. When the same cycle stays blocked for 120 seconds, the
   monitor calls `raiseEvent`. The key uses the run id, the cycle evidence id
   and `completion_blocked`. One cycle gives one event, also after a restart.
3. **Reset and settle.** The monitor resets the clock when the blocker clears,
   the cycle changes, or the report is not `completed`. In these cases, the
   monitor settles every pending `completion_blocked` event of the run as
   `accepted`. A poll that changes nothing writes nothing to the database.
4. **Blocker details and Claude guard.** `completionBlockerOf` names every open
   row. A row without a job id shows its tool name and its call id. The event
   payload holds the blocker text as JSON. `formatWake` shows that text and
   tells the owner to steer or cancel the worker. For Claude Code, the monitor
   includes `claudeCompletionBlocker`. It skips `completion_blocked` while a
   permission request is open, because that request has its own event. The
   monitor still refuses to finish a blocked run.
5. **Keep the reported result at the deadline.** A deadline stop keeps the
   status `failed` and the deadline error. When the pane is gone, the stop
   reads the last bound report of the current cycle. It uses `reportsOfCycle`,
   `claudeBoundReport` or `agyBoundReportOf`. When that report has the state
   `completed`, the stop keeps its result on the job. A report of an earlier
   cycle gives no result. Before a Claude Code pane closes, the extension saves
   an in-memory completed report with `persistNativeReport`. A second stop
   attempt or a restart settlement then keeps it. An owner cancel keeps its
   current behavior.
6. **Show error and result.** For a failed run with a result, `formatDelivery`
   shows the error first. It then adds a line that says the worker reported the
   result before the stop. It cuts the result with `cutDeliveryResult`.
   `wezterm_worker_result` shows both the error and the result too.
7. **No settle tool.** Do not add a tool that forces an open row to settle. The
   owner steers or cancels the worker instead.

## Consequences

- The owner learns after 120 seconds when a completion report stays blocked.
- The wake names the open row or open turn.
- A deadline stop keeps the status `failed` and keeps the reported result of
  the current cycle.
- A short blocker that clears within 120 seconds creates no event and wakes
  nobody.
- **Cost:** The owner must steer or cancel a blocked worker, because no tool
  overrides an open row.

## Rejected options

- **A tool that settles an open row.** Rejected because it lets an owner bypass
  execution evidence without fixing the open call.
- **Status `completed` at the deadline.** Rejected because a blocked run did
  not settle its executions, so its status must stay `failed`.
- **A configuration key for the 120-second interval.** Rejected because 120
  seconds matches the report reminder grace and keeps the configuration small.

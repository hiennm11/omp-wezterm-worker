# Lost wakes leave a mark and stall rules only lift events

Status: accepted.

## Context

The watcher lost events in three ways:

- `wakeEvent` pushed an authority refusal into `rt.errors` and returned. The event stayed pending, and `wezterm_worker_status` gave no sign that the wake failed.
- `SILENT_CONDITIONS` kept `execution_loss` silent. Database records showed 17 of 26 `execution_loss` events with no delivery attempt under any key.
- A question box of Claude Code opens no tool call. The `tool.check` hook saw nothing, so the worker waited without an event.

## Decision

1. **A refused wake leaves a mark in the status output.**
   - `wezterm_worker_status` checks the tables `events` and `deliveries` for each pending event.
   - When an event holds no delivery attempt in the state `sent`, the status output adds the line `wake: not delivered`.
   - When a `sent` attempt exists, the mark goes away. No new table or column is added.

2. **`execution_loss` wakes the main session.**
   - `SILENT_CONDITIONS` holds only `result`.
   - `formatWake` names the count of lost calls for `execution_loss`.
   - `replayEvents` skips events that the owner already handled and events older than `delivery_replay_since`.
   - Later, ADR 0062 limited `execution_loss` creation to unexpected stops of started runs. Expected stops (cancel, deadline, and pending stops finished on restart) and runs that never started create no `execution_loss` event.

3. **A stall rule only lifts an event.**
   - `EventCondition` includes `dialog_stall`.
   - For a Claude Code worker on Herdr, the monitor checks the pane when the worker holds no new observation for 60 seconds and the Herdr agent state is not `working`.
   - The monitor reads the pane at most once in 30 seconds for each worker and never reads it while the worker works.
   - When the pane tail shows the Claude Code question-box footer, the monitor lifts one `dialog_stall` event per silent period with the trailing pane lines.
   - The rule never answers the dialog and never sends a key to the pane. Both limits stay named constants in code, with no configuration key.

## Consequences

- The owner sees undelivered wakes directly in `wezterm_worker_status`.
- The owner receives a wake when a worker stops with lost calls, while old events before `delivery_replay_since` stay out of startup replay.
- The owner learns when a Claude Code worker waits at a question box on Herdr, and keeps full control of the answer.

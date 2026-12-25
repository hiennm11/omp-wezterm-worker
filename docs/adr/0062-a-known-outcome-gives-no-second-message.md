# A known outcome gives no second message

Status: accepted.

## Context

Two paths sent a second message for an outcome that the owner already knew.

- `wezterm_spawn_worker` and `wezterm_worker_resume` show a launch failure in the tool reply. No delivery row and no handling row existed for that run. Then `replayUndelivered` sent the same failure again. Also, `failedResume` ended a run without a result event.
- `closeLedger` created an `execution_loss` event whenever a non-completed run held open rows. After an owner cancel or a deadline stop, the owner already got the outcome. The same held for a pending stop after a restart and for a run that never started. A separate `execution_loss` event then woke the owner a second time and blocked cleanup.

## Decision

1. **Settle the result event of a failed launch.**
   - `extensions/lib/reported-failure.ts` exports `settleReportedFailure`.
   - In one transaction, it creates the result event with `recordResultEvent` when none exists.
   - In the same transaction, it records the handling `accepted` with a note that the tool reply showed the failure.
   - `wezterm_spawn_worker` and `wezterm_worker_resume` call `settleReportedFailure` before the reply of a failed launch. This covers `omp`, `claude` and `agy`.
   - The write runs through `runWriteStep`. A locked database queues a retry and does not break the tool reply.
   - Only the result event settles here. Another event, such as `unresolved_launch`, stays pending and still wakes the owner.
   - A run that fails after a start keeps its normal delivery.

2. **Create `execution_loss` only for an unexpected stop of a started run.**
   - `closeLedger` still marks every open row as `unknown`.
   - `closeLedger` creates no `execution_loss` event when the stop is expected (`expectedStop: true`).
   - `closeLedger` creates no `execution_loss` event when `run.startedAt` is `null`.
   - Expected stops are an owner cancel (`cancelJob`), a deadline stop (`stopJob`), and a pending stop after a restart (`settleDetachedJob` and `settleDetachedAgyJob`).
   - Every other non-completed end of a started run with open rows still creates `execution_loss`.
   - The delivery of a failed run reads the count of `unknown` rows for the run. It names that count when it is above zero.
   - The reply of `wezterm_worker_cancel` reads the same count. It puts the count in the text when above zero and in `details.lostCalls`.
   - Tool schemas and the database schema do not change. Old events stay in the database.

## Limit

If the host process stops after `settleReportedFailure` commits and before the caller gets the reply, the caller misses that reply. Recovery does not send that failure again. The run row and its error stay visible in `wezterm_worker_status`.

## Rejected alternatives

- **Omit the result event for a failed launch.** Rejected because `replayUndelivered` sends any failed run that has no `sent` delivery and no handled result event. Omitting the event still causes a second delivery on recovery.
- **Delete `execution_loss` events after a cancel or a deadline.** Rejected because events form an append-only log. Skipping event creation for expected stops keeps the log clean and keeps old events.
- **Skip `markOpenUnknown` on an expected stop.** Rejected because open rows would stay `open` after the worker stopped.

## Consequences

- A failed spawn or resume leaves no pending result event and sends no second message on recovery.
- A cancel or a deadline stop with open rows marks those rows `unknown`, names the count in the reply or delivery, and creates no `execution_loss` event.
- An unexpected stop of a started run with open rows still creates `execution_loss` and wakes the owner.

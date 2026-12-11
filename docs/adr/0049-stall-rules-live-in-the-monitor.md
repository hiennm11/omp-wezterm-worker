# Stall rules live in the monitor

Status: accepted. The owner approved this design on 2026-12-11.

## Context

The worker monitor previously missed three stuck cases in `extensions/lib/monitor.ts`:

- A worker that reported `needs_input` got no event, even though `EventCondition` already named `needs_input`.
- `decideFromReports` returned `idle_after_working` for a `working` report on a closed cycle, but `monitorJob` passed `hasReport = true` to `cycleInterventionCondition`. `needsIntervention` then returned `false`, so the condition never became an event.
- A cycle with an open tool call that never settled created no event. `cycleEnd` returned `open`, while the only stall rule checked `thinking`.

## The decision

The stall rules live in the monitors (`extensions/lib/monitor.ts`, `extensions/lib/agy-monitor.ts` and their pure helpers). They cover all three backends (OMP, Claude Code and Antigravity CLI). They create an event only and run in the same process as the main session.

- A stall rule never steers, cancels, resumes or stops a worker. It starts no process.
- A stall rule reads only the transcript, the native observations and the reports. It reads no pane.
- Each threshold stays a constant in code, not a configuration key. `pollMs` stays 2000 ms.
- `eventKey` keeps one event per condition in one cycle.
- A native run has no `thinking_stall`. A native backend writes no OMP transcript and sends no thinking-turn state over its bridge, so the monitor cannot prove that the model thinks.

### Implementation

- `decideFromReports` returns `needs_input` with `report.needs` when the last valid report of the cycle has state `needs_input`. `cycleInterventionCondition` passes `needs_input` through at once, and `settleCycleEvents` keeps `report.needs` as the payload. `needs_input` is not expirable and never resolves from the transcript.
- `cycleInterventionCondition` passes `idle_after_working` through after `CYCLE_SETTLE_MS` of a closed cycle even when `hasReport` is `true`. `completed` and `waiting` reports still create nothing.
- `EventCondition` and `EXPIRABLE_CONDITIONS` include `open_call_stall`. `CycleState` records `open`, and `needsOpenCallStall` fires after `CYCLE_OPEN_CALL_STALL_MS` (600 000 ms) without a transcript entry or native observation. `eventEvidenceId` and `settleCycleEvents` handle `thinking_stall` and `open_call_stall` through one shared list of stall conditions.
- `claudeCycleState` and `agyCycleState` build a `CycleState` for each native run with `thinking: false`, `open: openCalls.size > 0` and `lastEntryId: activity-<lastActivityAt>`. `monitorNativeJob` and `monitorAgyJob` call `nativeReportCondition`, `cycleInterventionCondition` and `settleCycleEvents` without copying the rules.

### Rejected alternative

The project `firstmate` runs a separate watchdog process with a 15 second poll and a pane hash. We rejected that design. A separate process would be a second writer of `lifecycle.db`. ADR 0009 (`docs/adr/0009-recoverable-omp-supervision.md`) requires one owner session to hold the supervision authority and write to `lifecycle.db`. Running the rules inside the existing monitor keeps one writer, does not read panes and uses the existing 2000 ms poll.

## Consequences

The owner receives an event for `needs_input`, `idle_after_working` and `open_call_stall` through the existing event wake and acknowledgement path. No second process runs, no configuration key changes, and the single-writer rule of ADR 0009 holds.

### The limit after a restart

A stall can come up to 600 seconds late after a restart. The observation file holds no timestamp, so `restoreRunState` replays every saved observation and sets `lastActivityAt` to the current time. The stall clock of a recovered run starts at the recovery. A restart never makes a stall come early.

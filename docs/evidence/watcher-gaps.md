# The gaps of the watcher

This document records where the watcher of a worker loses an event.

The owner reported two failures. Failure A is a worker that finishes its
work but never reports, or a report that the main session never sees.
Failure B is a pane that shows a dialog and no session sees or answers it.

An earlier backtest counted only the events that exist in the table
`events`. A failure that lifts no event was invisible to that backtest.
This document looks for the absence of an event.

The state directory is `C:/Users/Admin/.omp/agent/wezterm-workers`.
The database `lifecycle.db` was read in read-only mode. The numbers below
come from that database and from the session directories beside it.

## The path of an event of Failure A

The path starts at the report file of the worker. The file lives beside the
transcript. The name of the file carries the run id. The worker appends one
line per report.

| Step | File and line | What happens |
|---|---|---|
| 1 | `extensions/worker-tools/report.ts:110` | The worker calls the report tool. The tool writes the line. |
| 2 | `extensions/lib/report-store.ts:29` | The append writes one line of JSON. |
| 3 | `extensions/lib/monitor.ts:200` | The report tick reads the reports of the run. |
| 4 | `extensions/lib/report-binding.ts:28` | The filter keeps the reports of the current cycle. |
| 5 | `extensions/lib/report-decision.ts:72` | The decision names the state of the run. |
| 6 | `extensions/lib/monitor.ts:220` | A run without a report gets a reminder first. |
| 7 | `extensions/lib/report-reminder.ts:114` | The grace passes. The function raises the event. |
| 8 | `extensions/lib/cycle-event.ts:48` | The monitor raises the event of the cycle. |
| 9 | `extensions/lib/event-wake.ts:137` | The event goes into the database. |
| 10 | `extensions/lib/event-wake.ts:166` | The wake checks the event and the authority. |
| 11 | `extensions/lib/delivery.ts:44` | The attempt is written before the message goes out. |
| 12 | `extensions/wezterm-worker.ts:130` | The message goes into the main session. |

### The places where the event can be lost

The list below names every place where the path above breaks.

**The worker never calls the report tool.** The tool is the only evidence
that the main session accepts. The contract in
`extensions/lib/bootstrap-prompt.ts:168` tells the worker to call it. A
worker that ends its turn with text alone leaves no report. The monitor
catches this case, but only after a delay.

**The report is written but the file cannot be read.** The function
`readReports` in `extensions/lib/report-store.ts:42` skips a line that is
not valid JSON. A partial line is normal while the file is written. A file
that a crashed worker left half written loses the report.

**The report belongs to an earlier cycle.** The filter in
`extensions/lib/report-binding.ts:28` drops a report that is older than the
start of the current cycle. The report of the previous cycle stays on the
disk. The decision then reads no report. This is correct by design. The
loss is silent.

**The reminder never reaches the worker.** The function
`extensions/lib/report-reminder.ts:102` sends the text into the pane. A
worker with an unknown runtime gets no reminder. The function
`extensions/lib/report-reminder.ts:124` names that case. The event then goes
out at once. The owner receives a wake for a worker that cannot act.

**The worker receives the reminder and stays silent.** The grace is
`MISSING_REPORT_GRACE_MS` in `extensions/lib/report-reminder.ts:26`. It holds
120 000 ms. The event goes out after that time. The wake then names a cycle
that already ended. The worker reads the reminder in its next turn, which
may come after the owner acted.

**The owner receives the wake but the session cannot act on it.** The function
`extensions/lib/event-wake.ts:170` writes the attempt under the authority of
the task. A refusal puts the message in the log of the session. The wake is
lost. The section "The ownership gate" names this case.

**The event exists already.** The function
`extensions/lib/event-wake.ts:139` creates the event once. The key of the
event joins the run, the cycle and the condition. A second call with the
same key finds the event that exists and wakes nobody. This is correct by
design. A new condition needs a new key.

**The event is silent by rule.** The list `SILENT_CONDITIONS` in
`extensions/lib/event-wake.ts:60` holds `result` and `execution_loss`. The
function `extensions/lib/event-wake.ts:79` returns false for them. The
delivery of a result carries its own message. The loss of an execution
comes with the stop of the worker.

**The event never gets a wake because nobody owns the run.** The function
`extensions/lib/event-wake.ts:217` skips an event whose run has no
generation. A run of another session never reaches the main session of this
one.

**The wake goes out but the host has no channel.** The function
`extensions/lib/event-wake.ts:181` returns false when the channel is
`none`. The attempt stays in the state `pending`. A later start sends the
message again. The row of the attempt stays open until then.

**The host refuses the message.** The function
`extensions/lib/event-wake.ts:185` marks the attempt uncertain. The error
goes to the log of the session. The event stays pending. No other path
sends it again. The section "The delivery state" counts these rows.

**The result of the run never reaches the main session.** The function
`extensions/lib/deliver.ts:114` writes the delivery under the authority of
the task. A refusal puts the message in the log. The function
`extensions/lib/deliver.ts:145` returns without a state when the channel is
`none`. The recovery of a later start sends the result again, but only for
the runs that ended after the mark `delivery_replay_since`. The function
`extensions/lib/recover-task.ts:38` applies that mark. The old runs stay
lost.

**The run ends before the monitor attaches to it.** The function
`extensions/lib/attach.ts:36` settles a run whose pane is gone. The
function `extensions/lib/lifecycle.ts:62` records the result event. The
delivery of that result happens in the path of the recovery of a later
start. The mark of the recovery limits it.

**The task of the event changes its owner.** The function
`extensions/lib/monitor-authority.ts:29` stops the monitor when the owner
changed. The event of that run stays in the database with no wake. A new
owner finds it in the status tool.

## The path of an event of Failure B

The path starts at the pane. The pane holds a dialog that needs a choice or
an input. Each backend learns of the dialog in a different way.

### How each backend learns of a dialog

**OMP.** The extension reads the transcript of the worker, not the pane.
The function `readCallLedger` in `extensions/lib/calls.ts:103` reads the
calls. An open call never settles. The function `cycleEnd` in
`extensions/lib/cycle.ts:32` returns the state `open`. The condition
`open_call_stall` goes out after 600 000 ms in
`extensions/lib/cycle-state.ts:79`. The dialog of OMP holds no text, so the
stall is the only sign. The owner learns of a dialog ten minutes after it
started.

**Claude Code.** The mod of the session sends the events of the host over
the bridge. The handler `tool.check` in
`extensions/claude-mod/hooks/events.js:122` sends the decision of the
host. The decision `ask` means that the person owns the decision. The
state keeps the call in `openApprovals` in
`extensions/lib/claude-run-state.ts:184`. The function
`recordNativeEvents` in `extensions/lib/native-events.ts:55` raises the
event `permission_request`. The owner learns of the dialog at once.

**agy.** The program shows a box in the pane. The extension reads the pane
text. The function `watchAgyPermissionBox` in
`extensions/lib/agy-permission-watch.ts:34` reads the last 200 lines. The
function `permissionBoxCommand` in `extensions/lib/agy-permission.ts:47`
finds the box. The function `recordAgyPermissionBox` in
`extensions/lib/agy-permission-event.ts:28` raises the event
`permission_box`. The owner learns of the box at once.

### The dialog kinds that no code path detects

**The dialog of the trust folder of Claude Code.** The function
`startupBlockReason` in `extensions/lib/startup-block.ts:57` finds it. It
needs the words `trust this folder` in the pane text, from
`extensions/lib/startup-block.ts:38`. The check runs only after 60 000 ms,
from `extensions/lib/startup-block.ts:29`. A trust dialog of another
version shows other words. The check then finds nothing and the run waits
without an event.

**The question box of Claude Code.** The evidence file
`docs/evidence/claude-permission-box.md` shows the box of the question tool
of Claude Code. The box holds the text `Do you approve the read of the file
.env?`. The extension has no code that reads this text. The hook
`tool.check` sends the decision `ask` only for a tool call. A question of
the model opens no tool call. No event goes out. The worker waits for the
person and the owner knows nothing.

**The dialog of the trust folder of agy.** The function
`agyStartupBlockReason` in `extensions/lib/agy-startup.ts:58` finds it. The
proof is the error `agent_not_ready` of the command `herdr agent start`.
A block of another kind gives no proof. No event goes out.

**The question box of OMP.** The tool `learn_ask_user_question` opens a
question in the pane of the worker. The extension has no code that reads
it. The transcript holds the call, but the call settles. A question that
waits for the person has no open call. No event goes out.

**The box of agy on WezTerm.** The function
`extensions/lib/agy-permission-watch.ts:40` returns null when the runtime
is not `herdr`. The function
`extensions/lib/permission-answer.ts:56` refuses the tool on WezTerm. The
box of a worker on WezTerm is never read and never answered.

**The trust dialog of a worker on WezTerm.** The function
`extensions/lib/startup-block.ts:177` reads the pane. The read works on
both runtimes. The words of another version are not found.

**The text input of a worker.** No backend reports a text input that waits
for a line of text. The function `composerReady` in
`extensions/lib/claude-session.ts:233` reads the composer of Claude Code.
The function never raises an event. It only waits.

## The delivery state

The database holds 569 events, 906 delivery attempts and 521 runs.

### The events that the system lifted and that never reached the main session

The table `events` holds 569 rows. Every row has the value `1` in the
column `actionable`. The table `deliveries` holds 906 rows. 905 rows have
the state `sent`. One row has the state `uncertain`.

104 events hold no delivery attempt at all. The table below names them.

| Condition | Events with no delivery attempt | Runs |
|---|---|---|
| `missing_report` | 69 | 59 |
| `execution_loss` | 26 | 26 |
| `result` | 8 | 8 |
| `startup_blocked` | 1 | 1 |

70 of these events are wakeable. The list `SILENT_CONDITIONS` in
`extensions/lib/event-wake.ts:60` names the other 34. The count of 70
splits into 69 events of the condition `missing_report` and 1 event of the
condition `startup_blocked`.

The 69 events of the condition `missing_report` hold no delivery attempt.
They all come from before the wake of the owner existed. The commit
`db2fb1f` of 2026-11-11 added the wake after the reminder fails. The 8
later events of the same condition hold a delivery attempt in the state
`sent`. Every event of the condition `missing_report` after 2026-11-11
holds a delivery attempt.

The 8 events of the condition `result` hold no delivery attempt. Their runs
hold no delivery attempt under any key either. These runs lost their
result completely. The table below names them.

| Run id | Status | Reason of the run |
|---|---|---|
| `wz-mwlmlt7k-1` | failed | Herdr did not start the worker. |
| `wz-mwlmmt3w-2` | failed | Herdr did not start the worker. |
| `wz-mwlmnm3j-3` | failed | Herdr did not start the worker. |
| `wz-mwlmp3mw-4` | failed | Herdr did not start the worker. |
| `wz-mwlmqf2n-5` | failed | Herdr did not start the worker. |
| `wz-mwlu5blc-1` | failed | Herdr did not start the worker. |
| `wz-mxcrr49k-2` | failed | The cwd was no git repository. |
| `wz-mxiopfi0-3` | completed | The result of a finished run. |

The last run is the only one of the eight that finished its work. The
other seven failed at the start. The run `wz-mxiopfi0-3` ended on
2026-12-11. Its result reached no session.

### The events where `wakesMainSession` is wrong and the condition is actionable

The function `wakesMainSession` in `extensions/lib/event-wake.ts:79` returns
false for the conditions `result` and `execution_loss`.

The condition `result` is correct. The delivery of the result carries the
message. The 8 runs above show that the delivery can fail. The rule hides
the gap. The result event of a run that ended without a delivery stays
silent. The owner finds it only in the status tool.

The condition `execution_loss` is wrong. The rule in
`extensions/lib/event-wake.ts:60` says that the stop path notifies the
owner. The table shows the opposite. 17 of the 26 events of this condition
belong to runs that hold no delivery attempt under any key. The owner never
learned that the run lost its calls.

The condition `startup_blocked` is right to wake. One event of this
condition holds no delivery attempt. It comes from 2026-10-29. The wake of
the owner did not exist then. No later event of this condition is lost.

### The counts

| Measure | Count |
|---|---|
| Events in the table `events` | 569 |
| Delivery attempts in the table `deliveries` | 906 |
| Attempts in the state `sent` | 905 |
| Attempts in the state `uncertain` | 1 |
| Attempts in the state `pending` | 0 |
| Events with no delivery attempt | 104 |
| Wakeable events with no delivery attempt | 70 |
| Wakeable events with no delivery attempt and no handling | 0 |
| Runs with no delivery attempt under any key | 74 |
| Runs with no delivery attempt, of them cancelled | 53 |
| Runs with no delivery attempt, of them failed | 17 |
| Runs with no delivery attempt, of them completed | 2 |
| Runs with no delivery attempt, of them running | 2 |
| Completed and failed runs with no result event | 128 |
| Runs with a completed report | 306 |
| Runs with a completed report and no result event | 60 |
| Runs with a completed report and no acknowledgement | 5 |
| Events of the condition `permission_request` | 57 |
| Events of the condition `permission_box` | 47 |

## The ownership gate

The message `This session only reads it` comes from
`extensions/lib/authority.ts:30`. The function `controlRefusal` returns it
when the owner of the task has another session id.

A worker that the owner started becomes read-only for the owner in these
cases.

**Another session owns the task.** The function `acquireTask` in
`extensions/lib/owner.ts:135` returns `owned` when the row of the task
names another session. The function `maySupervise` in
`extensions/lib/owner.ts:64` then returns false. The startup handler of
`extensions/wezterm-worker.ts:173` keeps the worker read-only. The monitor
of that worker never starts.

**The owner released the task.** The function `releaseSessionTasks` in
`extensions/lib/session-release.ts:119` moves the row to the phase
`released` when the session closes. The function `controlRefusal` in
`extensions/lib/authority.ts:33` then refuses every control action. The
function `generationOf` in `extensions/lib/owner.ts:50` returns null for a
released task. The wake of `extensions/lib/event-wake.ts:217` skips every
event of that run. A later process of the same session takes the task back
through the path of a released row. The events stay in the database until
then.

**The owner of the task lost its process.** The function
`previousOwnerState` in `extensions/lib/owner.ts:101` returns `alive` when
the process of the owner still runs. The function `acquireTask` in
`extensions/lib/owner.ts:161` then refuses the acquisition unless the
lease of the session is free.

**The task of the event has no owner row.** The function `controlRefusal`
in `extensions/lib/authority.ts:26` returns null when the owner is null.
The wake goes out. This case is safe.

### What happens to the wake in that case

The function `wakeEvent` in `extensions/lib/event-wake.ts:166` writes the
attempt under the authority of the task. The function
`writeUnderAuthority` in `extensions/lib/write-authority.ts:26` refuses the
write when the session does not hold the task. The function
`extensions/lib/event-wake.ts:174` then puts the refusal in the log of the
session and returns false. The wake is lost.

The event stays in the table `events`. It stays in the list of the pending
events. The function `pendingEvents` in `extensions/lib/events.ts:166`
returns it. The status tool shows it. A session that holds the task can
acknowledge it. The tool `wezterm_worker_ack` claims a vacant task first,
from `extensions/worker-tools/ack.ts:71`. A wake that goes to a session
that cannot act on it is a lost wake.

The database holds 502 rows of ownership. 501 rows are in the phase
`active`. One row is in the phase `released`. The generation of a row is
1 for 445 rows, 2 for 43 rows and 3 for 14 rows. A generation above 1
means that the task changed its owner.

## The evidence of Failure A in the transcripts

The scan read every transcript and every report file of the 363 session
directories of the state directory.

### The runs that end with text and hold no completed report

7 runs match. The last assistant message of the transcript holds text and
holds no tool call. The report file holds no report of the state
`completed`. The status of the run is not `completed`.

| Run id | Status | Reports | Reason of the run |
|---|---|---|---|
| `wz-mvqclolf-2` | failed | 0 | The pane of the source run stayed open. |
| `wz-mvqclsqa-3` | failed | 0 | The pane of the source run stayed open. |
| `wz-mvqcnj4i-5` | failed | 0 | Another run held the resources. |
| `wz-mqfjbue-2` | failed | 0 | The pane of the source run stayed open. |
| `wz-mvsyw7mq-2` | cancelled | 0 | The main agent cancelled the worker. |
| `wz-mw20b2gt-1` | cancelled | 1 | The main agent cancelled the worker. |
| `wz-mwdbyx4w-1` | failed | 3 | The pane closed before the session attached. |

5 of the 7 runs failed at the start of the run. 2 runs were cancelled by
the main agent. No run of this group ended with a lost report of the main
session. The 7 runs match the shape of Failure A but the evidence of the
failure is missing.

### The runs that hold a completed report and that the owner never acknowledged

306 runs hold a report of the state `completed`. 241 runs hold a result
event with an acknowledgement. 5 runs hold a result event with no
acknowledgement. 60 runs hold no result event at all.

The 5 runs whose result event was never acknowledged are the following.

| Run id | Status |
|---|---|
| `wz-mxd2eumz-p` | completed |
| `wz-mxd2eup9-q` | completed |
| `wz-mxd2eus4-r` | completed |
| `wz-mxd2eutd-s` | completed |
| `wz-mxhdbxg3-4` | completed |

The 60 runs that hold no result event at all are the largest group. The
first 10 of them are the following.

| Run id | Status |
|---|---|
| `wz-mvj12h9p-4` | completed |
| `wz-mvfj28i7-9` | completed |
| `wz-mvkc4cgi-2` | completed |
| `wz-mvkenksq-1` | completed |
| `wz-mvkfq2g9-3` | completed |
| `wz-mvkfq2gd-4` | completed |
| `wz-mvkiey8l-1` | completed |
| `wz-mvkm3zrv-1` | completed |
| `wz-mvkm953t-2` | completed |
| `wz-mvkmfrsv-3` | completed |

The event of the result is written by the function `finalizeJob` in
`extensions/lib/lifecycle.ts:62`. A run that ended before the function ran
holds no such event. The 128 completed and failed runs with no result event
come from before the event of the result existed. The 60 runs with a
completed report and no result event belong to that group.

### The runs with a completed report and a status that is not completed

8 runs hold a report of the state `completed` but the status of the run is
not `completed`. 7 of them are cancelled. 1 run is still running.

| Run id | Status |
|---|---|
| `wz-mvkpj2d9-3` | cancelled |
| `wz-mw1vs9l4-1` | cancelled |
| `wz-mw4nahux-1` | cancelled |
| `wz-mwabspip-1` | cancelled |
| `wz-mwluylp8-3` | cancelled |
| `wz-mx4611lj-8` | failed |
| `wz-mx76ynqg-5` | cancelled |
| `wz-mxik2zf5-n` | running |

The run `wz-mx4611lj-8` holds 10 reports of the state `completed`. Its
status is `failed`. The failure came after the report. The main session
learned of the failure, not of the result.

## The places of loss

The table below names each place of loss. The column "Test" names the test
that pins the behaviour. A claim without a file and a line is marked as an
inference.

| Place | Loss | Evidence | Test |
|---|---|---|---|
| `extensions/worker-tools/report.ts:110` | The worker ends its turn with text and calls no report tool. The main session learns nothing. | 7 runs of the scan. 416 calls of the report tool in 363 transcripts. | No test pins the silent turn. |
| `extensions/lib/report-store.ts:42` | A line that is not valid JSON is skipped. A report that a crash cut in half is lost. | The comment of the function names the case. | No test pins a partial line. |
| `extensions/lib/report-binding.ts:28` | A report of an earlier cycle is dropped. The decision reads no report. | The filter is the rule of the cycle. | `tests/report-reminder.test.ts` pins the cycle of a report. |
| `extensions/lib/report-reminder.ts:102` | The reminder never reaches the worker. The owner wakes for a worker that cannot act. | The function pushes the refusal into the log. | `tests/report-reminder.test.ts` pins the unknown runtime. |
| `extensions/lib/report-reminder.ts:26` | The grace of 120 000 ms passes before the owner wakes. The owner acts on a cycle that ended long ago. | The constant and the function `missingReportAction`. | `tests/report-reminder.test.ts` pins the grace. |
| `extensions/lib/event-wake.ts:170` | The authority of the task refuses the wake. The message goes to the log, not to the owner. | The function `writeUnderAuthority` returns a refusal. 502 rows of ownership, 1 row released. | `tests/authority.test.ts` pins the refusal of the control action. |
| `extensions/lib/event-wake.ts:60` | The condition `execution_loss` never wakes. The owner never learns of the lost calls. | 17 of the 26 events of this condition belong to runs with no delivery attempt. | No test pins the silence of this condition. |
| `extensions/lib/event-wake.ts:181` | The host has no channel. The attempt stays pending and no other path sends it. | The function returns false. | `tests/event-wake.test.ts` pins the wake once. |
| `extensions/lib/event-wake.ts:185` | The host refuses the message. The attempt stays uncertain. No other path sends it. | 1 attempt in the state `uncertain` in the table `deliveries`. | `tests/uncertain-delivery.test.ts` pins the uncertain state. |
| `extensions/lib/event-wake.ts:217` | A run of another session never reaches this session. The wake goes to the owner of the run. | The function `generationOf` returns null for a run of another session. | `tests/event-wake.test.ts` pins the recovery. |
| `extensions/lib/deliver.ts:114` | The authority of the task refuses the delivery of the result. The result of the run is lost. | 8 runs hold no delivery attempt of the result. | `tests/restart-delivery.test.ts` pins the replay. |
| `extensions/lib/deliver.ts:145` | The channel is `none`. The result of the run stays in the database. | The function returns without a state. | No test pins the missing channel of a delivery. |
| `extensions/lib/recover-task.ts:38` | The mark `delivery_replay_since` keeps the old runs out of the replay. | The mark holds the value 1793180596435. | `tests/restart-delivery.test.ts` pins the mark. |
| `extensions/lib/lifecycle.ts:62` | A run that ended before the function ran holds no result event. | 128 completed and failed runs hold no result event. | `tests/result-event.test.ts` pins the event of a result. |
| `extensions/lib/attach.ts:36` | A run whose pane is gone settles before a monitor exists. The result waits for the recovery. | The function settles and notifies. | `tests/worker.integration.test.ts` pins the path. |
| `extensions/lib/monitor-authority.ts:29` | The monitor stops when the owner changed. The event of that run stays with no wake. | The function returns `stop`. | `tests/monitor-authority.test.ts` pins the verdict. |
| `extensions/lib/owner.ts:50` | A released task gives no generation. Every event of that run is skipped by the replay. | 1 ownership row is in the phase `released`. | `tests/vacant-task.test.ts` pins the claim of a vacant task. |
| `extensions/lib/cycle.ts:32` | The dialog of OMP settles its call. The extension reads no dialog of OMP. | The function `cycleEnd` returns the state `open` only for a call that never settles. | No test pins the dialog of OMP. |
| `extensions/claude-mod/hooks/events.js:122` | The question box of Claude Code opens no tool call. The decision `ask` never arrives. | The evidence file `docs/evidence/claude-permission-box.md` shows the box. | No test pins the question box. |
| `extensions/lib/startup-block.ts:38` | The trust dialog of another version shows other words. The check finds nothing. | The words are a constant of one version. | No test pins another version of the dialog. |
| `extensions/lib/agy-permission-watch.ts:40` | The box of agy on WezTerm is never read. The tool refuses on WezTerm. | The function returns null for a runtime other than herdr. | `tests/agy-permission.test.ts` pins the box on Herdr. |
| `extensions/lib/agy-startup.ts:58` | The block of agy of another kind gives no proof. No event goes out. | The proof is the error `agent_not_ready` alone. | `tests/agy-trust.test.ts` pins the trust dialog. |
| `extensions/lib/claude-session.ts:233` | The composer of a worker that waits for a line of text raises no event. | The function only waits. | No test pins the text input. |

## The dialogs and the silent failures that no rule covers

The list below names the cases that no rule covers today. The order follows
the evidence.

1. The question box of Claude Code. The box of the question tool of
   Claude Code waits for a choice. No code path reads it. The evidence file
   `docs/evidence/claude-permission-box.md` proves that the box exists. The
   hook `tool.check` in `extensions/claude-mod/hooks/events.js:122` sends
   the decision `ask` only for a tool call.

2. The trust dialog of Claude Code of another version. The check in
   `extensions/lib/startup-block.ts:57` needs the words `trust this folder`.
   Another version shows other words. The run waits without an event.

3. The question box of OMP. The tool `learn_ask_user_question` opens a
   question in the pane. The extension reads the transcript only. No event
   goes out.

4. The text input of a worker of any backend. No backend reports an input
   that waits for a line of text.

5. The box of agy on WezTerm. The watch in
   `extensions/lib/agy-permission-watch.ts:40` reads Herdr panes only. The
   tool `wezterm_worker_answer_permission` refuses on WezTerm.

6. The loss of the executions of a run. The condition `execution_loss`
   never wakes the owner. 17 of the 26 events of this condition belong to
   runs that hold no delivery attempt.

7. The result of a run that failed at the start. 8 runs hold no delivery
   attempt of their result. 7 of them failed at the start of the worker.

8. The result of a run that ended before the monitor attached. The run
   `wz-mxiopfi0-3` finished its work on 2026-12-11. Its result reached no
   session.

9. The reminder of a worker with an unknown runtime. The worker gets no
   reminder. The owner wakes at once for a worker that cannot act.

10. The event of a run of another session. The wake goes to the owner of
    that run. The main session of this one learns of it only in the status
    tool.

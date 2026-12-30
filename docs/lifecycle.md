# Lifecycle

This file holds the life of a worker, its failures and its cancellation.

## Worker lifecycle

```text
spawn ──> running ──> completed ──> (pane closed) ──> resume ──> running
             │                                            ▲
             ├──> failed / cancelled ────────────────────┘
             │
             └──> OMP restarts ──> re-attached from lifecycle.db
```

**The worker reports its own task state.** The worker gets the tool
`wezterm_worker_report`. That tool is worker-only. A main session never gets
it, and a worker never gets the tools of the main session.

The worker reports `working`, `waiting`, `needs_input`, or `completed`. A
completed report carries the result of the task. The report is the only
evidence that the supervisor accepts. Answer text, pane text, and transcript
growth prove nothing.

The rule for a missing report counts one **instruction cycle**, not one
assistant message. A cycle starts at the task instruction or at a steering
input. It ends at a terminal assistant boundary. That boundary is an
assistant message that ends its turn with text and holds no tool call. A tool
result that follows the last assistant message keeps the cycle open, because
the model thinks after the result of a call. A report inside the cycle
satisfies the rule. A working report followed by a verified idle worker is a
separate condition.

**The extension reminds the worker first.** A cycle that ends without a
report gets one reminder in the pane of that worker. The text says that the
turn ended without a report, and it names the tool `wezterm_worker_report`.
The reminder goes only to the pane of that worker. One instruction of the owner
gets one reminder, and a restart sends nothing, because the extension
recognizes its own reminder text and keeps the reminder in the record of the
run.

The worker then has 120 000 milliseconds to report. When no report arrives in
that period, the extension raises the event `missing_report` and wakes the
main session as it did before. A report inside the cycle resolves the event.
A worker with an unknown runtime gets no reminder, because the extension
cannot name its pane. The extension reports the unknown runtime as it did
before. Every backend monitor raises `open_call_stall` after 600 seconds
without progress while a call is open, raises `idle_after_working` after a
closed cycle settles, and raises `needs_input` at once. An OMP worker also
raises `thinking_stall` after 600 seconds without a transcript entry while the
model thinks. An OMP or Claude worker on Herdr raises `dialog_stall` after 60
seconds without new activity when Herdr reports `blocked`, or for Claude when
Herdr reports `idle` with the question-box footer, except while a Claude
permission request is open; the monitor reads the pane
at most once in 30 seconds, resolves the event on new activity, and sends no
key. See
`docs/adr/0028-the-extension-reminds-a-worker-that-ends-a-cycle-without-a-report.md`,
`docs/adr/0049-stall-rules-live-in-the-monitor.md`,
`docs/adr/0050-lost-wakes-leave-a-mark.md`,
`docs/adr/0052-herdr-blocked-state-signals-a-dialog.md` and
`docs/adr/0067-an-open-permission-request-wakes-the-owner-after-a-delay.md`.

The supervisor refuses a completion report while a tool call or a background
execution has no evidence of a settlement. The supervisor cannot see every
detached process, so it does not claim that it can. When the same cycle stays
blocked for 120 seconds, every backend monitor raises `completion_blocked`,
names the blocker and wakes the owner once. The event settles as `accepted`
when the blocker clears, the cycle changes or the report is no longer
`completed`. See
`docs/adr/0061-a-blocked-completion-wakes-the-owner.md`.

**The monitor caches parsed transcripts by size and modification time.** The
transcript poll and the report poll share one cache in `WorkerRuntime`. Each
parse reads the file once and builds both the session summary and the call
ledger. An unchanged file skips the read, and stopping the monitor removes the
entry of that run.

**A background job settles from the transcript.** A command that runs longer
than 60 seconds moves to the background. The result of the call names the
job. The transcript holds the end of the job in one of several shapes: the
follow-up entry of the host, the result of the tool `wait`, the result of a
read of `proc://bg_N` and the result of a kill of that job. A job settles its
row when one of these shapes holds the status `completed`, `failed` or
`cancelled`. A job without such a status keeps its row open, and the blocker
names the job id and the command. See
`docs/adr/0029-the-transcript-settles-a-background-job.md`.

**The result wakes the main agent.** The extension sends the finished result
with `pi.sendUserMessage(text, { triggerTurn: true })`. The text lands in the
session as a user message and starts a new turn. The agent works on a finished
worker right away. `pi.sendMessage` with `deliverAs: "steer"` is the fallback
for a host that does not expose `sendUserMessage`.

**An actionable event wakes the main agent too.** The monitor writes the event
into the database. The extension then sends a short message with the same
channel. The message names the worker, the condition, the run time, the event
id, and the actions that apply to that condition. Default conditions name
`wezterm_worker_peek`, `wezterm_worker_steer` and `wezterm_worker_ack`.
`permission_request`, `permission_box` and `dialog_stall` omit
`wezterm_worker_steer`, name the pane or `wezterm_worker_answer_permission`
when supported, and explain that `wezterm_worker_ack` does not answer an open
box. A Claude permission request raises `permission_request` only after 30
seconds. The wake holds no result text, and it never tells the worker to
continue. See
`docs/adr/0067-an-open-permission-request-wakes-the-owner-after-a-delay.md`.

The wake happens once per event. A later poll sends no second message. The
event stays in the list of the pending events, so it still blocks
`wezterm_worker_cleanup` until the owner handles it with
`wezterm_worker_ack`.

Only the owner of the task of the event may wake the session. The attempt of
the wake uses the event id as its key, so the wake never marks the result of
the run as sent. The replay of a result still delivers that result.

Only one condition never wakes the session: `result` has its own delivery. The
condition `execution_loss` wakes the main session and names the lost calls for
an unexpected stop of a started run. An owner cancel, a deadline stop, a
pending stop finished on restart, and a run that never started mark open rows
as `unknown` and create no `execution_loss` event. Instead, a failed delivery
and the reply of `wezterm_worker_cancel` name the count of lost calls when it
is above zero. A failed spawn or resume settles its result event as `accepted`
so recovery does not send a second message. See
`docs/adr/0062-a-known-outcome-gives-no-second-message.md`.
When a pending event holds no delivery attempt in the state `sent`,
`wezterm_worker_status` marks it with `wake: not delivered`.

A restart can lose the wake. The startup recovery wakes the session again for
every event that the session owns, that nobody handled, that is not older than
`delivery_replay_since`, and that never reached the session. The events of a
run that ended and delivered its result stay out. A session switch also runs
`recoverTask` for the newly bound session, so returning to the owning session
delivers any finished result that it owns and never received. See
`docs/adr/0051-a-session-switch-recovers-the-results-it-owns.md`.

A wake that arrives while the main session runs waits on the steering queue of
the host. The host delivers it at the boundary of the current turn, and the
next turn works on it. A live probe of omp 18.16.0 measured that behaviour.
See `docs/adr/0016-wake-the-main-session-for-an-event.md`.

**The pane is closed when the worker finishes.** A finished worker leaves its
pane open by default, and those panes collect. `closePaneOnFinish` closes
the pane after the extension reads the result. The transcript is the result
source, and the worker stops writing once its pane is gone.

Set `closePaneOnFinish: false` per spawn or in the config to keep the pane for
inspection. That flag keeps the pane of a worker that is done. A worker that
passes its `timeoutMs` or `idleTimeoutMs` deadline still runs, so the extension
stops it. The stop counts only after the pane list shows the pane gone. See
"Cancellation safety".

**The lifecycle database holds the supervision records.** The state directory
holds `lifecycle.db`, a SQLite database through `node:sqlite`. It holds the
worker runs, the ownership, the launch attempts, the shared resources, the
execution ledger, the worker events, and the selection of the owner.

A new OMP process reads the database on startup. So `wezterm_worker_status`
lists the workers that ran when the previous process ended. The extension also
adds a monitor to each worker whose pane is still alive. The extension marks a
worker `failed` when the user closed its pane while OMP was down.

**A session takes its task back when the lease of the session is free.** A
live process does not prove that its session is open. A process can close its
session and stay alive. The lease of the session is the evidence. OMP holds a
lease for every session, and the key of the lease is the session id. A
process holds the lease of a session at the first write of that session. The
host releases the lease when the session closes, and the kernel releases it
when the process exits. So a second process that opens the same session takes
the task back when the lease is free. The first owner keeps the authority
while a process holds the lease. It also keeps the authority while the host
cannot answer about the lease. The generation of the owner moves on, so the
old owner cannot write after the takeover.

**A native worker gets a new bridge after a restart.** The new owner starts a
new bridge for the run. The new owner writes the handover file again. The
worker follows the new bridge through that file. The observations that the
worker sent while the owner was away are gone. A stored open row keeps blocking
the completion of the run until a settlement arrives or the worker stops.

**A new session can take over a task of another session.** The tool
`wezterm_worker_takeover` moves the supervision of one worker to the calling
session. The takeover needs a released task, or an owner process that the
tool confirms as gone. A live owner process keeps the task, and an unreadable
process table refuses the takeover.

**A session can take back a task that it released.** The tool
`wezterm_worker_takeover` also takes back a task of the calling session in
the phase `released`. The refusal for a task that the session still owns
applies only to the phase `active` and to the phase `releasing`. So a
released task of this session has an owner that can close the worker. The
tool `wezterm_worker_cancel` refuses such a task. Its message names
`wezterm_worker_takeover`.

**A release gives the state of the run away.** The session that releases a
task keeps no bridge and no run state of the worker. The bridge of a native
worker closes. The handover file goes too, so the worker waits for its next
owner. A closed bridge delivers no message to its handler. So no observation
of the worker reaches the session that released it. The release never stops
the worker and never closes a pane.

**A released task waits for the takeover tool.** The startup of a session
does not take the task of a released worker. The takeover tool is the way
that the owner gives a task away, so only the tool takes it. A session that
starts finds the released task read-only, and its worker stays as it is.

**The report file keeps a report that no owner held.** The bridge of a run
is the live channel of its reports. The bridge closes when the owner
releases the task, and the next owner starts a new bridge. The report file
of the session directory is the durable channel. A report that arrives while
no owner holds the task is therefore not lost. The new owner reads the
report file and the observation file when it builds the run state. The hook
saves background observations before it posts to the bridge.
The owner replays saved observations when it restores a released Claude run.
The observation file uses the run id and keeps other runs separate.

The write compares the generation that the check read. So an ownership that
moves at the same time refuses the takeover. A takeover of a finished worker
moves the ownership and starts no monitor. So the finished worker keeps its
status, its result and its error. The takeover does not replay the pending
events. The main session reads them with `wezterm_worker_status`.

**A session that does not hold the authority only reads the worker.** The
tools `wezterm_worker_steer`, `wezterm_worker_cancel`,
`wezterm_worker_cleanup` and `wezterm_worker_resume` check the ownership row
of the task before they act. A row of another session refuses the control
tools with `Worker <id> belongs to session <S> (phase <P>). This session only
reads it.` A row of this session in the phase `releasing` or `released`
refuses the control tools with a text that names the phase.

The cleanup tools accept a task that another session released, because a
released task has no owner. A session without an identity and a task without
an ownership row keep the old behaviour. So a worker from before the ownership
existed still works. The automatic path of a monitor checks the authority too.

**A vacant task is claimed on demand.** A task whose run ended and whose
owner process is gone blocks nobody. The tools `wezterm_worker_ack`,
`wezterm_worker_resolve`, `wezterm_worker_cleanup` and
`wezterm_worker_resume` claim such a task and go on. The tools
`wezterm_worker_steer` and `wezterm_worker_cancel` keep their refusal,
because a live worker must have one writer. See
`docs/adr/0034-a-vacant-task-is-claimed-on-demand.md`.

**A monitor that lost the authority stops.** Every poll of a monitor reads the
ownership row of the task. A row of another session, or a released row of this
session, stops the monitor. Such a monitor ends no worker, writes no ledger
row and delivers nothing. A row in the phase `releasing` makes the monitor
wait, because the release can fail and give the task back to this session.

**The end and the stop of a monitor run under the operation gate.** The end of
a monitor and the stop of a monitor add their name to the list of the actions
that did not settle yet. A release that starts during such an action waits for
it. So the release cannot move the authority while a monitor still writes the
lifecycle.

Each action reads the ownership row again when it starts. The check of the
tick is not enough. The ownership can move between the check and the start of
the action. An action whose verdict is not `act` writes nothing and tells
nothing. The next tick decides again.

**A finished run stays finished in the database.** A write of a run never
changes the status of a finished run back to `queued` or `running`. So a
read-only session that keeps a stale copy of a run cannot revive it. The other
fields of a finished run still change. A closed pane and a new result stay
readable.

**Only the owner writes the row of a run.** A session writes the row of a run
only when it holds the authority of the task of that run. The startup handler
keeps every restored worker in the runtime, so a session that did not get the
authority keeps a stale copy of the run. Its write changes no row. The check
and the write run in one transaction, so a session that lost the task writes
nothing. A run without an ownership row gets its first row, and a session
without an identity writes as it did before.

The release writes the row of the run that it releases before it moves the
phase. So the next owner reads the state of the run.

**The record tools and the delivery check the same row.** The tools
`wezterm_worker_ack` and `wezterm_worker_resolve` read the ownership row of
the event task before they write. A session that does not hold the
authority writes no row, and the event stays pending for the owner. The check
and the write run in one transaction. The event names its worker, so the
worker of the parameter cannot name another task. An event without a worker
belongs to no task, so the tools run no check for it.

The delivery of a result checks the same row. A session that does not hold
the authority sends no message, writes no delivery attempt, and writes one
warning line to the log. The event stays pending for the owner that holds the
task.

**The control tools run under the operation gate.** Every action of the four
tools adds its name to a list. The list holds the actions that did not settle
yet. A release that starts during an action waits for that action. The action
reads the ownership row before it touches the pane. So a session that lost the
task never reaches the worker.

The extension moves the old `registry.json` into the database once. The file
stays on disk as evidence. The extension never writes it again, so two
processes cannot remove one another's records.

**A launch without a receipt starts no second worker.** A crash
between the pane creation and the receipt leaves a launch attempt without a
receipt. The recovery finds the live worker by its command line. The attempt
stays unresolved when the recovery does not find the worker. The attempt holds
no counted capacity. The recovery raises one `unresolved_launch` event, so the
owner finds the attempt in `wezterm_worker_status`. The owner settles it with
`wezterm_worker_resolve`. The resolution `abandoned` and the resolution
`incomplete` free the attempt. The resolution `recorded_result` is refused for
this event, because the worker of that launch never reported a result. The
extension never sends the launch command again.

**A new session leaves the attempt of another session alone.** The recovery
settles only the attempts of the tasks that this session owns. The attempt of
a task of another session stays open. The owner of that task settles it. A
takeover settles the attempts of the task that it took.

**You can resume a finished worker.** `wezterm_worker_resume` starts a new
`omp --resume <transcript>` in a fresh pane. So the worker comes back with its
whole history and can get a follow-up instruction. This is the only way
to continue a worker that completed already. Steering needs a live pane.

**The proof of a resume is the text of its message.** A resume shares the
transcript of its source run. The memory plugin appends an entry at the start
of every session, so the size of that transcript proves nothing about the
delivery. The extension therefore waits until the transcript records the
message as a user message. A resume without a message sends nothing, so it
needs no proof.

**The follow-up instruction of a resume is scored.** The instruction reaches a
worker, so the resume scores it in Simplified Technical English like the
instruction of a steer. The enforce mode refuses a low score before the
resume starts a pane. A resume without a message scores nothing.

**A resumed worker shares the resources of its source run.** The transcript
directory and the worktree belong to a resource group. A run finds its group
through its session directory. So a resume of a resumed run takes the group of
the first run of the task. The resume reserves the group before it reads the
baseline and before it starts a pane. A resume fails while another run holds
the group. It also fails while the previous pane of the group lives or its
health is unknown.

**A run that ends frees its resource group.** The run frees the group when
the run ends and its pane is gone. A live pane can still write into the shared
transcript, so the group stays held until that pane dies. A launch that fails
before the pane exists frees the group at once. The startup recovery frees a
group whose holder ended and whose pane is gone. A holder that is still active
keeps its group.

A resumed transcript already holds a finished turn. So the extension records
how many assistant turns the transcript had when the worker started. Only a
turn **beyond** that baseline counts as the new result. Otherwise the
extension sends the previous answer as the new one before the worker does any
work.

## Failure handling

| Situation | Behaviour |
|---|---|
| `cwd` does not exist | Spawn fails immediately with `cwd does not exist: <path>`. No pane is created. |
| `omp` binary missing or not runnable | Spawn fails immediately with the underlying spawn error. No empty pane is left behind. |
| Worker dies during startup (bad model, crash) | The pane disappears with no transcript; the monitor marks the worker `failed` after a 45 s grace period and delivers the failure. |
| Worker exceeds `timeoutMs` | The extension stops the worker. When the pane list shows the pane gone, the worker is marked `failed` with a timeout message. When the current cycle holds a `completed` report, the job keeps that result and the delivery shows the error and the result. Until the pane is gone it stays `running` with a `stop` reason. |
| User closes the worker pane | The worker stays in the database; the isolated worktree (if any) is kept. |
| OMP restarts while a worker runs | The worker is re-read from `lifecycle.db` and re-monitored if its pane is still alive. A native worker also gets a new bridge, and the worker follows it through the handover file. |
| OMP restarts after the user closed the pane | The worker is marked `failed` with "Worker pane was closed before this session re-attached". A worker with a pending stop gets the status of that stop. The main session receives the result of the worker. |
| The pane list cannot be read | The pane state is unknown. It is never treated as gone. A stop stays unconfirmed, and the startup check does not fail the worker. |
| A launch breaks a limit | The spawn or the resume is refused with an error that names the rule. No worker and no pane are created. |

The extension reports every failure back into the main session. It reports a
success in the same way. So the main agent never waits on a worker that will
not finish.

**A failed poll writes its error to the logger of the host.** The extension
writes the error after the next tool result. The last errors of a session
reach the logger when the session shuts down. OMP emits no other event for
the end of a session.

## Cancellation safety

`wezterm_worker_cancel` closes **only** the pane id recorded for that worker.
It never enumerates or kills unrelated panes, and it never signals processes the
plugin did not create. The tool never touches panes of the user.

A worker ends only after the pane list shows its pane is gone. If the list
still shows the pane, or if the tool cannot read the list, the worker stays
`running` with a visible `stop` reason. Call `wezterm_worker_cancel` again to
retry. The monitor also retries on every poll. See
`docs/adr/0006-stopped-means-confirmed.md`.

`paneStatesOf` keys its result by job id, so two WezTerm instances with the
same pane number stay separate. When a WezTerm run has no recorded instance,
`wezterm_worker_cancel` accepts `evidenceNote` on the ADR 0042 path and sends
no pane command; a live or gone instance ignores `evidenceNote`. See
`docs/adr/0063-a-wezterm-pane-belongs-to-its-instance.md`.
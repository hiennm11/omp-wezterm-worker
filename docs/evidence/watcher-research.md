# The research of a polling watcher for a coding agent

This document records how other projects watch a coding agent by polling. It
compares their design with the monitor of this repository. The document ends
with the open design selection for a watcher.

Every claim names its source. A source is a file with a line, or a URL. A
claim that the author did not read in the source carries the mark
`[INFERENCE]`.

## The scope of the research

The research asks four questions.

1. How does the project firstmate watch a coding agent?
2. How do other open projects watch a coding agent by polling?
3. What does the monitor of this repository already do?
4. Which stuck cases does the monitor of this repository miss?

The evidence for the third and the fourth question comes from two sources.
The sources are the transcripts of the workers of this machine and the database
of the runs.

## The project firstmate

The project firstmate is an agent distribution by Kun Chen. The repository is
<https://github.com/kunchenguid/firstmate>. The README calls it "an agent
distro for running a crew of agents"
(<https://github.com/kunchenguid/firstmate/blob/main/README.md>).

The project runs many agents at once. Each agent works in its own session
backend and in its own git worktree. The main session speaks to one agent. The
other agents run without a person.

The project monitors its agents with a shell script. The script is
`bin/fm-watch.sh`. It holds 5324 lines. The architecture document calls it "a
zero-token bash watcher" that "sleeps on the fleet"
(`docs/architecture.md:13`).

### The poll interval of the watcher

The watcher reads its poll interval from the variable `POLL`.

```
POLL=${FM_POLL:-15}                   # seconds between cycles
```

The line sits in `bin/fm-watch.sh:363`. The default interval is 15 seconds.
The script sleeps that time at the end of every cycle. The sleep sits in
`bin/fm-watch.sh:3999` and in `bin/fm-watch.sh:4015`.

The watcher does not always sleep. A home with a push-capable backend waits
for a native change event instead. That path is the function
`event_wait_or_sleep` in `bin/fm-watch.sh:3965`. The poll loop still runs on
every cycle. The event path only decreases the latency.

The watcher also runs slower checks. The check of the check scripts runs every
300 seconds (`bin/fm-watch.sh:392`). The heartbeat scan runs every 600
seconds (`bin/fm-watch.sh:390`).

### The signals that the watcher reads

The watcher reads these signals.

- The pane of the agent. The watcher captures the last 40 lines of the pane
  through the backend. The capture sits in `bin/fm-watch.sh:4964`. The
  function `watcher_capture` sits in `bin/fm-watch.sh:3781`.
- A hash of that pane. The function `hash_pane` sits in `bin/fm-watch.sh:544`.
  The watcher keeps the hash in the file `state/.hash-<key>`.
- The busy state of the agent. The function `window_is_busy` sits in
  `bin/fm-watch.sh:556`. It calls the busy contract of the project. That
  contract lives in `bin/fm-busy-lib.sh:1151`. The contract reads a semantic
  source of the harness.

The header of the file names the sources. They are the extension of Pi, the
extension of omp, the plugin of OpenCode, the hooks of Claude, and others
(`bin/fm-busy-lib.sh:31-40`).
- The status line of the task. The watcher reads the file
  `state/<task>.status`. A status line can declare a wait, for example
  `paused:`.
- The process of the agent. The library `bin/fm-agent-process-lib.sh:32`
  names the process names of a harness. It classifies a process as `agent`,
  `shell`, or `other`.
- The state of the worktree. The watcher can look for a file that is newer
  than the start of the quiet window. This deferral is opt-in.

The design guide of the project names the backbone of the detection. The
comment at `bin/fm-watch.sh:4937` says that two polls with the same hash and
no busy signature mean one of three states. The crewmate finished. The
crewmate waits. The crewmate is stuck.

### The rule for a stuck agent

The watcher has two rules.

The first rule is the pane staleness. The watcher hashes the pane on every
poll. It counts the polls that hold the same hash. The counter sits in
`bin/fm-watch.sh:4984-4985`. The rule fires when the count reaches 2 and the
busy state is not busy.

The second rule is the wedge timer. The watcher holds the time since the
pane became stale in the file `state/.stale-since-<key>`. The escalation
happens when that time reaches `STALE_ESCALATE_SECS`. The value is 240
seconds (`bin/fm-watch.sh:444`). The check is the function `wedge_timer_check`
in `bin/fm-watch.sh:2265`.

A busy pane has its own bound. The staleness rule does not apply to a busy
pane until its last turn ends. The bound is `BUSY_TURN_MAX_SECS` with the
value 3600 seconds (`bin/fm-watch.sh:459`).

The watcher also has a ceiling. The variable `FM_WEDGE_MAX_ESCALATIONS` holds
the number of escalations that the watcher publishes for one window. The
default is 0, which leaves the ceiling off (`bin/fm-watch.sh:1363`). When the
ceiling is on and the count reaches it, the watcher publishes one terminal
wake that names the state `PERMANENTLY-WEDGED`
(`bin/fm-watch.sh:2429`).

### The action after the verdict

The watcher never sends a key to a pane after a wedge verdict. The comment at
`bin/fm-watch.sh:454-455` reads that the verdict is for human inspection only.
The comment forbids an automatic stop, a signal, and a restart.

The watcher publishes a wake. The wake goes to a durable queue. The queue
lives in the file `state/.wake-queue`. The function `fm_wake_append` sits in
`bin/fm-wake-lib.sh:2809`.

The reason of the wake names the age and the count of the escalations. The
line `bin/fm-watch.sh:2410` reads: `reason="stale: $win (idle ${age}s,
possible wedge, escalation $n...)"`. A later escalation adds a marker that
asks for a deep inspection (`bin/fm-watch.sh:2412`).

The project firstmate reads the queue and wakes the person. The watcher
itself spends no token.

### The place of the watcher in the process

The watcher runs as a separate process of the home of the project
firstmate.
The project documents the arm in `bin/fm-watch-arm.sh`. The arm starts a
watcher cycle. It can also attach to a running cycle.

The watcher is one-shot. The document `docs/watcher-continuity.md:6` reads:
"The watcher remains intentionally one-shot: one actionable reason closes one
watcher cycle." A harness extension then starts the next arm. The table at
`docs/watcher-continuity.md:28` names the owner for omp. The owner is
`.omp/extensions/fm-primary-omp-watch.ts`.

## The other projects that poll

These projects poll. The author read the source of each project. The
line numbers come from the commit that the source names.

### The project claude-code-api-watchdog

The repository is <https://github.com/palios-taey/claude-code-api-watchdog>.
The license is Apache-2.0. The commit is `019762c`.

The poll interval is 30 seconds. The value comes from the variable
`CCW_INTERVAL` (`watchdog.py:576`). The loop sleeps that time at
`watchdog.py:568`.

The signals are the tmux pane, the existence of the tmux session, and the
process of the agent. The capture sits in `watchdog.py:161`. The session
check sits in `watchdog.py:171`. The process probe sits in
`watchdog.py:180`.

The probe uses `tmux list-panes` and `pstree`. It returns `True`, `False`, or
`None`. The value `None` means that the probe is unsure. An unsure probe
never becomes a dead agent.

The rule for a stuck agent has two parts.

- A transient API error must show up on 2 polls in a row. The constant is
  `CONFIRM_POLLS` with the value 2 (`watchdog.py:68`). The check sits at
  `watchdog.py:496`.
- The agent must have no process for 300 seconds. The constant is
  `DEAD_THRESHOLD` (`watchdog.py:57`). The check sits at `watchdog.py:455-456`.

The action after the verdict depends on the verdict.

- A transient error gets the text `Continue` in the pane. The function
  `_send_continue` sits at `watchdog.py:352`. The retry uses a backoff. The
  function `_handle_transient` sits at `watchdog.py:366`.
- A dead agent gets a restart. The restart needs the flag `--resume-cmd`.
  Without that flag the tool only escalates. The comment at
  `watchdog.py:72-75` calls this the fail-closed default. The function
  `_restart` sits at `watchdog.py:401`.
- The last step runs an external command. The function `_escalate` sits at
  `watchdog.py:426`.

### The project claude-session-watchdog

The repository is <https://github.com/zwyin/claude-session-watchdog>. The
license is MIT. The commit is `6cbdc32`.

The poll interval is 15 seconds. The value is `SAMPLE_INTERVAL`
(`scripts/watchdog.sh:48`). The loop sits at `scripts/watchdog.sh:685`.

The signals are the tmux pane, the transcript of Claude Code, the token
counter of the pane, and the process list.

- The pane hash normalises the timers before it hashes. The function
  `get_pane_hash` sits at `scripts/watchdog.sh:381`. The normalising rule
  replaces a timer with the text `TIMER`. A running timer then does not
  look like progress.
- The age of the last record of the transcript comes from
  `scripts/jsonl_age.py`.
- The token counter comes from `scripts/watchdog.sh:400`.
- The idle prompt check sits at `scripts/watchdog.sh:412`.

The rule for a stuck agent has two paths.

- Path A holds when the hash of the pane did not change. The check sits at
  `scripts/watchdog.sh:576-577`.
- Path B holds when the transcript is stale and the tokens do not become larger. The
  check sits at `scripts/watchdog.sh:578-579`.

The thresholds are `STUCK_THRESHOLD` with the value 600 seconds
(`scripts/watchdog.sh:49`), `INTERVENE_THRESHOLD` with the value 900 seconds
(`scripts/watchdog.sh:50`), and `JSONL_STALE_THRESHOLD` with the value 600
seconds (`scripts/watchdog.sh:54`).

The action after the verdict depends on the age of the verdict.

- At 600 seconds the tool sends a notification. It sends no key to the pane.
  The call sits at `scripts/watchdog.sh:598-608`.
- At 900 seconds the tool sends the key `Escape`, then the key `C-c`, then
  the text that asks the agent to continue. The function `intervene` sits at
  `scripts/watchdog.sh:436`. The keys sit at `scripts/watchdog.sh:440-447`.

### The project nudge

The repository is <https://github.com/silverstein/nudge>. The license is MIT.
The commit is `f4250c6`.

The poll interval is 180 seconds. The value sits in the plist of the daemon
at `scripts/com.nudge.daemon.plist:15-16`. The script `install.sh:144` uses
the cron rule `*/3 * * * *` on Linux.

The signal is the tmux pane only. The capture sits at `scripts/nudge.sh:285`.
The hash of the last 20 lines sits at `scripts/nudge.sh:354`. The state of
the agent sits at `scripts/nudge.sh:396-433`. The state names `working`,
`idle`, `ratelimited`, `asking`, `done`, or `blocked`.

The rule for a stuck agent has two parts.

- A loop means that the hash of the pane stayed the same for 3 cycles. The
  constant is `LOOP_THRESHOLD` (`scripts/nudge.sh:376`). The check sits at
  `scripts/nudge.sh:378-379`.
- An idle agent needs a nudge. The nudge needs 2 idle polls in a row. The
  marker file sits at `scripts/nudge.sh:477-489`.

The action after the verdict depends on the state.

- A loop gets no nudge. The log at `scripts/nudge.sh:494-497` reads that the
  tool does not nudge a stuck agent, because a loop can be real work.
- An idle agent gets the text `continue` in the pane. The send sits at
  `scripts/nudge.sh:478-480`. A cooldown of 20 nudges stops the repeated
  sends. The constant sits at `scripts/nudge.sh:263`.
- A done, a small, a blocked, or an asking agent stops the watch. The
  block sits at `scripts/nudge.sh:499-521`.

### The summary of the three projects

| Project | The poll interval | The main signal | The rule for a stuck agent | The action |
| --- | --- | --- | --- | --- |
| firstmate | 15 s | The pane hash and the busy state | The same hash on 2 polls, then 240 s of quiet | A wake for the owner |
| claude-code-api-watchdog | 30 s | The pane and the process | An error on 2 polls, or no process for 300 s | The text `Continue`, or a restart |
| claude-session-watchdog | 15 s | The pane hash, the transcript, the tokens | The same hash, or a stale transcript and no tokens, for 600 s | A notification, then the keys at 900 s |
| nudge | 180 s | The pane hash | The same hash for 3 cycles, or 2 idle polls | The text `continue`, or no action for a loop |

## The monitor of this repository

The monitor of this repository polls too. The file
`extensions/lib/monitor.ts` holds the monitor of an OMP worker. The file
`extensions/lib/agy-monitor.ts` holds the monitor of a worker of the
Antigravity CLI.

### The poll interval of the monitor

The monitor starts an interval. The value comes from `rt.config.pollMs`. The
default is 2000 milliseconds (`extensions/lib/config.ts:73`). The monitor
starts the interval at `extensions/lib/monitor.ts:232` and at
`extensions/lib/monitor.ts:233`.

The monitor of a native worker starts its own interval at
`extensions/lib/monitor.ts:333`.

### The signals that the monitor reads

The monitor reads these signals.

- The transcript of the worker. The function `observeTranscript` sits at
  `extensions/lib/monitor.ts:64`. It reads the newest session file. It
  compares the size of the file with the size that the job holds. A change of
  the size means activity.
- The report file of the worker. The function `readReports` sits at
  `extensions/lib/report-store.ts:42`. The reports live in the file
  `state/<run>.wezterm-worker-reports-<run>.jsonl` of the session directory.
- The ledger of the calls. The function `readCallLedger` sits at
  `extensions/lib/calls.ts:103`. The ledger names the open calls, the number
  of the turns, and the time of the last entry.
- The list of the panes. The function `paneState` sits at
  `extensions/lib/pane.ts:75`. The monitor reads the state of the pane of
  the worker.
- The ownership of the task. The function `monitorVerdict` decides if the
  monitor may end the worker (`extensions/lib/monitor.ts:129`).

The monitor reads no text of the pane of an OMP worker. The only pane signal
of the OMP monitor is the state of the pane. The function `shouldSettleGonePane`
sits at `extensions/lib/monitor-pane.ts:20`. It reports a worker only when
the pane is gone.

The monitor of a native worker reads the text of the pane. It reads it for
the trust dialog (`extensions/lib/startup-block.ts:194`). It reads it for the
permission box of the Antigravity CLI (`extensions/lib/agy-monitor.ts:129`).

### The rule for a stuck agent

The monitor uses the terms of the glossary.

The **instruction cycle** is "one stretch of worker work that starts at the
task instruction or a steering input" (`GLOSSARY.md:377-381`). The function
`cycleEnd` calculates the state of the cycle (`extensions/lib/cycle.ts:32`).

The monitor has two rules for a stuck agent.

- The **thinking stall**. The glossary reads: "An OMP worker cycle that
  remains in the thinking state for 600 seconds after its last transcript
  entry" (`GLOSSARY.md:501-502`). The constant is `CYCLE_THINKING_STALL_MS`
  with the value 600000 milliseconds (`extensions/lib/cycle-state.ts:64`). The
  rule sits in `extensions/lib/cycle-state.ts:66`.
- The missing report. A cycle that closes without a report gets an
  intervention. The rule sits in `extensions/lib/cycle-state.ts:84`. The
  cycle must hold for 30 seconds first. The constant is `CYCLE_SETTLE_MS`
  (`extensions/lib/cycle-state.ts:76`).

The **report reminder** is "the instruction that the extension sends into the
pane of a worker whose cycle ended without a report" (`GLOSSARY.md:505-506`).
The function `missingReportAction` calculates the action
(`extensions/lib/report-reminder.ts:38`). The order of the actions is
`wait`, then `nudge`, then `wait`, then `wake`.

The **execution condition** is "what the supervisor knows about the execution
of a worker" (`GLOSSARY.md:372-374`). The events of the monitor carry that
condition. The list of the conditions sits in `extensions/lib/events.ts:12-24`.

### The action after the verdict

The monitor never ends a worker because of a stuck rule.

- The thinking stall lifts one event for the owner. The event goes through
  the function `raiseEvent` (`extensions/lib/cycle-event.ts:45`). The event
  wakes the main session once. The function `wakeEvent` sits at
  `extensions/lib/event-wake.ts:166`.
- The missing report sends one reminder into the pane of the worker. The
  function `settleMissingReport` sits at
  `extensions/lib/report-reminder.ts:74`. The reminder names the report tool.
  The grace of the reminder is 120000 milliseconds
  (`extensions/lib/report-reminder.ts:26`). When the grace passes, the event
  `missing_report` wakes the owner.
- The owner decides. The monitor never stops a worker on a stuck rule. It
  stops a worker only on a deadline, on a pending stop, or on a gone pane
  (`extensions/lib/monitor.ts:139-141`).

### The place of the monitor in the process

The monitor runs inside the extension of the main session. It holds no
separate process. The runtime holds the interval of every worker in the map
`rt.monitors` (`extensions/lib/monitor.ts:232`).

The monitor holds the authority of the task. A monitor of another session
must not end the worker. The function `monitorVerdict` decides this
(`extensions/lib/monitor.ts:129`).

## The stuck cases that the monitor misses

The database of the runs holds 513 runs. The events of the runs hold these
counts per condition.

| The condition | The count |
| --- | --- |
| result | 331 |
| missing_report | 76 |
| permission_request | 57 |
| permission_box | 44 |
| execution_loss | 24 |
| thinking_stall | 19 |
| startup_blocked | 3 |
| rate_limited | 2 |

The table comes from the file `lifecycle.db` of the state directory. The
query is `select condition, count(*) from events group by condition`.

Two conditions of the documentation have no event at all. The condition
`needs_input` has no event. The condition `idle_after_working` has no event.
The next three cases explain each gap.

### The case of a call that never settles

The monitor reads the open calls of the transcript. An open call keeps the
cycle open. The function `cycleEnd` returns the kind `open`
(`extensions/lib/cycle.ts:35`). The decision then holds no condition
(`extensions/lib/report-decision.ts:64-66`). The thinking stall also fails,
because a thinking cycle holds no open call
(`extensions/lib/cycle-state.ts:67`).

So a worker whose tool call never returns lifts no event. Only the total
deadline ends it.

The evidence is the run `wz-mvjc3kxd-6`. The task was a scout task. The
transcript of the run is the file
`sessions/wz-mvjc3kxd-6/2026-10-22T09-24-03-747Z_01a162ec-ba23-7379-852d-967652745d18.jsonl`.
The ledger of that transcript holds two open calls of the tool `bash`. The
time of the last entry is `2026-10-22T09:43:55.277Z`.

The run failed with the error "Worker timed out after 1200s". The row of the
run in the database holds no event at all. The read of the run is a query on
the table `events` with the run id `wz-mvjc3kxd-6`.

The other projects of this research do find this case. firstmate reads the
process of the agent and reads the busy state of the harness. The watchdog
of Claude Code reads the same process and probes it with `pstree`
(`watchdog.py:180`).

### The case of a worker that waits for the owner

A worker can report that it needs a decision. The report tool accepts the
state `needs_input` (`extensions/worker-tools/report.ts:102`). The plan of
the project reads: "A needs_input report creates an actionable event but does
not complete or automatically close the worker"
(`docs/plans/recoverable-omp-supervision.md:240`).

The monitor does not lift that event. The function `decideFromReports`
returns the state `needs_input` as the state of the run
(`extensions/lib/report-decision.ts:43`). The function
`cycleInterventionCondition` then holds no condition, because the cycle
holds a report (`extensions/lib/cycle-state.ts:85`). The condition
`needs_input` exists in the list of the conditions
(`extensions/lib/events.ts:14`). No code lifts it.

The evidence is the run `wz-mx732zpo-4`. The worker is a worker of Claude
Code. The report file of the run is the file
`sessions/wz-mx732zpo-4/.wezterm-worker-reports-wz-mx732zpo-4.jsonl`. The
second line of that file holds the state `needs_input` and a text of the
field `needs`.

The run lifted 10 events of the condition `permission_request`. It lifted no
event of the condition `needs_input`. The run failed with the error "Worker
timed out after 3000s".

The second worker is the run `wz-mx76ynqg-5`. Its report file
`sessions/wz-mx76ynqg-5/.wezterm-worker-reports-wz-mx76ynqg-5.jsonl` holds
the state `needs_input` in its third line. The run lifted 19 events of the
condition `permission_request`. It lifted no event of the condition
`needs_input`. The main session cancelled the run after 2664 seconds.

firstmate handles the same case with a declared wait. A worker writes the
status line `paused:`. The watcher reads that line and defers the escalation
(`bin/fm-watch.sh:3396`, `bin/fm-watch.sh:3405`).

### The case of a worker that stops after a working report

The decision of the monitor has a condition for this case. The function
`decideFromReports` returns the condition `idle_after_working` when the
state of the last report is `working` and the cycle is closed
(`extensions/lib/report-decision.ts:77-79`).

The condition never becomes an event. The function
`cycleInterventionCondition` returns the condition only when the cycle holds
no report (`extensions/lib/cycle-state.ts:85`, `extensions/lib/cycle-state.ts:97`).
A working report means that the cycle holds a report. The result is no
condition.

The author checked this with a call of the function. The call with `hasReport`
set to `true` returned `null`. The call with `hasReport` set to `false`
returned `missing_report`.

The evidence is the run `wz-mw20b2gt-1`. The task of the run was the command
`sleep 240` in the shell. The report file of the run is the file
`sessions/wz-mw20b2gt-1/.wezterm-worker-reports-wz-mw20b2gt-1.jsonl`. Its
only line holds the state `working`. The transcript of the run is the file
`sessions/wz-mw20b2gt-1/2026-11-04T11-01-34-655Z_01a1a638-ad3f-71ca-b93e-ffaac6a23f30.jsonl`.
Its last assistant message ends its turn, so the cycle is closed.

The run lifted one event of the condition `execution_loss` when the main
session cancelled it after 122 seconds. It lifted no event of the condition
`idle_after_working`.

The second worker is the run `wz-mwdbyx4w-1`. The task of the run was an
audit of a git history. The last line of its report file
`sessions/wz-mwdbyx4w-1/.wezterm-worker-reports-wz-mwdbyx4w-1.jsonl` holds
the state `working`. The run lifted one event of the condition `result`. It
lifted no event of the condition `idle_after_working`.

The third worker is the run `wz-mvj1189e-3`. Its report file holds the state
`working` and the cycle of its transcript is closed. The run lifted no event
of the condition `idle_after_working`.

### The summary of the gaps

| The gap | The rule of the monitor | The rule of firstmate |
| --- | --- | --- |
| A call that never settles | No event | The process probe and the busy state |
| A worker that waits for the owner | No event | The declared wait of the status line |
| A worker that stops after a working report | No event | The pane hash and the wedge timer |

## The open design selection for a watcher

The research leaves these selections open.

### The signals

A watcher can read the signals that firstmate reads. The first signal is the
hash of the pane. The second signal is the busy state of the harness. The
third signal is the status line of the task. The fourth signal is the process
of the agent. The last signal is the age of the newest file of the worktree.

A watcher can also read the signals that this repository reads. The signals
are the transcript, the report file, the ledger of the calls, and the state of
the pane.

The choice is between the signals of a pane and the signals of a transcript. A
pane shows what the person sees. A transcript shows what the agent did. The
watchdog of Claude Code uses both (`scripts/watchdog.sh:381` and
`scripts/jsonl_age.py`).

The choice is open because the two signals fail in different ways. A pane can
churn without work. A transcript can stay quiet while the agent thinks.

A third choice is the process of the agent. firstmate reads it
(`bin/fm-agent-process-lib.sh:32`). The watchdog of Claude Code reads it with
`pstree` (`watchdog.py:180`). This repository reads no process of a worker.
The choice is open because a process probe needs a runtime of the pane.

### The interval

The intervals of the projects are 15 seconds, 30 seconds, 180 seconds and
2000 milliseconds. The interval of the monitor of this repository is the
shortest. The selection is open because a short interval costs a read of the
transcript on every tick. The report tick and the transcript tick both run on
every interval (`extensions/lib/monitor.ts:232-233`).

firstmate uses one interval for the detection and longer intervals for the
checks (`bin/fm-watch.sh:390-392`). The selection is open because one
interval for all work gives a slow check a slow poll.

### The stuck rules

The rules of the projects differ.

- The pane hash on 2 polls, then a quiet time of 240 seconds (firstmate).
- The pane hash for 600 seconds (claude-session-watchdog).
- The pane hash for 3 cycles (nudge).
- The cycle that ends without a report (this repository).

The choice is between a rule on the pane and a rule on the cycle. A rule on
the cycle needs no reading of a pane. A rule on the pane catches a worker
that hangs inside a tool call.

The choice is also between one rule and a ladder. firstmate counts the
escalations and adds the marker of a deep inspection
(`bin/fm-watch.sh:2412`). The choice is open because a ladder needs a
durable count per worker.

### The action after the verdict

The projects act in four ways.

- A wake for the owner (firstmate, and this repository).
- A reminder in the pane of the worker (this repository).
- A text that asks the agent to continue (nudge, claude-code-api-watchdog).
- The keys that stop the agent and a new instruction
  (claude-session-watchdog).

The choice is between the action on the worker and the action on the owner.
firstmate refuses every action on the worker after a wedge verdict
(`bin/fm-watch.sh:454-455`). The reminder of this repository does something on
the worker, but only for the missing report. The selection is open because a text
that asks the agent to continue can break a run that works.

The choice is also between one action and a ladder. claude-session-watchdog
sends a notification at 600 seconds and sends the keys at 900 seconds
(`scripts/watchdog.sh:598-608` and `scripts/watchdog.sh:610-616`). The
selection is open because a ladder needs a durable time per worker.

### The place of the watcher in the process

firstmate runs the watcher as a separate process. The harness extension
then starts the next arm (`docs/watcher-continuity.md:28`). The watcher spends no
token of the agent.

This repository runs the monitor inside the extension of the main session. The
monitor holds the authority of the task and ends the worker.

The choice is between a process of its own and the extension of the owner. A
process of its own survives a restart of the owner. The extension of the
owner holds the authority and the events. The choice is open because the
watcher of this repository must lift events that the owner can use.

A third place is a tool that the person calls. The tool `wezterm_worker_peek`
reads the pane of a worker (`extensions/worker-tools/peek.ts:30`). The choice
is open because a tool that the person calls gives no automatic detection.

## The sources

- The project firstmate. <https://github.com/kunchenguid/firstmate>. The
  commit that the research read is the default branch at the time of the
  research.
- The project claude-code-api-watchdog.
  <https://github.com/palios-taey/claude-code-api-watchdog>. The commit
  `019762c`.
- The project claude-session-watchdog.
  <https://github.com/zwyin/claude-session-watchdog>. The commit `6cbdc32`.
- The project nudge. <https://github.com/silverstein/nudge>. The commit
  `f4250c6`.
- The database of the runs of this machine. The file is
  `~/.omp/agent/wezterm-workers/lifecycle.db`.
- The sessions of the workers of this machine. The folder is
  `~/.omp/agent/wezterm-workers/sessions`.

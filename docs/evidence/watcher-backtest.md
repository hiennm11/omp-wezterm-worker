# The backtest of the watcher rules

> **Status: the verdicts of this document are superseded.** The backtest counts only
> the events that the monitor already raised. A worker that finishes without a report,
> or that waits at a dialog that no event names, leaves no row in the database. So the
> counts cannot show the failures that the owner met. The owner rejected the verdicts
> "drop `needs_input`" and "drop `loop`". The code kept `needs_input`. The code
> never built `loop`. Read `watcher-gaps.md` and `dialog-capture.md` for the evidence
> that the code follows. Keep this file for its counts and its method.

This document records what the watcher rules found in the recorded runs of the
OMP backend. The document answers one question. It names the rules that the
owner can trust.

The evidence comes from two inputs. The first input is the database
`C:/Users/Admin/.omp/agent/wezterm-workers/lifecycle.db`. The second input is
the folder `C:/Users/Admin/.omp/agent/wezterm-workers/sessions/`. The script
read the database with `node:sqlite` and the option `readOnly: true`. The
script did not write to either input.

## The runs of the population

The table `runs` holds 520 runs. The payload of a run names its backend. The
script kept the runs of the OMP backend. It kept 353 runs. It kept a run
whose payload holds no `backend` field or holds the field `omp`.

The folder of a run holds its transcript. The transcript is the newest
`.jsonl` file of the folder `session_dir` of the run. The script found a
transcript for 233 runs. The script found none for 120 runs. The folder of
those 120 runs no longer exists.

| Population of the OMP backend | Count |
|---|---|
| Runs of the OMP backend | 353 |
| Runs with a transcript | 233 |
| Runs without a transcript | 120 |
| Runs with a report file | 207 |
| Runs with the status `completed` | 271 |
| Runs with the status `cancelled` | 37 |
| Runs with the status `failed` | 44 |
| Runs with the status `running` | 1 |

The script replayed each transcript with `readCallLedger` of
`extensions/lib/calls.ts`. It used `cycleEnd` of `extensions/lib/cycle.ts`
and the constants of `extensions/lib/cycle-state.ts`. The script did not
change these files. The script walked the entries of a transcript in order.
At each entry, the script found the gap to the next entry and the kind of the
cycle. The kind was `open call`, `thinking` or `terminal`.

The script compared its own replay with `readCallLedger` on all 233
transcripts. The final kind matched on every transcript. The kind at 25
percent, 50 percent and 75 percent of every transcript matched too. The
count of mismatches was 0.

## The rules and the grading

The script counted the runs and the moments where each rule lifts an event.

| Rule | The condition of the rule |
|---|---|
| `thinking_stall` | The kind is `thinking` and the gap is 600 seconds or more. |
| `open_call_stall` | The kind is `open` and the gap is 600 seconds or more. |
| `needs_input` | The report file of the run holds the state `needs_input`. |
| `idle_after_working` | The last report of the run holds the state `working` and the cycle ends as `terminal`. |
| `no_progress` | The cycle holds 25 tool calls or more and no file change. |
| `loop` | Three tool calls in a row hold the same tool name and the same command text. |

A file change is a call of `edit`, `write` or `ast_edit`. The script counts
the calls of each segment of a transcript. A segment starts at a user
message and ends at the next user message. A segment is one cycle of the
worker.

The script graded each hit with the tables `runs`, `events` and
`event_handling`. A hit is useful when the run later ended as `failed` or
`cancelled`. A hit is useful when the owner handled an event of the run with
the disposition `follow_up`. A hit is noise when the run then completed and
the owner took no `follow_up` action.

The ratio of a rule is the count of the useful hits divided by the count of
all the hits of the rule.

## The result of every rule

| Rule | Hits | Runs | Useful | Noise | Ratio |
|---|---|---|---|---|---|
| `thinking_stall` | 29 | 26 | 15 | 14 | 0.52 |
| `open_call_stall` | 4 | 3 | 4 | 0 | 1.00 |
| `needs_input` | 10 | 10 | 1 | 9 | 0.10 |
| `idle_after_working` | 2 | 2 | 2 | 0 | 1.00 |
| `no_progress` | 139 | 50 | 64 | 75 | 0.46 |
| `loop` | 5 | 3 | 2 | 3 | 0.40 |

The count of `no_progress` holds the three thresholds of the next section. The
count of `loop` holds the three thresholds of the section after that.

The rule `thinking_stall` holds a stricter reading. The table
`event_handling` holds the disposition `follow_up` for the condition
`thinking_stall` on two runs. Under that stricter reading, the rule
`thinking_stall` has 9 useful hits and 20 noise hits. The ratio falls to
0.31.

The rules `open_call_stall`, `needs_input` and `idle_after_working` have no
event in the table `events`. A `follow_up` on another condition of the run
is the only owner action that the database holds for these rules.

The table `event_handling` holds 95 rows with the disposition `follow_up`.
Of these rows, 79 rows hold the condition `result`. The other 16 rows hold
another condition. The rows spread over 90 runs. Of these runs, 64 runs hold
the backend OMP.

## The thresholds of `no_progress`

The script tested three thresholds of the rule `no_progress`. The rule
counts a cycle that holds no file change.

| Threshold | Hits | Runs | Useful | Noise | Ratio |
|---|---|---|---|---|---|
| 15 calls | 58 | 50 | 28 | 30 | 0.48 |
| 25 calls | 43 | 43 | 19 | 24 | 0.44 |
| 40 calls | 38 | 38 | 17 | 21 | 0.45 |

The threshold of 15 calls has the best ratio. Its ratio is 0.48. The
threshold of 25 calls has the ratio 0.44. The threshold of 40 calls has the
ratio 0.45.

The threshold of 15 calls also finds the most useful runs. It finds 22 runs
with a useful hit. The threshold of 25 calls finds 19 such runs. The
threshold of 40 calls finds 17 such runs.

The rule counts the cycles of the whole transcript. The final cycle alone
holds 26 hits at the threshold of 15 calls. The count of the useful hits of
those 26 hits is 13. The ratio of that count is 0.50. [INFERENCE] The final
cycle alone gives a cleaner signal than the whole transcript.

## The thresholds of `loop`

The script tested three thresholds of the rule `loop`. The command text of a
call comes from the `command` field of its arguments. A call that names no
command uses the whole arguments of the call as its text.

| Threshold | Hits | Runs | Useful | Noise | Ratio |
|---|---|---|---|---|---|
| 3 calls | 3 | 3 | 1 | 2 | 0.33 |
| 4 calls | 2 | 2 | 1 | 1 | 0.50 |
| 5 calls | 0 | 0 | 0 | 0 | n/a |

The threshold of 4 calls has the best ratio. Its ratio is 0.50. The
threshold of 5 calls finds nothing at all.

The three runs of the rule hold only calls that wait for a result. The run
`wz-mwblbdbs-2` holds the tool `read` of the target `proc://bg_6`. The run
`wz-mwbp33yd-1` holds the tool `wait`. The run `wz-mx6xzipg-2` holds the tool
`wait`. A call of these tools names no command. Its text is the whole
arguments of the call.

The strict reading of the rule holds a different result. This reading
requires the command text of every call of the row. The strict reading
finds 0 hits at the threshold of 3 calls. It finds 0 hits at the threshold of
4 calls. It finds 0 hits at the threshold of 5 calls. [INFERENCE] No run of
the OMP backend repeats the same command three times in a row.

## The dialogs of the backends

The script counted the events of the conditions `permission_box`,
`permission_request` and `startup_blocked`. It read the time from the event
to its handling. The handling is the row of the table `event_handling`.

| Condition | Events | Backend | Handled | Nobody handled |
|---|---|---|---|---|
| `permission_box` | 47 | agy 47 | 47 | 0 |
| `permission_request` | 57 | claude 57 | 57 | 0 |
| `startup_blocked` | 3 | claude 1, agy 2 | 3 | 0 |

The condition `permission_box` holds 47 events. The backend of every event
is agy. The median time to the handling is 12.2 seconds. The longest time
to the handling is 930941 seconds. That is 258.6 hours. The shortest time is
4.1 seconds.

The condition `permission_request` holds 57 events. The backend of every
event is claude. The median time to the handling is 18.3 seconds. The
longest time to the handling is 1038149 seconds. That is 288.4 hours. The
shortest time is 9.3 seconds.

The condition `startup_blocked` holds 3 events. The backend claude holds 1
event. The backend agy holds 2 events. The median time to the handling is
20.0 seconds. The longest time to the handling is 42.0 seconds.

The longest times of the first two conditions come from a small number of
runs. The condition `permission_box` holds 5 events that waited more than
one day. All 5 events come from the run `wz-mx78lj2v-e`. The condition
`permission_request` holds 15 events that waited more than one day. These
events come from the runs `wz-mx4611lj-8` and `wz-mx79btq1-8`. The owner
discarded all 20 of these events.

Without these 20 events, the median time of `permission_box` is 11.4 seconds
and its longest time is 75.1 seconds. The median time of
`permission_request` is 13.8 seconds and its longest time is 134.1 seconds.
[INFERENCE] The owner clears the events of a run that no longer exists at
the end of its session. Such a clearing is not a response of the owner.

The database holds 15 events that nobody handled. The condition
`thinking_stall` holds 10 of them. The condition `result` holds 5 of them.
None of the three conditions of this section holds an event that nobody
handled.

## The recommendations

The table names one decision for each rule. The decision is one of three
choices. The choices are build it, build it with a changed threshold, or
drop it.

| Rule | Decision | Evidence |
|---|---|---|
| `thinking_stall` | Build it with a changed threshold | 29 hits on 26 runs. The ratio is 0.52. The stricter reading of the condition `thinking_stall` gives the ratio 0.31. The threshold of 900 seconds gives 14 hits with the ratio 0.43. The threshold of 1200 seconds gives 5 hits with the ratio 0.60. [INFERENCE] The owner acts on a long silence and ignores a short one. |
| `open_call_stall` | Build it | 4 hits on 3 runs. All 4 hits are useful. The ratio is 1.00. The rule holds no noise. |
| `needs_input` | Drop it | 10 hits on 10 runs. Only 1 hit is useful. The ratio is 0.10. The 9 noise hits come from runs that completed. [INFERENCE] The owner resolves the question of a worker in the pane and does not need an event. |
| `idle_after_working` | Build it | 2 hits on 2 runs. Both hits are useful. The ratio is 1.00. The count of hits is small. [INFERENCE] The rule never fired with noise in this population. |
| `no_progress` | Build it with a changed threshold | 58 hits on 50 runs at the threshold of 15 calls. The ratio is 0.48. The threshold of 25 calls gives the ratio 0.44. [INFERENCE] The rule holds many hits. A stricter rule gives fewer hits and a better ratio. |
| `loop` | Drop it | 5 hits on 3 runs. The ratio is 0.40. The threshold of 5 calls finds 0 hits. The strict reading finds 0 hits at every threshold. [INFERENCE] The workers of the OMP backend do not repeat a command. |

## The limits of the evidence

The population holds 120 runs of the OMP backend without a transcript. No
rule can fire on those runs. The count of the hits of this document is a
lower bound.

The script used the newest `.jsonl` file of the folder of a run. A run with
more than one transcript file keeps only the newest file. [INFERENCE] The
older files hold the earlier cycles of the run.

The script counted a gap of 600 seconds or more between two entries of a
transcript. It used the time of the end of the run for the last entry. That
gave 1 extra hit of the rule `thinking_stall` and 1 extra hit of the rule
`open_call_stall`. The extra hit of `thinking_stall` was noise. The extra hit
of `open_call_stall` was useful.

The rule `needs_input` fires on any line of the report file that holds the
state `needs_input`. Ten runs of the OMP backend hold such a line. The last
line of the report file of each of these ten runs holds another state. The
rule would therefore fire on a report that the worker has already answered.

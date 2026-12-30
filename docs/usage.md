# Usage

This file holds the parameters of a spawn and the tasks of a worker.

```
Use the wezterm_spawn_worker tool with:
  task: "Read src/parser.ts and list every exported function"
  cwd: "C:\\work\\myrepo"
  label: "parser-survey"
  tools: ["read","grep","glob"]
Then keep working; the result arrives on its own.
```

## Parameters

| Name | Type | Notes |
|---|---|---|
| `task` | string | Required. Self-contained instructions. The worker sees **only** this text. |
| `cwd` | string | Absolute path. Defaults to the calling session's cwd. |
| `label` | string | Human label; shown in the pane tab title. |
| `backend` | `"omp"` \| `"claude"` \| `"agy"` | The CLI that runs the worker. Defaults to `omp`. The extension never falls back to another backend. |
| `model` | string | Optional model selector, e.g. `omniroute/minimax/MiniMax-M3.1-Flash`. Omit for omp's default. The role aliases `smol`, `task` and `slow` select a model. These aliases apply to an OMP worker only. A Claude Code worker receives the value unchanged. |
| `tools` | string[] | Optional tool list, e.g. `["read","grep","glob"]`. Omit for the default set. An OMP worker only. A Claude Code worker and an `agy` worker refuse it. |
| `thinking` | string | Optional thinking level of OMP: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` or `auto`. Omit for the default level of OMP. An OMP worker only. An `agy` worker takes it as the flag `--effort` of the program, which accepts only `low`, `medium`, `high`, `xhigh` and `max`. A spawn parameter wins over the config file. |
| `advisor` | boolean | Optional. Set `true` to run the worker with the advisor runtime of OMP. The advisor reviews each turn of the worker and injects notes. An OMP worker only. A Claude Code worker and an `agy` worker refuse it. The default is off. |
| `bypassPermissions` | boolean | Optional. Set `true` to run an `agy` worker with the flag `--dangerously-skip-permissions`. The worker runs every tool call without a box. The worker must be isolated, so give the spawn the parameter `isolated`. An `agy` worker only. An OMP worker and a Claude Code worker refuse it. The default is off. |
| `askBeforeCommands` | boolean | Optional. Set `true` to give an `agy` worker the rule `permissions.ask: ["command(*)"]`. The program then shows a box for every shell command, and the orchestrator answers it. The worker needs no worktree of its own. It conflicts with `bypassPermissions`. An `agy` worker only. An OMP worker and a Claude Code worker refuse it. The default is off. |
| `placement` | `"tab"` \| `"split"` | `tab` opens a new tab in the workspace of the main session and is the default; `split` splits the pane of the main session. |
| `isolated` | boolean | Run in a dedicated `git worktree` so parallel workers never edit the same checkout. |
| `timeoutMs` | number | Deadline for this worker. Omit it: the configured `timeoutMs` applies. `0` means **no deadline**. A value here replaces the configured value for this worker only. |
| `closePaneOnFinish` | boolean | Close the worker's pane when it finishes. Defaults to the config value (`true`). Set `false` to leave the pane open for inspection. |
| `facts` | string[] | Optional keys of the promoted facts that the worker receives. The spawn writes their texts into the snapshot of the worker. The spawn refuses the whole call when a key does not exist, when a key is retracted, or when the texts hold more than 16000 characters. |

## Spawn presets

Put named presets in `wezterm-worker.json` under `presets`:

```json
{
  "presets": {
    "scout": { "model": "<your-model-id>", "tools": ["read", "grep", "glob"] },
    "plan": { "model": "<your-model-id>", "thinking": "high" },
    "task": { "model": "<your-model-id>", "isolated": true }
  }
}
```

The spawn call parameter wins over the preset. The preset wins over the global configuration. The global configuration wins over the default.
A preset accepts the field `advisor`. Set it to `true` to give every worker of the preset the advisor runtime of OMP.
A preset accepts the field `askBeforeCommands`. Set it to `true` to give every worker of the preset the rule `ask` for shell commands. The preset must not also set `bypassPermissions`.
A preset accepts the field `bypassPermissions`. Set it to `true` to give every worker of the preset the permission bypass of the Antigravity CLI. The worker of such a preset must be isolated.
An OMP worker with a non-empty restricted tool list always gets `wezterm_worker_report`, `wezterm_worker_note_to_main` and `wezterm_worker_notes_from_main` when the list omits them. A resume applies the same rule.

## The Claude Code backend

A spawn that names `backend: "claude"` runs a real interactive Claude Code
session in the pane. The session loads a session-scoped mod that carries the
report tool and the command bridge.

| Rule | Behavior |
|---|---|
| The pane runtime | The backend starts on Herdr and on WezTerm. The pane calls of the Claude session go through the runtime of the job. |
| The reporting contract | The launch writes the contract into the session directory and passes the path with `--append-system-prompt-file`. The text never reaches the argv of the pane, because Herdr refuses an argument with a line break. |
| The configuration of the user | The session keeps the settings, the credentials, the MCP servers and the permission rules of the user. The extension never changes a global setting. |
| The model | An omitted model uses the default of Claude Code. A named model is passed through unchanged. |
| The tool list | A spawn with `tools` and a native backend is refused before the launch. |
| The thinking level | A spawn with `thinking` and a native backend is refused before the launch. A native worker uses the thinking level of its own CLI. |
| The advisor | A spawn with `advisor: true` and a native backend is refused before the launch. A native worker has no advisor runtime of OMP. |
| The deadline | A native worker takes the `timeoutMs` and the `closePaneOnFinish` of its spawn, the same way an OMP worker does. |
| The report | The mod binds the report to the run id and to the native turn id. It saves each report before it posts to the bridge. A report of an earlier turn cannot finish newer work. |
| The steering | A steering instruction goes through the bridge. The native session queues it, and a running tool is not interrupted. |
| The permission | A permission request raises `permission_request` only after the request stays open for 30 seconds. The event holds the tool name and the command or the first question of `AskUserQuestion`, limited to 500 characters. A steering instruction is refused while the request is open. The wake tells the owner whether a person must answer in the pane or whether `wezterm_worker_answer_permission` applies, and states that `wezterm_worker_ack` does not answer the box. The settlement of the call resolves the event. See [ADR 0067](adr/0067-an-open-permission-request-wakes-the-owner-after-a-delay.md). |

| The events | The status tool lists the events that wait for the owner. The owner acknowledges each one with its event id. When a pending event holds no delivery attempt in the state `sent`, the status output adds the line `wake: not delivered` under that event. The conditions are `result`, `needs_input`, `missing_report`, `thinking_stall`, `open_call_stall`, `idle_after_working`, `execution_loss`, `unresolved_launch`, `unknown_outcome`, `permission_request`, `startup_blocked`, `dialog_stall`, `rate_limited` and `completion_blocked`. Every backend raises `completion_blocked` after 120 seconds when a `completed` report stays blocked by an open row or open turn, except while a Claude permission request is open. An OMP worker raises `thinking_stall` after 600 seconds without a transcript entry while the model thinks. Every backend raises `open_call_stall` after 600 seconds without progress while a call is open. Every backend raises `needs_input` at once and `idle_after_working` after a closed cycle settles. An OMP or Claude worker on Herdr raises `dialog_stall` after 60 seconds without activity when Herdr reports `blocked`, or for Claude when Herdr reports `idle` with the question-box footer, except while a Claude permission request is open; the rule never sends a key and resolves on new activity. `execution_loss` wakes the main session and names the lost calls for an unexpected stop of a started run. Expected stops (cancel or deadline) report any lost calls in the cancel reply or failed delivery without creating `execution_loss`. |
| The startup | The extension answers allowed folder-trust and add-directory dialogs automatically on spawn and resume (Claude Code saves accepted trust permanently in `~/.claude.json`). When the folder or dialog is refused, the worker keeps its pane and raises `startup_blocked` for the person. See [ADR 0058](adr/0058-the-extension-answers-the-startup-dialogs-of-a-native-worker.md). |
| The rate limit | A Claude or Antigravity CLI worker that hits the usage limit of its account raises `rate_limited`. The run stays `running`. The status names the time of the reset. The owner cancels the worker or the owner waits. |
| The mod validation | The extension refuses a Claude spawn when the installed Claude Code rejects the session mod or cannot validate it. This check adds about 1.5 seconds. |
| The usage | The native CLI reports the usage of a turn when the turn ends. A run waits for the end of its turn, so the measured counts survive the end of the run. The usage of a request adds the native workers to the OMP ones. |
| The activity | A native worker writes no OMP transcript. Its activity comes from the native observations, so the idle deadline never stops a worker that is still working. |
| The resume | A resume reuses the native session id. The worker comes back with its history and a new run id. |
| The stop | The stop closes the pane of the worker only, and it confirms that the pane is gone. |

The next owner reads the saved Claude report when it restores a released run.
The report remains bound to its original run.

## The Antigravity CLI backend

The rules of the third backend are in [backends.md](backends.md).

When an Antigravity CLI worker reports `completed` for the current cycle, an
orphan foreground row (`agy.pretooluse`) does not block completion if a later
settled foreground call of the same run supersedes it. An unsettled background
row (`agy.stop`) and a foreground row with no later settled call still block
completion. See [ADR 0043](adr/0043-superseded-orphan-foreground-row-does-not-block-agy-completion.md).

## The removed Codex backend

The Codex backend was removed. A spawn that names `backend: "codex"` is
refused, and the reply names the known backends. A run that the database
still holds with the backend `codex` loads as history, and every tool that
gets it replies that the Codex backend was removed. See
[ADR 0026](adr/0026-the-codex-backend-is-removed.md).

## Long tasks

A worker runs for as long as it needs, until its deadline. The deadline is a
**total** limit, not a per-poll limit. The extension never stops a worker that
keeps making progress in the middle of a task.

- `timeoutMs: 0` on the spawn call removes the deadline entirely.
- The configured default is 30 minutes (`timeoutMs` in the config file).
- Do not set `timeoutMs` on a spawn call for a normal task. The configured value applies.
- `idleTimeoutMs` (config file, default `0` = disabled) is a separate safety
  net: it fails a worker that produced no transcript activity for that long.
  A worker that thinks or waits for a slow tool still writes to its
  transcript, so this only fires on a genuinely stuck worker.

The main agent never blocks on a worker. It can keep working for hours while
the worker runs. The main session receives the result when the worker finishes.

Each completed or failed worker result has one actionable result event. A completed result delivery includes this line before `This request so far`:

```text
Event id: <id>. Acknowledge it with wezterm_worker_ack after you read the result.
```

The delivery wakes the main session. The result event itself is silent. Call `wezterm_worker_ack` with the event id after you read the result. Cleanup refuses while the event remains unhandled, so reading the result alone does not release the transcript or worktree.

## Expiring stale events

The owner closes no-action events after the event reaches the configured age. The expiry clock starts at the later of event creation and run end. The default limit is 24 hours. Set `eventExpiryMs` in the config file to change the limit. Set it to `0` to disable expiry. Only the current owner closes events when it loads the task. Results and events that need a decision stay pending. The system records `expired`, not `accepted`, and it does not delete the event.

## Steering a running worker

`wezterm_worker_steer` sends text into a running worker's composer and
submits it. The worker sees the same text as if the user typed it:

```
wezterm_worker_steer(workerId: "wz-...", message: "Stop surveying and focus on the parser only")
```

The worker receives it as a follow-up user message and continues from its
current state. Steering does not cancel the worker. It does not remove the
result. The main session still receives the final answer automatically.

The tool reports that fact when you steer a worker that finished already.
The tool does not send text into a dead pane.

**A steer call sends the instruction once.** The tool writes the text into
the pane and then reads the worker's transcript. The tool reports a
confirmed delivery only when the transcript records the requested text.
Any other growth of the transcript is not a confirmation. The tool reports a
delivery that the transcript does not confirm as unconfirmed. The tool never
sends the instruction a second time. A second copy of the same
instruction would reach the worker as a second instruction.

Implementation note: `herdr agent prompt` sends the text and the Enter key
in one call, so steering needs no key handling. A steering message that arrives
while the worker runs a turn waits in the queue of the worker. It does not
interrupt the turn.

## Watching a worker

`wezterm_worker_status` reports, for each worker:

| Field | Meaning |
|---|---|
| `elapsed` | Wall-clock time since the worker started, plus the deadline it will hit. |
| `idle` | Time since the worker last wrote to its transcript. A worker that is thinking or waiting on a slow tool still writes, so a growing `idle` means it is stuck. |
| `running` | The tool the worker is inside right now, when there is one. |
| `turns` | How many assistant turns the worker has taken. |
| `changes` | How many tool calls of the worker changed a file. The line counts the calls of `edit`, `write` and `ast_edit`. It does not count a file that the worker writes with the `bash` tool, so a worker that changes files only with `bash` shows `0 edit call(s)`. Read the `git status` of the worker for the real change. Only an OMP worker shows the line. A worker whose transcript cannot be read shows no line. When a running OMP worker has 0 edit calls after 10 minutes, the line adds a warning. Read its transcript, and note that a research task can be normal. A restored run shows no warning. |
| `steers` | How many steering messages this worker took. An OMP worker counts only the instructions that its transcript confirmed. |
| `tokens` | The tokens this worker used, summed from every transcript under its session folder. A value the transcript does not hold is `unknown`, never an estimate. When the worker ran with an advisor, the line ends its group with `advisor N`. That count is part of the total. It comes from the file `__advisor*.jsonl`. |
| `stop` | Shown only while a stop waits for confirmation: why the pane is not confirmed gone. Call `wezterm_worker_cancel` again to retry. |

The status tool also reports the usage of the current request. That total
covers the workers only. The tool does not count the main session.

A list without a worker id shows three groups. The first group holds every
active worker. The second group holds every worker with an event that waits
for you. The third group holds the 10 newest workers that ended. Each group
keeps the newest worker first. The other workers stay hidden, and the reply
names their count. A call with a worker id shows that one worker, even when
the worker is old.

`wezterm_worker_peek` shows the last lines rendered in the worker's pane. It
is a debug aid for a worker that looks stuck. The transcript remains the only
source of truth for the result.

The monitor reads the pane list for every active worker that has a pane id.
The pane list must confirm that the pane is gone. Then the monitor settles the
worker and frees its capacity slot. An unreadable pane list does not settle the
worker.

The status tool adds a supervision line to the row of an active worker. The
line `NOT SUPERVISED` means that this process owns the task and no monitor
watches it. The line `read-only here` means that another session or another
process holds the ownership row. That owner can be alive or gone, because the
process table cannot see the sessions of the other processes. A closed
session can leave a live process behind. Close that process, or restart OMP,
to free the task.

The line `read-only here` also names the answer of the lease of the session
and the process that owns the task. The answer is `true`, `false` or `null`.
The answer does not prove that the old owner is alive, because the new process
holds the lease itself after its first write to the session.

## The target branch of the prune

`wezterm_worker_prune` removes the worktree and the branch of an old worker
whose every patch the target branch already holds. The target branch is the
parameter `into`. Without that parameter, the tool names the target branch in
two steps:

1. The tool reads the ref `refs/remotes/origin/HEAD` of the repository of the
   worker. A repository that holds that ref has the target branch at once.
2. A repository without that ref asks the remote with the command
   `git ls-remote --symref origin HEAD`. The tool uses the branch that the
   remote names, in the form `origin/main`.

A repository that neither source names keeps its workers. The report says
"the repository has no default branch. Pass into to name the branch that must
hold the work." Pass `into` to name the branch yourself.

The lookup only names the target branch. The tool prunes a worker only when
every patch of its branch is in that branch. The command `git cherry` makes
that decision. See [ADR 0031](adr/0031-prune-removes-the-work-that-is-already-merged.md) and [ADR 0045](adr/0045-the-prune-finds-the-default-branch-of-a-repository-that-has-no-origin-head.md).

## The transcript of a cleanup

`wezterm_worker_cleanup` removes the worktree of a worker and then its
transcript directory. The transcript goes only when no worktree of that
worker remains.

The cleanup keeps a worktree in these cases:

- the pane of the worker is open, so the pane holds the directory
- the pane list cannot be read, so the pane of the worker may hold the
  directory
- the worktree holds uncommitted changes or untracked files, and the caller
  passes no `force`

A cleanup that keeps the worktree keeps the transcript directory too. The
note `transcript directory kept` says so. The work and the transcript that
explains it stay together.

The dry run of `wezterm_worker_prune` reports the same decision as a real
run. A worker that a real run keeps shows as kept in the dry run. See
[ADR 0046](adr/0046-the-cleanup-removes-the-transcript-only-when-no-worktree-remains.md).

## Cancelling a worker without a runtime

A run kept from before [ADR 0027](adr/0027-two-pane-runtimes.md) has no `runtime` field. The extension cannot read or close its pane, and it never guesses Herdr.

`wezterm_worker_cancel` refuses such a run when `evidenceNote` is absent. Pass `evidenceNote` to record an owner attestation that the worker stopped:

```
wezterm_worker_cancel(workerId: "wz-...", evidenceNote: "Checked processes; no process holds the session directory.")
```

The run ends as `cancelled`, keeps the note in its error reason, and marks the stop as unconfirmed. The monitor stops retrying the run. The extension closes no pane and keeps the worktree and branch on disk. A run with a known runtime ignores `evidenceNote` and keeps the rule of [ADR 0006](adr/0006-stopped-means-confirmed.md). See [ADR 0042](adr/0042-cancel-a-run-without-a-runtime-with-owner-attestation.md).

## A restart of OMP

A session that closes gives back the tasks that it still supervises. The
ownership rows of its running workers move to the released phase, and the
worker keeps running. The next process of the same session takes the task
over through the released row and delivers the result of the worker. The
result of a worker that ended before the close is never delivered twice.

A closing session waits at most 1000 ms for the external actions that already
started. The names of the actions that did not settle reach the log. See
[ADR 0019](adr/0019-a-closing-session-releases-its-running-tasks.md).

## Saving run rows

A session writes a run row in `lifecycle.db` only when this session changed the
run since it loaded the run or wrote it last. A finished run that this session
did not change stays as the database holds it, so a database repair survives
later writes for other runs. Local changes to a finished run (such as
`paneClosed` or `worktreeDirty`) and progress on a running run still reach the
database. See
[ADR 0044](adr/0044-a-session-writes-only-a-run-that-it-changed.md).

## The communication check

In `enforce` mode, the communication check refuses a spawn, steer or resume
text that scores below the minimum score. After the score and minimum score,
the refusal adds one line before any findings. That line tells the writer to
put each command, path, branch and identifier in backticks and keep its text.
A refusal without findings also holds that line. See
[configuration.md](configuration.md) for the modes and settings of the check.

## Session retention

Run `npm run retention` to inspect or remove old session directories under `<stateDir>/sessions`:

```
npm run retention -- --older-than-days 30
npm run retention -- --older-than-days 30 --apply
```

Pass `--state-dir <path>` to target a specific state directory. Without `--apply`, the command opens `lifecycle.db` read-only and changes nothing. With `--apply`, it re-checks every rule before each removal, keeps every database row, and never removes a worktree or a branch.

A removed transcript cannot be resumed and cannot be searched. See [ADR 0065](adr/0065-old-session-directories-go-by-hand.md).
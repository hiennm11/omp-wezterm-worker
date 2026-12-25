# Concurrency safety

This file holds the rules that keep the workers of one session safe.

## Subagents of the main session

OMP loads this extension again for every subagent of a session. The second
load runs in the same process, and the runtime lives at module scope, so the
two sessions share it. The main session sets `sendToMainSession` in its
`session_start` handler after the subagent guard. A subagent never sets this
shared channel.

A subagent must not take the authority of the main session. The handler of
`session_start` reads the agent of the session. A subagent returns at once:
it binds no session, recovers nothing, attaches no monitor and replays no
event. The handler of `session_shutdown` does the same, so the end of a
subagent never stops the monitors of the main session and never closes its
database. The tools stay registered, so a subagent still sees them.

The `session_start` handler writes one line to the log. The line names the
kind of the agent, the id of the agent and the session id:

```text
[wezterm-worker] session_start: kind=sub id=sub-1 session=...
```

A host without the field runs an older OMP. The extension treats a missing
agent as the main agent, so it keeps working there.

A subagent that calls `wezterm_spawn_worker` does not bind its session. The
worker belongs to the main session, and the main monitor keeps authority.
Result deliveries and event wakes use the shared channel of the main session.

A subagent can read worker status, pane text and results. It can start a
worker, but it cannot steer, cancel, acknowledge, release, take over, resolve,
clean up or resume a worker. Each control tool refuses before reading worker
state or accessing a pane. The refusal does not change state. See
`docs/adr/0014-a-subagent-does-not-take-the-authority-of-the-main-session.md`.

## Two workers in one checkout

Two workers that edit the same checkout are a real risk. Two options:

- **`isolated: true`** — the worker gets its own `git worktree`
  (`omp/worker/<jobId>` branch) under `stateDir/worktrees/`. You need a git repo.
  The worktree **survives the worker**: the extension does not remove it when
  the worker finishes, when the user cancels it, or when it times out. See
  "Isolated worktrees" below.
- **Limit the worker tools** — pass `tools: ["read","grep","glob"]` so the worker
  cannot write at all. Use this for survey and analysis work.

The default of `maxActiveWorkers` is `3`, so the extension refuses a fourth
worker while three are active. Use `isolated: true` for the workers that write,
so that parallel workers never edit the same checkout.

Parallel launches across tabs or within one session reserve their slot in the
`launch_reservations` table inside one SQLite write transaction. Each launch
deletes its reservation in a `finally` block when the launch starts or fails.
A reservation from a dead process does not count and is removed at the next
launch. See `docs/adr/0064-a-launch-reserves-its-slot-in-the-database.md`.

`task.isolation.enabled` in OMP's own config controls the **native** `task`
subagents only. It has no effect on these workers.

## Isolated worktrees

A worker that commits, edits or creates files produced work. The extension
keeps that work. The extension never removes a worktree on its own.

| Moment | What happens to the worktree |
|---|---|
| Worker finishes, is cancelled, or times out | Kept. The branch `omp/worker/<jobId>` and the checkout both survive. |
| `wezterm_worker_cleanup` without `force` | Kept when the checkout has uncommitted changes or untracked files. The changed paths are listed. |
| `wezterm_worker_cleanup` with `force: true` | Removed. The branch is **kept**, so commits the worker made survive. |
| `wezterm_worker_prune` with `dryRun: false` | Removed when every patch of the branch is already in the target branch. The branch is **deleted** too. |

Cleanup checks the checkout with `git status --porcelain` before removing
anything. The tool reports a worktree with changes and does not delete it. The
changes are the worker's output. Pass `force: true` only when you plan to
discard them.

On Windows a process can hold the empty directory after git removed the files.
The MCP servers of the OMP daemon start in the working directory of the worker
and live for about 16 seconds after the pane closes. The removal then waits up
to 30 seconds for that directory. It removes only a directory that is empty and
that git no longer lists as a worktree. A directory that still holds a file is
never removed. A directory that stays held is reported as `worktree NOT removed`
and the path stays. See `docs/adr/0036-the-removal-of-a-worktree-waits-for-its-empty-directory.md`.

The cleanup never deletes the branch. Remove it yourself with
`git branch -d omp/worker/<jobId>` once you merge its content or no longer
need it.

## The prune

The tool `wezterm_worker_prune` removes the old worktrees and the old
branches whose work the target branch already holds. It runs the same path as
`wezterm_worker_cleanup`, so the same gates apply.

The default is a dry run. The tool changes nothing and lists every worker
that needs a decision, with the reason it keeps it or the reason it would
remove it. A worker that holds no worktree, and a worker whose worktree is
gone from the disk and that holds no branch, are not on the list. The report
counts these workers in one summary line. Pass `dryRun: false` to act.

The check of the work uses `git cherry <into> <branch>`, not the sha of the
commit. A rebase merge changes the sha of every commit, so a check of the sha
would keep merged work and could delete unmerged work. A line that starts with
`+` means that the patch is not in the target branch, and the worker keeps
its worktree and its branch.

The target branch is the parameter `into`. The default is the default branch
of the repository of the worker, which is the target of
`refs/remotes/origin/HEAD`. A repository without that ref keeps its workers.

The prune never forces. A worker with uncommitted changes, with an untracked
file or with a stash keeps its worktree and its branch. A worker whose
worktree is gone from the disk is also kept, and the reason names the
worktree. The branch is deleted with `git branch -D`, because a rebase merge
leaves the branch unmerged for `git branch -d`. See
`docs/adr/0031-prune-removes-the-work-that-is-already-merged.md`.

## Database lock safety

Two or more OMP sessions share one SQLite file (`lifecycle.db`).
Each connection sets `PRAGMA busy_timeout = 1000` so short writes wait up to 1 second.
One lock error starts a 5000 ms pause for that session.
That rule covers a poll, a monitor action, a write step, an event wake, and an unmonitored run end.
During the pause, a new write step, a new delivery, or a new event wake queues without a database call.

Idempotent write functions read first before they open a write transaction.
If no row must change, the function returns without a write lock.
Inside the transaction, the function checks the row again so a second process cannot overwrite or duplicate it.
The Claude Code monitor removes each resolved call from its waiting map only after the database step succeeds.
A poll without new data opens no write transaction and does not wait for a lock.

The end of a run commits the status, the result event, and the run row in one transaction.
If that transaction hits a lock on a monitored run, memory rolls back and the pane stays open.
A later poll tries again after the pause.
A run without a monitor keeps its final status in memory and queues its database write for retry.

After a run commits and its monitor stops, later steps run through a named retry map.
Those steps are group release, ledger close, final persist, result delivery, and event wake.
A retry round runs every 5000 ms and ignores the pause.
The round stops at its first lock error and keeps the other steps in order.
A waiting event wake reads the event, its handling, its result delivery, and its owner again before it sends.
A lock after a send retries only `markSent` and never sends the result or event wake again in that session.
At `session_shutdown`, the extension flushes only database steps and stops at its first lock error.
Shutdown never calls `sendToMainSession` for a delivery or event wake that did not start.
The next start replays that delivery or event wake.
See `docs/adr/0059-a-locked-database-delays-the-end-of-a-run.md`.

Opening `lifecycle.db` reads `sqlite_master` first and takes no write lock when the schema is complete.
If the database cannot open at extension load, the extension still registers all tools.
Tools that read the registry retry the load and report the database file path on failure.
At `session_start`, `session_switch`, and `session_branch`, each recovery step and each worker attachment runs separately.
A non-lock error logs and does not stop later steps.
A lock error stops the current pass after one lock wait and retries every 5000 ms until complete, switched, or shut down.
Native re-attachment never stops a worker on a lock error and leaves no bridge or run state when it fails.
Task release moves a row to `released` in one transaction so a lock never leaves a row at `releasing`.
At a switch, locked releases queue in `write-retry.ts` pinned to the old session and generation.
At `session_shutdown`, the first lock error skips later database writes, ignores any old poll pause, stops every monitor and timer, and closes the database.
See `docs/adr/0060-the-recovery-of-a-session-survives-a-locked-database.md`.
# The cleanup removes the transcript only when no worktree remains

Status: accepted. The owner approved this design on 2026-12-07.

## Context

The cleanup of a worker removed the transcript directory of that worker even
when it kept the worktree of that worker. The worker then held work without
the transcript that explains the work. ADR 0001 names the transcript as the
result source.

Measured on 2026-12-07 with `wezterm_worker_prune` (`dryRun: false`) on six
runs of `D:\repos\vibetunes` (`wz-mw5sr6oa-b`, `wz-mw5vgk6d-h`, `wz-mw5vgk6z-i`,
`wz-mw5w1ino-j`, `wz-mw5wpw86-k` and `wz-mw5x2hh7-l`):

- The tool printed "worktree kept: the pane list cannot be read, so pane N
  may still hold the directory". It also printed "transcript directory
  removed" in the same line.
- The six worktrees stayed on disk. Their six `sessions/` directories were
  gone.
- The dry run of the same call said "would remove". It did not call
  `paneState`, so it could not see the refusal.

The cause in the code, `extensions/lib/cleanup-action.ts`:

- `releaseWorktree` kept the worktree when the pane was present, when the
  pane state was unknown, when the worktree held uncommitted changes without
  `force`, and when `git worktree remove` failed.
- `cleanupJob` called `rmSync(job.sessionDir)` after `releaseWorktree` for
  every outcome.

A run without a runtime was not the only case. A run with a runtime got the
same result when the Herdr pane list failed. Only 2 of 71 runs without a
runtime still had a worktree on disk, and both held uncommitted changes. A
rule for old runs only had no use left.

## The decision

This ADR refines ADR 0002 and ADR 0036. It changes the order of the cleanup.

### The order of the cleanup

The cleanup releases the worktree of the worker first. The cleanup removes
the transcript directory of the worker only when no worktree of that worker
remains.

A worktree remains in these cases:

- the pane of the worker is present
- the state of the pane of the worker is unknown, because the pane list
  cannot be read
- the worktree holds uncommitted changes or untracked files, and the caller
  does not force the removal
- `git worktree remove` fails

A worker that never had a worktree holds no worktree, so its transcript goes
as before. A worker whose worktree is gone from the disk holds no worktree,
so its transcript goes as before.

### The notes name the kept transcript

The cleanup adds the note `transcript directory kept: the worktree <path>
stays, so <path> stays` when it keeps the transcript directory. The user sees
why the directory is still there.

### The dry run agrees with the real run

The dry run of `wezterm_worker_prune` reports the same decision as the real
run. A worker that the real run keeps shows as kept in the dry run.

The function `worktreeKeptByPane` in `extensions/lib/cleanup-action.ts` reads
the pane of the worker. The cleanup and the dry run of the prune both call
that function. The cleanup code stays in one place.

The dry run still names the reason of the refusal. The reason names the pane
of the worker.

### What does not change

This ADR does not change `paneState`. It does not change the handling of a
run without a runtime. It does not change the rule of `git cherry`.

## Consequences

A cleanup that keeps a worktree keeps the transcript directory too. The
transcript of that worker stays readable, so the user can read what the
worker did.

A cleanup that removes the worktree removes the transcript directory as
before. The cost of ADR 0002 and ADR 0031 stays the same: a worktree and its
transcript collect under the state directory.

The dry run of the prune no longer promises a removal that the real run
refuses. The two runs name the same workers.

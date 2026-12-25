# Old session directories go by hand

Status: accepted.

## Context

Worker session directories collect under `<stateDir>/sessions` over time.
A measurement on one state directory showed 543 directories with 223 MB.
Of those directories, 105 were older than 30 days with 54 MB.
The lifecycle database `lifecycle.db` held 16.4 MB.

Automatic deletion inside the extension risks deleting a transcript that the user still needs.
Removing rows from `lifecycle.db` would also break run history, audit trails, and event references.

## Decision

1. **Remove old session directories only by hand.**
   - The user runs `npm run retention`.
   - The command accepts `--state-dir`, `--older-than-days` (default `30`), and `--apply`.
   - Without `--apply`, the command opens `lifecycle.db` read-only and changes nothing.
   - The command lists each session directory with its run ids, its age, its size, and the decision, and prints the total size at the end.

2. **Decide per session directory and keep anything still needed.**
   - A resume shares the session directory of its source run, so the command decides for the whole directory.
   - The command keeps a directory when any run in it is not `completed`, `failed`, or `cancelled`.
   - The command keeps a directory when any run has no end time or ended less than the age limit ago.
   - The command keeps a directory when any run has a pending actionable event or a pending stop intent.
   - The command keeps a directory when any run still has a worktree path that exists on disk.
   - The command keeps a directory when its resource group has a holder, has the state `unknown`, or is in disposal.
   - The command keeps a directory when any run belongs to the removed backend and its state cannot be read.
   - A directory without a run in the database stays and appears as `unknown`.

3. **Guard every deletion in `--apply` mode.**
   - Directly before each removal, the command reads the database again and checks every condition again.
   - The command marks the resource group with `markDisposing` before the removal and clears it after, so a resume in another process refuses the group.
   - The command deletes only a direct child of `<stateDir>/sessions`. It refuses a link, a junction, or a path outside that folder.
   - A failed removal leaves the group in disposal for a later repair, continues to the next directory, and exits with code `1`.

4. **Keep every database row, worktree, and branch.**
   - The database is small (16.4 MB) compared to the session files (223 MB).
   - Keeping every row preserves run history, event records, and ownership records without schema changes.
   - Worktrees and branches follow ADR 0002 and ADR 0031. The retention command never removes a worktree or a branch.

## Consequences

- The user reclaims disk space from old transcripts on demand after a dry run.
- A removed transcript cannot be resumed and cannot be searched.
- Every run row in `lifecycle.db` remains readable in history.

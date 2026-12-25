# Old session directories go by hand

Status: accepted.

## Context

Worker session directories collect under `<stateDir>/sessions` over time.
A measurement on one state directory showed 223 directories with 543 MB.
Of those directories, 54 had an age over 30 days with 105 MB.
The lifecycle database `lifecycle.db` held 16.4 MB.

Automatic removal inside the extension risks losing a transcript that the user still needs.
Removing rows from `lifecycle.db` breaks run history, audit trails, and event links.

## Decision

1. **Remove old session directories only by hand.**
   - The user runs `npm run retention`.
   - The command accepts `--state-dir`, `--older-than-days` (default `30`), and `--apply`.
   - Without `--apply`, the command opens `lifecycle.db` read-only and changes nothing.
   - The command lists each session directory with its run ids, its age, its size, and the decision. It prints the total size at the end.

2. **Decide per session directory and keep anything still needed.**
   - A resume shares the session directory of its source run. The command decides for the whole directory.
   - The command keeps a directory when any run in it is not `completed`, `failed`, or `cancelled`.
   - The command keeps a directory when any run has no end time or ended less than the age limit ago.
   - The command keeps a directory when any run has a pending actionable event or a pending stop intent.
   - The command keeps a directory when any run still has a worktree path that exists on disk.
   - The command keeps a directory when its resource group has a holder or has the state `unknown`.
   - The command keeps a directory when its resource group holds a disposal mark younger than one hour.
   - A disposal mark whose `updated_at` value is one hour old or more is abandoned. A later run can then remove the directory and clear the mark.
   - The command keeps a directory when any run belongs to the removed backend and the extension cannot read its state.
   - A directory without a run in the database stays and appears as `unknown`.

3. **Guard every removal in `--apply` mode.**
   - Directly before each removal, the command runs the second check and all `markDisposing` calls in one write transaction.
   - The command removes the files only after that transaction commits.
   - A resume in another process after the transaction sees the disposal mark and refuses the group.
   - The command removes only a direct child of `<stateDir>/sessions`. It refuses a link, a junction, or a path outside that folder.
   - A failed removal leaves the group in disposal until the mark reaches one hour. The command continues to the next directory and exits with code `1`.

4. **Keep every database row, worktree, and branch.**
   - The database is small (16.4 MB) compared to the session files (543 MB).
   - Keeping every row keeps run history, event records, and ownership records without schema changes.
   - Worktrees and branches follow ADR 0002 and ADR 0031. The retention command never removes a worktree or a branch.

## Consequences

- The user reclaims disk space from old transcripts on demand after a dry run.
- A removed transcript cannot be resumed and cannot be searched.
- Every run row in `lifecycle.db` stays readable in history.

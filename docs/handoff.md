# Handoff note

When a main session runs out of tokens, the user opens another CLI to continue the work.
That CLI is the successor session.
Both `agy` and `claude` can read the handoff note.
The successor session is read-only and holds no authority over any worker.

## Command

Run the script from the repository root:

```bash
npm run handoff -- [--session <id>] [--sessions-dir <dir>] [--state-dir <dir>]
```

You can also run `node scripts/handoff.ts` with the same flags.

- `--session <id>` names the main session.
- `--sessions-dir <dir>` overrides the default OMP sessions folder `~/.omp/agent/sessions`.
- `--state-dir <dir>` overrides the state directory from `loadConfig`.

The script opens `lifecycle.db` in read-only mode.
It uses no model, opens no pane, and calls no `herdr` command.
It prints the note to stdout, writes `<stateDir>/handoff/<sessionId>.md`, and prints two commands for `agy` and `claude`.

## Session choice

When you pass `--session <id>`, the script uses that session id.
Without `--session`, the script finds every owner session with activity in the last 24 hours.
If one session matches, the script uses it.
If zero sessions match, the script fails.
If two or more sessions match, the script prints the candidate list and exits with code 1.
The script never guesses a session.

## How a main session id maps to its runs

The `ownership` table maps a main session id to its worker runs.
Each worker run has an ownership row with `task_key` equal to `task-<jobId>` and `session_id` equal to the main session id.
The script reads every `task_key` for the chosen `session_id` and strips the `task-` prefix to get the owned job ids.
It then loads the matching rows from the `runs` table and the unhandled rows from the `events` table for those job ids.

## Sections

The handoff note holds nine sections in this order.
An empty section holds the line `none`.

1. **Header**: time of the note, session id, transcript path, and a warning that the database state is not checked against live panes.
2. **Rules for the successor**: the full text of `docs/successor-rules.md`.
3. **Pending**: unhandled events in the `events` table, including `unresolved_launch`, `needs_input`, and `missing_report`.
4. **Running workers**: id, label, backend, task, status, cwd, worktree path, branch, session directory, and last transcript write time.
5. **Finished workers whose events are not acknowledged**: the same fields, plus the result cut to 4000 characters and the transcript path.
6. **Acknowledged workers**: one line per worker with id, label, status, and branch, up to the 10 newest.
7. **Promoted facts**: all promoted facts for the session, in full.
8. **Channel notes**: the 10 newest channel notes for each running worker.
9. **Recent user messages**: the last 5 user messages from the main transcript, each cut to 2000 characters, with a warning that the text is not filtered for secrets. If the main transcript is missing, this section says `transcript not found`.

## Fixed limits

These limits are constants in code and are not configuration keys:

- Result text in section 5: 4000 characters.
- Each user message in section 9: 2000 characters.
- Acknowledged workers in section 6: 10 newest.
- Channel notes per running worker in section 8: 10 newest.
- Recent user messages in section 9: 5 newest.

## Backends

The handoff note works for workers of every backend (`omp`, `claude`, and `agy`).
A worker without a recorded transcript file, such as an `agy` worker, shows `no transcript file recorded` instead of a transcript write time.

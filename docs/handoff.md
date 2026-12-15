# Handoff note

When a main session runs out of tokens, the user opens another CLI to continue the work.
That CLI is the successor session.
Both `agy` and `claude` can read the handoff note.
The successor session is read-only and holds no authority over any worker.

## Command

Run the script from the repository root:

```bash
npm run handoff -- [--session <id>] [--sessions-dir <dir>] [--state-dir <dir>] [--cwd <dir>]
```

You can also run `node scripts/handoff.ts` with the same flags.

- `--session <id>` names the main session.
- `--sessions-dir <dir>` overrides the default OMP sessions folder `~/.omp/agent/sessions`.
- `--state-dir <dir>` overrides the state directory from `loadConfig`.
- `--cwd <dir>` overrides `process.cwd()` for the session bucket match.

The script opens `lifecycle.db` in read-only mode.
It uses no model, opens no pane, and calls no `herdr` command.
It prints the note to stdout, writes `<stateDir>/handoff/<sessionId>.md`, and prints two commands for `agy` and `claude`.

## Read permission of the note

In print mode (`-p`), `agy` runs without a user and cannot ask for permission.
Print mode then refuses to read the note.
It prints this error: `a tool required the "read_file" permission that headless mode cannot prompt for`.

In an interactive session, a user runs the printed command and answers the permission box in the pane.
No one ran the printed interactive command in a terminal yet.

For print mode, pass the `--settings` flag with this JSON:

```json
{"permissions":{"allow":["read_file(<path of the note>)"]}}
```

This rule covers only that one file.
The `--dangerously-skip-permissions` flag also works, because it approves every tool call.
Do not use `--dangerously-skip-permissions`.

On 2026-12-15, a print-mode run of `agy` read the note and answered four questions about it.

## Session choice

When you pass `--session <id>`, the script uses that session id.
Without `--session`, the script finds every owner session with database activity in the last 24 hours.
It keeps only the sessions whose transcript belongs to the bucket of the current working directory.

An OMP transcript records its working directory in the `cwd` field of its first JSON line header.
The script reads that header `cwd` field first.
When the header holds no `cwd` field, the script falls back to the bucket directory name under the sessions folder (the absolute path with `:` and path separators replaced by `-`, wrapped in `--`).

The script ranks the kept sessions by the last write time of their transcript.
If one session matches, or if the newest session is more than 600 seconds newer than the next one, the newest session wins.
If two or more kept sessions are within 600 seconds of each other, the script prints the candidates and exits with code 1.
A session without a transcript file never wins by default, though it can still appear in the candidate list.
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
9. **Recent user messages**: the last 5 user messages that the user typed, each cut to 2000 characters, with a warning that the text is not filtered for secrets. If the main transcript is missing, this section says `transcript not found`.

### Automatic message filter in section 9

The script omits user messages that start with `Async worker ` or `<system-notice>`.
When one or more automatic messages fall after the oldest shown typed message, the script prints `<N> automatic worker messages are omitted.` before the list.
When `N` is 0, the script omits that line.
This filter reads the start of the text and is a heuristic, because the transcript has no field that separates automatic messages from typed messages.

## Fixed limits

These limits are constants in code and are not configuration keys:

- Session recency gap: 600 seconds.
- Result text in section 5: 4000 characters.
- Each user message in section 9: 2000 characters.
- Acknowledged workers in section 6: 10 newest.
- Channel notes per running worker in section 8: 10 newest.
- Recent user messages in section 9: 5 newest typed messages.

## Backends

The handoff note works for workers of every backend (`omp`, `claude`, and `agy`).
A worker without a recorded transcript file, such as an `agy` worker, shows `no transcript file recorded` instead of a transcript write time.

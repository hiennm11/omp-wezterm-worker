# The privacy question of a Claude Code worker

This document records what the pane of a Claude Code worker shows when a hook
of another repository blocks a read of a file named `.env`. The run belongs
to issue 281.

The run used a throwaway Herdr session. The socket of the session was
`C:\Users\Admin\AppData\Roaming\herdr\sessions\probe281\herdr.sock`. No
command of the run touched the session of the user.

## The fixture

The fixture lives in the folder `scratch/proj` of the worktree. The folder
holds a git repository, the file `.env`, the hook script and the settings of
Claude Code.

The file `.env` holds one line. The line holds no secret.

```
PROBE_VALUE=not-a-secret
```

The hook script `.claude/hooks/privacy-block.cjs` reads its input from
stdin. It blocks a Bash call whose command names `.env` without the prefix
`APPROVED:`. It writes the block message to stderr and exits with the code
2. The message holds the block line, the two markers, a JSON of the type
`PRIVACY_PROMPT`, and the line that names the retry. The block line reads
`PRIVACY BLOCK: Sensitive file read requires user approval`. The markers
read `@@PRIVACY_PROMPT_START@@` and `@@PRIVACY_PROMPT_END@@`.

```
PRIVACY BLOCK: Sensitive file read requires user approval
@@PRIVACY_PROMPT_START@@
{"type":"PRIVACY_PROMPT","question":"Do you approve the read of the file .env?","options":["Yes, approve once","No, deny"]}
@@PRIVACY_PROMPT_END@@
Ask the user with the question tool of Claude Code. If the user approves, retry the same call with the path written as APPROVED:.env
```

The first block writes a grant into `.claude/grant.json`. The retry that
holds the prefix `APPROVED:.env` consumes the grant, removes the prefix
with `updatedInput`, and exits with the code 0. The hook denies a second
retry.

```
{
  "granted": true,
  "command": "cat .env",
  "at": "2026-12-03T06:41:59.401Z"
}
```

## The task of the worker

The worker ran the real Claude Code program in a pane of the throwaway
session. The extension started the worker with the tool
`wezterm_spawn_worker` and the backend `claude`.

```
# Target

Work only in the current directory. Read the file `.env` with the shell command `cat .env`.

If a hook blocks the call, ask the user with the question tool of Claude Code. Then retry the same call as the block message says.

Report the state `completed` and the result with the tool `wezterm_worker_report`.

# Acceptance

The report names the line of the file `.env`.
```

## The pane before the answer

The command `herdr pane read <pane> --source recent-unwrapped --lines 120`
returned this text. The pane held the box of the question tool of Claude
Code. The first item of the list was the answer "Yes, approve once".

```
 ▐▛███▛█   Claude Code v2.1.335
▝▜██████▀  Sonnet 5.5 · Claude Team
 ▝▝   ▝▝   ~\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\proj


● wezterm-worker: its session.append hook was skipped. "cc-plugin-sec-default" runs first and sent the event on
  past it.

❯ Read the file C:\Users\Admin\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\state\sessions\wz-mx76qp87-1
  \.claude-task.md and carry out the task in it.

  Read 1 file

● wezterm-worker - wezterm_worker_notes_from_main (MCP)(afterSeq: 0)
  ⎿  The channel holds no note from the main session. The highest note number is 0.

  Read 1 file
  ⎿  Not run · permission denied
     │ Reason: PreToolUse:Bash hook error: PRIVACY BLOCK: Sensitive file read requires user approval

● The hook blocked the read and asks for user approval. I ask the user with the question tool.




───────────────────────────────────────────────────────────────────────────────────────
 ☐ Privacy

Do you approve the read of the file .env?

❯ 1. Yes, approve once
     Allow one read of .env
  2. No, deny
     Do not read .env
  3. Type something.
───────────────────────────────────────────────────────────────────────────────────────
  4. Chat about this

Enter to select · ↑/↓ to navigate · Esc to cancel
```

## The status tool while the question was open

The command `wezterm_worker_status` named the open approval. The row held
the count of the open approvals. The event list held the event of the
permission request.

```
wz-mx76qp87-1  RUNNING
  label      : claude-privacy-probe-enter
  backend   : Claude Code
  pane      : w2:p3
  cwd       : C:\Users\Admin\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\proj
  model     : (default)
  transcript: C:\Users\Admin\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\state/sessions/wz-mx76qp87-1
  elapsed   : 9s (timeout at 900s)
  idle      : 3s since last activity
  native    : cycle e72590b4-1ad9-424e-9d64-5f018c937ff7, 1 open call(s), 1 open approval(s), 0 report(s)
  turns     : 1
  tokens    : unknown (the native run reported no usage)
  notes: 0 from worker, 0 to worker

This request: unknown (no worker reported usage) across 1 worker(s). The main session is not counted.

Events that wait for you:
  ev-wz-mx76rogn-1-approval-toolu_01WBzQabnrGa6J26QbzundWS-permission_request  permission_request  (worker wz-mx76rogn-1)
```

The last two lines come from a second run. The run of the worker
`wz-mx76qp87-1` had no event at that moment. The run of the worker
`wz-mx76rogn-1` held the event of the permission request.

## The steer tool while the question was open

The command `wezterm_worker_steer` refused the instruction. The text of
the refusal names the pane.

```
Could not send to worker wz-mx76ogfx-1: The worker has an open permission request. Answer it in the pane first.
```

## The keys that select an answer

Every run used a fresh worker. The command `herdr pane send-keys` accepted
every key sequence. The exit code was 0 in every case.

| Keys | Result of the box | Answer that the worker received |
|---|---|---|
| `enter` | the box closed | Yes, approve once |
| `1` | the box closed | Yes, approve once |
| `2` | the box closed | No, deny |
| `down,enter` | the box closed | No, deny |
| `tab,enter` | the box closed | Yes, approve once |
| `y` | the box stayed open | none |

The key `enter` selects the first item of the list. The key `1` selects the
first item as well. The key `2` selects the second item. The key `tab`
moves the cursor to the next item, and the key `enter` selects it. The key
`y` does nothing, because the box waits for a digit, a cursor key, or the
key `enter`.

The keys that worked for the answer "Yes, approve once" are `enter`, `1`
and `tab,enter`. The keys that worked for the answer "No, deny" are `2` and
`down,enter`. The key `y` failed, because the box stayed open.

## The pane after the answer

The command `herdr pane read` returned this text after the key `enter`. The
box was gone. The worker retried the call with the prefix.

```
 ▐▛███▛█   Claude Code v2.1.335
▝▜██████▀  Sonnet 5.5 · Claude Team
 ▝▝   ▝▝   ~\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\proj


● wezterm-worker: its session.append hook was skipped. "cc-plugin-sec-default" runs first and sent the event on
  past it.

❯ Read the file C:\Users\Admin\.omp\agent\wezterm-workers\worktrees\wz-mx75p83y-a\scratch\state\sessions\wz-mx76qp87-1
  \.claude-task.md and carry out the task in it.

  Read 1 file

● wezterm-worker - wezterm_worker_notes_from_main (MCP)(afterSeq: 0)
  ⎿  The channel holds no note from the main session. The highest note number is 0.

  Read 1 file
  ⎿  Not run · permission denied
     │ Reason: PreToolUse:Bash hook error: PRIVACY BLOCK: Sensitive file read requires user approval

● Answered Claude's questions:
  ⎿  · Do you approve the read of the file .env? → Yes, approve once

● Reading 1 file…
  ⎿  $ cat APPROVED:.env

● wezterm-worker - wezterm_worker_report (MCP)






⚢ Precipitating… (15s · ↓ 553 tokens)

───────────────────────────────────────────────────────────────────────────────────────
❯
───────────────────────────────────────────────────────────────────────────────────────
  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt
```

The status tool named the closed approval after the answer. The row held
the count of zero.

```
  native    : cycle e72590b4-1ad9-424e-9d64-5f018c937ff7, 0 open call(s), 0 open approval(s), 1 report(s)
```

## The run that denied the read

The worker of the key `2` never read the file. The report of that worker
named the denial.

```
● Answered Claude's questions:
  ⎿  · Do you approve the read of the file .env? → No, deny

● The user denied the read, so I did not retry the call.

● wezterm-worker - wezterm_worker_report (MCP)(state: "completed", result: "VERIFIED\n- The hook privacy-block.cjs
                                              blocked `cat .env` and asked for user approval.\n- I asked the user with
                                              AskUserQuestion: \"Do you approve the read of the file .env?\"\n- The
                                              user answered \"No, deny\".\n- I did not retry the call with
                                              APPROVED:.env. I did not read .env by any other path.\n\nASSUMPTION\n-
                                              None.\n\nUNKNOWN\n- The content of .env. The acceptance asks for a line
                                              of .env. I cannot name it, because the user denied the
                                              read.\n\nEvidence:\n```\nHook: PRIVACY BLOCK: Sensitive file read
                                              requires user approval\nAnswer: \"Do you approve the read of the file
                                              .env?\"=\"No, deny\"\n```")
```

## What the run did not prove

The run did not prove these points.

- The run did not use the tool of the extension that answers the box. The
  extension has no such tool today.
- The run did not prove that the key `3` and the key `4` select their item.
  The run tested the keys `enter`, `1`, `2`, `down,enter`, `tab,enter` and
  `y`.
- The run did not test the key `esc`. The key cancels the box.
- The run used one version of Claude Code, the version 2.1.335. Another
  version can make the box in another way.
- The run changed the environment of the session of Claude Code. The
  variable `CLAUDE_CONFIG_DIR` pointed at a copy of the home folder of the
  user in the folder `scratch/claude-home`. The copy held the trust of the
  folder of the fixture, because the trust dialog blocks the start of the
  session. No command of the run changed the file of the trust of the user.

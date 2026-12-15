# Can an Antigravity CLI session wake itself?

This document answers a single question. Can a session of the Antigravity CLI (the
program `agy`) wake itself when a pane worker finishes?

The answer is no for a plain `agy` session. The program has no path that lets
an outside process start a new turn of a live session. The extension of this
repository uses four other paths. This document names each path and
gives a verdict for each one.

The evidence comes from four sources:

- the code of this repository.
- the commands `agy --help` and `agy --version`.
- the built-in skills of the local install of the program.
- the strings of the local binary `agy.EXE`.

The document marks every claim without a file and a line as `[INFERENCE]`.

## The version of the program

```text
C:\Users\Admin\AppData\Local\agy\bin\agy.exe
1.5.30
```

The program resolves from the path. The extension runs the check of the binary
in `extensions/lib/agy-session.ts:277`. The function calls the binary with the
flag `--version`.

## The flags of the program

The command `agy --help` printed the flags below. The table names only the
flags that start a session, resume a conversation, or run without a UI.

| Flag | Meaning |
|---|---|
| `--prompt-interactive` | Runs an initial prompt interactively and continues the session. |
| `--print` (`-p`, `--prompt`) | Runs one prompt without a UI and prints the response. |
| `--input-format` | Reads NDJSON from stdin and runs one turn per line. It needs `--output-format stream-json`. |
| `--output-format` | The format of the print mode. The values are `text`, `json` and `stream-json`. |
| `--conversation` (`-r`, `--resume`) | Resumes a conversation by its id. |
| `--continue` (`-c`) | Continues the most recent conversation. |
| `--add-dir` | Adds a directory to the workspace. It loads the hooks and the MCP servers of that folder. |
| `--settings` | Settings for this session only. |
| `--mode` | The mode of the agent. The values are `accept-edits`, `auto` and `plan`. |
| `--dangerously-skip-permissions` | Approves every tool call without a prompt. |
| `--acp` (subcommand) | Starts the Agent Client Protocol server over stdio. |

The extension uses the flags `--add-dir`, `--settings`, `--model`, `--effort`,
`--dangerously-skip-permissions`, `--prompt-interactive` and `--conversation`.
See `extensions/lib/agy-session.ts:187` and `extensions/lib/agy-session.ts:270`.

The program also has the subcommand `agy acp`. It starts an Agent Client
Protocol server over stdio. The strings of the binary hold the methods
`session/load`, `session/prompt` and `session/update`. A client of that server
can load a session and send a prompt to it. The extension does not use that
subcommand. No file of this repository names it.

## The hook events of the program

The extension shows five hook events. The file is
`extensions/lib/agy-mod.ts:97`. The function `agyHooks` writes the file
`.agents/hooks.json` of the session directory.

| Event | File and line | What the extension does with it |
|---|---|---|
| `SessionStart` | `extensions/lib/agy-mod.ts:99` | The hook injects the contract of the worker into the session. See `extensions/agy-mod/hooks/hook.cjs:268`. |
| `PreInvocation` | `extensions/lib/agy-mod.ts:100` | The hook opens the instruction cycle when it holds the accepted text. See `extensions/agy-mod/hooks/hook.cjs:261`. |
| `PreToolUse` | `extensions/lib/agy-mod.ts:101` | The hook answers `allow`, so the call proceeds. See `extensions/agy-mod/hooks/hook.cjs:272`. |
| `PostToolUse` | `extensions/lib/agy-mod.ts:102` | The hook settles the row of the call in the ledger. See `extensions/lib/agy-ledger.ts:85`. |
| `Stop` | `extensions/lib/agy-mod.ts:103` | The hook closes the instruction cycle when the field `fullyIdle` is true. See `extensions/agy-mod/hooks/hook.cjs:264`. |

The code names these events in other files:

| Event | File and line |
|---|---|
| `SessionStart` | `extensions/lib/agy-run-state.ts:134`, `extensions/lib/agy-startup.ts:60`, `extensions/lib/agy-conversation.ts:5` |
| `PreInvocation` | `extensions/lib/agy-conversation.ts:65` |
| `PreToolUse` | `extensions/lib/agy-run-state.ts:140`, `extensions/lib/agy-ledger.ts:85` |
| `PostToolUse` | `extensions/lib/agy-run-state.ts:151`, `extensions/lib/agy-ledger.ts:85` |
| `Stop` | `extensions/lib/agy-run-state.ts:171`, `extensions/lib/agy-ledger.ts:81` |

The program names one more event in its documentation of hooks. The file
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md`
holds the table of the events. It names `PostInvocation` as the sixth event.
The extension does not register that event. The binary holds the strings
`PreInvocation`, `PostToolUse`, `PreToolUse`, `SessionStart`, `SessionEnd`,
`UserPromptSubmit` and `PermissionRequest`. The built-in document of the
program names only the six events of its table.

## Can an outside process send text into a live agy pane?

Yes. The extension does that on Herdr.

The file `extensions/lib/pane-herdr.ts:104` runs the command
`herdr agent prompt` with the pane id and the text. The function
`herdrSendToPane` sits at `extensions/lib/pane-herdr.ts:99`. The call sends the
text and the Enter key in one call.

The path of the caller:

1. `extensions/lib/pane.ts:130` calls `herdrSendToPane` for a worker on Herdr.
2. `extensions/worker-tools/steer.ts:141` passes that send to `steerAgyWorker`.
3. `extensions/lib/steer-agy.ts:83` sends the text one time.
4. `extensions/lib/steer-agy.ts:94` waits for the proof. The proof is the text
   in the field `lastUserInput` of a hook of the session.

The extension never uses the flag `--wait` of that command, because the
program reports no state to Herdr. See `extensions/lib/steer-agy.ts:5`.

On WezTerm there is no such command. The extension sends no text into a WezTerm
pane at that moment. The program has no text in its composer yet, so the send
would fail. See `docs/adr/0038-the-antigravity-backend.md`, the section
"The decision" of the change of issue 272.

## Can an MCP server of agy start a turn without user input?

No. The MCP server of this repository can only answer a call of the client. It
never writes to the client, and it never asks for a new turn.

The server `extensions/agy-mod/mcp/server.cjs` reads the input of the client
from stdin. The line 244 of that file reads the data. The function `handle`
at the line 258 answers four methods:

| Method | Line | Answer |
|---|---|---|
| `initialize` | `extensions/agy-mod/mcp/server.cjs:267` | The protocol version and the tools. |
| `server/discover` | `extensions/agy-mod/mcp/server.cjs:279` | The protocol version and the tools. |
| `tools/list` | `extensions/agy-mod/mcp/server.cjs:292` | The tools. |
| `tools/call` | `extensions/agy-mod/mcp/server.cjs:296` | The result of the tool. |

Every other message with an id gets an empty result at the line 307. The
server sends no notification. The function `send` at the line 113 writes one
answer for one request.

The tools of that server are four tools. They are the report tool, the two
channel tools and the fact tool. See `extensions/agy-mod/mcp/tools.cjs:19`.
Every tool of that list answers a request of the client. No tool of the list
starts a turn of the program.

The protocol of the server is the version `2026-07-28`. See
`extensions/agy-mod/mcp/server.cjs:27`.

The documentation of the program about MCP servers holds no rule that lets a
server start a turn. The file
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md`
describes three steps. The client finds the tools, the client puts them in the model,
and the client routes a call of the model to the server. The server never
starts a turn.

The binary of the program holds the strings `notifications/tools/list_changed`,
`notifications/resources/updated` and `notifications/message`. Those names are
the notifications of the MCP protocol. The program reads them as a client.
The program does not send a turn to a server because of a notification.

The binary holds the string `sampling/createMessage`. That method lets a
server ask a client to run a model call. The extension does not use it, and
the local install holds no document about it.

The binary holds the strings `manage_swarm`, `post_message`, `read_board` and
`swarm_wait`. Those are the tools of the swarm feature of the program. The
swarm wakes a member of a swarm with a post that names it. See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/native_swarm/SKILL.md`,
the section "Addressing", at the line 288 of that file. That feature keeps its
own conversations and its own board. The extension does not use it.

## Where agy stores a conversation on disk

The program keeps a conversation in a data folder of its own.

| Item | Value |
|---|---|
| Folder | `C:/Users/Admin/.gemini/antigravity-cli/conversations/` |
| File format | One SQLite file per conversation. The name of the file is the id of the conversation and the suffix is `.db`. |
| Example path | `C:/Users/Admin/.gemini/antigravity-cli/conversations/be05423a-9ad3-43ed-87d4-4a2f30e82aff.db` |

The command `agy conversations list` printed 344 conversations with a total of
233.1 MB. The folder holds the same count of files.

The tables of one file are `trajectory_meta`, `steps`, `gen_metadata`,
`executor_metadata`, `parent_references`, `trajectory_metadata_blob` and
`battle_mode_infos`. I opened the file in read-only mode.

The program keeps more files per conversation in a second folder. The folder is
`C:/Users/Admin/.gemini/antigravity-cli/brain/<conversation-id>/`. It holds the
file `.system_generated/logs/transcript.jsonl` and the file
`.system_generated/logs/transcript_full.jsonl`. The document of the hooks of
the program names the path of the transcript in the field `transcriptPath` of
the payload of a hook. See the file `hooks.md` of the skills of the program,
the section "Common Input Fields".

The extension never reads those files. The extension keeps the id of the
conversation on the job of the run. See `extensions/lib/agy-conversation.ts:39`
and `extensions/lib/agy-session.ts:270`.

## The verdict for each wake path

| Path | Verdict | Evidence |
|---|---|---|
| A hook of the program | VERIFIED: the path exists and the extension uses it, but it cannot wake the program. A hook fires because the program called it. The hook reads the state and posts it to the bridge of the owner. It never writes into the program. | `extensions/agy-mod/hooks/hook.cjs:250`, `extensions/agy-mod/hooks/hook.cjs:167` |
| `herdr agent prompt` into the agy pane | VERIFIED: this path wakes a live `agy` session on Herdr. The text goes into the composer of the program and the program takes it as one instruction. | `extensions/lib/pane-herdr.ts:104`, `extensions/lib/steer-agy.ts:83` |
| An MCP push from the server of the session | VERIFIED: this path does not exist. The server answers requests only. It sends no notification and it holds no tool that starts a turn. | `extensions/agy-mod/mcp/server.cjs:258`, `extensions/agy-mod/mcp/tools.cjs:19` |
| A poll by a tool call | VERIFIED: this path exists and it is the path that the extension uses. The monitor polls every `pollMs` and reads the files of the session. The default value of `pollMs` is 2000. | `extensions/lib/agy-monitor.ts:180`, `extensions/lib/config.ts:73` |

The answer to the question of the title is thus no. A session of `agy`
cannot wake itself. The wake of the main session comes from the extension. The
extension sends the message with `pi.sendUserMessage` and the flag
`triggerTurn`. See `extensions/wezterm-worker.ts:130` and
`extensions/lib/event-wake.ts:217`.

### The path of the wake of a finished worker

1. The worker calls the report tool of the MCP server of its session. See
   `extensions/agy-mod/mcp/server.cjs:163`.
2. The server writes the report into the report file of the run. See
   `extensions/agy-mod/mcp/server.cjs:109`.
3. The server posts the report to the bridge of the owner. See
   `extensions/agy-mod/mcp/server.cjs:181`.
4. The monitor reads the report file and the cycle file of the session. See
   `extensions/lib/agy-monitor.ts:149` and `extensions/lib/agy-monitor.ts:150`.
5. The monitor ends the run when the report of the current cycle holds the
   state `completed`. See `extensions/lib/agy-monitor.ts:169`.
6. The delivery writes the result event and sends the message to the main
   session. See `extensions/lib/deliver.ts:144`.

### The paths that wake a session of `agy` itself

| Path | Verdict | Evidence |
|---|---|---|
| The command `herdr agent prompt` | VERIFIED: it sends the text into the composer of a live pane of Herdr. | `extensions/lib/pane-herdr.ts:104` |
| The subcommand `agy acp` | `[INFERENCE]`: the binary holds the methods `session/load` and `session/prompt` of the Agent Client Protocol, so a client of that server can send a prompt to a session. The extension does not use that subcommand, and no proof of this repository ran it. | strings of `C:/Users/Admin/AppData/Local/agy/bin/agy.EXE` |
| The swarm board of the program | `[INFERENCE]`: the document of the swarm of the program says that a post that names a member wakes it. That feature keeps its own conversations. The extension does not use it. | `C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/native_swarm/SKILL.md`, line 288 |
| The service `product.v1.ConversationService` of the language server | `[INFERENCE]`: the document of the program names the methods `CreateConversation`, `ListConversations`, `GetConversation`, `UpdateConversation` and `DeleteConversation`. None of them sends a prompt to a live conversation. The binary holds no other method of that service. | `C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/conversations/SKILL.md`, lines 57 to 189 |

## The state of a pane worker at the handoff

The state of a worker of this backend lives in three locations. The first two
survive a restart of the owner. The third does not.

### The state in lifecycle.db

The database is `C:/Users/Admin/.omp/agent/wezterm-workers/lifecycle.db`. Its
path comes from `extensions/lib/db.ts:19`. The schema sits in
`extensions/lib/db.ts:25`.

| State | Table | File and line |
|---|---|---|
| The run row with the status, the result, the error and the id of the conversation | `runs` | `extensions/lib/db.ts:30` |
| The ownership of the task | `ownership` | `extensions/lib/db.ts:47` |
| The attempts of the launch | `launch_attempts` | `extensions/lib/db.ts:56` |
| The shared resources and the worktree | `resource_groups` | `extensions/lib/db.ts:66` |
| The execution ledger of the run | `executions` | `extensions/lib/db.ts:77` |
| The events of the run | `events` | `extensions/lib/db.ts:91` |
| The handling of an event | `event_handling` | `extensions/lib/db.ts:100` |
| The attempts of the delivery | `deliveries` | `extensions/lib/db.ts:108` |
| The resolutions of the owner | `owner_resolutions` | `extensions/lib/db.ts:117` |
| The intents of a stop | `stop_intents` | `extensions/lib/db.ts:127` |

The row `runs` holds the whole job as a JSON payload. See
`extensions/lib/runs.ts:85` and `extensions/lib/runs.ts:178`. The read of a
real row of a run of this backend gave the field `nativeSessionId` with the id
of the conversation. The same row gave the field `sessionFile` with the value
`null`. I opened the database in read-only mode. The command read the table
`runs` with the payload of the rows.

The execution ledger holds the state of the calls. A `PreToolUse` hook opens a
row and a `PostToolUse` hook settles it. See `extensions/lib/agy-ledger.ts:92`
and `extensions/lib/agy-ledger.ts:107`.

### The state outside lifecycle.db

The state of the instruction cycle lives in the file
`.wezterm-worker-cycle.json` of the session directory. See
`extensions/lib/agy-cycle.ts:23` and `extensions/lib/agy-cycle.ts:45`. The
hook of the session writes it. See `extensions/agy-mod/hooks/hook.cjs:121`.

The reports of the run live in the file `.wezterm-worker-reports-<run-id>.jsonl`
of the session directory. See `extensions/agy-mod/mcp/server.cjs:95` and
`extensions/lib/report-store.ts:19`.

The observations of the run live in the file
`.wezterm-worker-observations-<run-id>.jsonl` of the session directory. See
`extensions/lib/observation-store.ts:12`.

The notes of the channel live in the files
`.wezterm-worker-channel-main.jsonl` and
`.wezterm-worker-channel-worker.jsonl` of the session directory. See
`extensions/lib/channel-store.ts:23`.

The history of the conversation of the program lives outside the session
directory. It lives in the folder
`C:/Users/Admin/.gemini/antigravity-cli/conversations/`. The cleanup of this
repository never removes it. See `docs/adr/0038-the-antigravity-backend.md`,
the section "The cleanup".

### The state that lives only in the memory of the session

The extension writes no OMP transcript for a worker of this backend. See
`extensions/lib/agy-monitor.ts:4` and the row "The activity" of
`docs/backends.md`. The state of the run lives in the runtime of the process.
See `extensions/lib/agy-run-state.ts:26`. That state holds the open calls and
the background task. It holds also the id of the conversation and the flag of
the start of the session.

The state holds the time of the last activity. That time is the sign of the
activity of the worker, because the worker writes no transcript.

A restart loses that state. The new owner assembles it again. See
`extensions/lib/reattach-agy.ts:61`. The function reads the open rows of the
ledger of the database and then the saved observations of the session
directory. The result holds the open calls and the last activity again.

The result of a worker of this backend thus comes from the report file
and not from a transcript. See `extensions/lib/agy-lifecycle.ts:24`.

## What the main session needs for the handoff

- A session of `agy` cannot wake itself. No hook, no MCP server and no tool of
  the program can start a new turn of a live session.
- The path that wakes a live session on Herdr is the command
  `herdr agent prompt`. The extension uses it for the task and for the
  steering.
- The path that wakes the main session is the poll of the monitor. The monitor
  reads the report file and the cycle file of the session directory every
  `pollMs`.
- The state of the run lives in `lifecycle.db`. That database holds the run
  row, the ledger, the events and the delivery attempts. The state of the
  cycle, the reports, the observations and the notes live in the session
  directory. The state of the open calls lives only in the memory of the
  process. A restart assembles it from the ledger and from the saved
  observations.
- The id of the conversation of the program lives in the field `nativeSessionId`
  of the row `runs`. A resume needs that id. See
  `extensions/lib/agy-session.ts:270`.
- The history of the conversation lives in the data folder of the program. The
  cleanup of this repository never removes it.

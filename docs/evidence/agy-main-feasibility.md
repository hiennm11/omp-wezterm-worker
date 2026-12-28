# Can an MCP server of agy serve as the control surface of a main session?

This document answers one question only. The question is this one. Can the MCP
server of the program be the control surface of a main session?

The answer is not fully. The server can expose control tools to the program.
The server can also drive the main session of OMP through the loopback bridge.
The server cannot wake the program of the session that loaded it.
The server cannot reach the host API of OMP.

The evidence comes from five sources:

- the code of this repository.
- the commands `agy mcp --help` and `agy mcp list`.
- the built-in skills of the local install of the program.
- the log files of the local install of the program.
- the old session folders of past workers of the backend.

The document marks every claim without a file and a line as `[INFERENCE]`.

## The status of this document

This document is a record of 2026-12-15. The line numbers belong to the commit `ac2c297`.
Later commits moved many of these lines and removed the fact proposal tool.

The document `agy-mcp-process.md` measured one open point. The server process did not get
the variable `ANTIGRAVITY_CONVERSATION_ID`. It did get the variable `HERDR_PANE_ID`.

## The programs and the paths

| Item | Value |
|---|---|
| The program of the backend | `C:/Users/Admin/AppData/Local/agy/bin/agy.exe` |
| The version of the program | 1.5.31. The log names it at `C:/Users/Admin/.gemini/antigravity-cli/log/cli-20261215_114241.log:3`. |
| The server of a session | `extensions/agy-mod/mcp/server.cjs` |
| The tools of the server | `extensions/agy-mod/mcp/tools.cjs` |
| The config of the server | `extensions/lib/agy-mod.ts:114` |
| The hook of a session | `extensions/agy-mod/hooks/hook.cjs` |
| The data folder of the program | `C:/Users/Admin/.gemini/antigravity-cli/` |
| The schema cache of the server | `C:/Users/Admin/.gemini/antigravity-cli/mcp/weztermworker/` |

## The commands of the program

The command `agy mcp --help` printed five subcommands.

| Subcommand | Meaning |
|---|---|
| `add` | Add or update an MCP server configuration. |
| `remove` | Remove an MCP server configuration. |
| `list` | List all configured MCP servers. |
| `enable` | Enable an MCP server. |
| `disable` | Disable an MCP server. |

The command `agy mcp list` printed "No MCP servers configured." The servers of
the workers of this repository live in the session directory. The program
reads them from the folder that the flag `--add-dir` adds. See
`extensions/lib/agy-session.ts:257` for the flag of a resume.

The command `agy mcp add` accepts a command and its arguments. It also
accepts the flag `--env` for the variables of the process. The file
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md:56`
names the same field `env` for a stdio server.

## Verdict 1: the life of the server of agy

The server of a session lives as long as the session that loaded it.

| Question | Answer | Evidence |
|---|---|---|
| Who starts it? | The language server of the program spawns the process of a stdio server. The extension never starts it. The extension only writes the file of the config. | `C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md:50`, `extensions/lib/agy-mod.ts:136` |
| Who stops it? | The program stops it when the session ends. The log shows the end of the connection when the program received the signal. | `C:/Users/Admin/.gemini/antigravity-cli/log/cli-20261215_114241.log:147` |
| Does it start at the first tool call? | The process starts with the session. The list of the tools comes later. | `extensions/agy-mod/mcp/server.cjs:292`, `C:/Users/Admin/.gemini/antigravity-cli/mcp/weztermworker/wezterm_worker_report.json` |

The log of the last session gives the order of the events.

```text
11:42:41.634  CLI settings initialized: permissions=&{Allow:[mcp(weztermworker/*)] ...
11:42:41.680  CLI startup completed
11:42:45.234  HandleUserInput called with text: "# Target ..."
11:42:45.552  the file of the schema of the report tool was written
11:43:32.372  MCP server connection closed unexpectedly for weztermworker: exit status 0xc000013a
```

The file of the schema of the report tool has the time 11:42:45. The first
input of the session has the time 11:42:45.234. The session started at
11:42:41. So the client asked the server for its tools during the first turn.
The process of the server ran from the start of the session until the end of
the session. The exit code `0xc000013a` is the code of a process that the
program stopped.

The string `MCP: %d server(s) still connecting after %s` sits in the binary of
the program. The manager of the servers waits for the connections in the
background. The string `Failed to write server states, eagerly loading all
tools: %v` sits in the same binary. The manager can load the tools of every
server at once. These two strings come from the binary
`C:/Users/Admin/AppData/Local/agy/bin/agy.exe`. They are `[INFERENCE]`
because the binary holds no source.

The program starts the process of a stdio server when it loads the config of
the servers. The document of the program names three steps of the use of a
server. See `C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md:79`.

1. The system queries the server for its available tools.
2. The client adds the tools to the toolset of the agent.
3. The client routes a call of the model to the server.

The ADR of the backend holds the same facts. See
`docs/adr/0038-the-antigravity-backend.md:71` and
`docs/adr/0038-the-antigravity-backend.md:372`. The note of 2026-12-11 says
that the tools of the server show up in the second turn of an interactive
session. See `docs/adr/0038-the-antigravity-backend.md:862`.

## Verdict 2: the identity of the session and the pane

The process of the server can read the id of the conversation. It can read the
id of the pane of its own session. It cannot read the id of the pane of the
main session of OMP without a file or a variable that the extension writes.

| Field | Where the value comes from | Verdict |
|---|---|---|
| The id of the conversation | The variable `ANTIGRAVITY_CONVERSATION_ID` of the program. | VERIFIED that the program names the variable. The inheritance by the server process is `[INFERENCE]`. |
| The id of the pane of the session | The variable `HERDR_PANE_ID` of the pane. | VERIFIED that Herdr sets the variable in every pane. The inheritance by the server process is `[INFERENCE]`. |
| The id of the pane of the main session | The runtime of the owner reads the variable. | VERIFIED that the runtime reads it. The server of a worker cannot read it. |

### The id of the conversation

The document of the program names the variable. See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/conversations/SKILL.md:40`.

```text
The calling conversation's own ID is in `ANTIGRAVITY_CONVERSATION_ID`; pass it
as `conversationId` when the user means the current conversation.
```

The binary of the program holds the string `ANTIGRAVITY_CONVERSATION_ID=" %*`.
The string names a shell command that sets the variable. The binary also
holds the string `conversationId: process.env.ANTIGRAVITY_CONVERSATION_ID,`.
The second string sits in the code of the board of the swarm. See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/plugins/swarm/sidecars/swarm_board/README.md:220`.

The hook of the session also names the id of the conversation. The field
`conversationId` sits in the payload of every hook. See
`extensions/agy-mod/hooks/hook.cjs:236` and
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/hooks.md:166`.

The owner keeps that id on the job of the run. See
`extensions/lib/agy-conversation.ts:21` and `extensions/lib/agy-run-state.ts:130`.
The file of the observations of a session holds the id as well. A real run of
the backend wrote the id into the file of the bridge.

```text
C:/Users/Admin/.omp/agent/wezterm-workers/sessions/wz-mx6xywpe-1/.wezterm-worker-bridge.jsonl:1
"conversationId":"96961c21-9a2c-4d82-a8b7-8437c3909c83"
```

So the server process of a session can read the id of the conversation from
the file of the bridge of the session. It needs no new variable.

### The id of the pane

Herdr sets the variable `HERDR_PANE_ID` in every pane. The binary of Herdr
holds the name of the variable. The variable was present in the environment of
this session.

```text
HERDR_ENV=1
HERDR_PANE_ID=wH:pY
HERDR_TAB_ID=wH:tY
HERDR_WORKSPACE_ID=wH
```

The runtime of the owner reads the variable. See
`extensions/lib/runtime.ts:198` and `extensions/lib/runtime.ts:281`.

```text
rt.sourcePaneId = process.env.HERDR_PANE_ID ?? null;
rt.sourceWorkspaceId = process.env.HERDR_WORKSPACE_ID ?? workspaceOf(rt.sourcePaneId);
```

The extension starts the program of a worker in a pane of Herdr. The pane
inherits the variables of Herdr. The program starts the process of the server.
The process inherits the variables of the program. The last two steps are
`[INFERENCE]`.

The variable of the pane of the worker is not the variable of
the pane of the main session. The main session keeps its own id in the
runtime of the owner. See `extensions/lib/runtime.ts:198`.

A control tool of the main session that runs in a server process needs the id
of the pane of the main session. The extension must pass that value to the
server. The file of the config of the servers accepts the field `env`. See
`extensions/lib/agy-mod.ts:114` and
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md:56`.

## Verdict 3: can the server ask the client for a wake?

No. The server holds no path that starts a turn of the program.

| String | What the string does for a client of agy | Verdict |
|---|---|---|
| `sampling/createMessage` | The method lets a server ask the client to run a model call. The client of the program answers with the result of the call. | VERIFIED that the binary holds the method and the message `client does not support CreateMessage`. |
| `notifications/tools/list_changed` | The notification tells the client that the list of the tools changed. The client asks the server for the list again. | VERIFIED that the binary holds the notification. |

The binary of the program holds both strings. The search of the folder
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills` found no document
that names either string. The command of that search returned no line. The
same folder holds no document about the sampling of the protocol.

The message `client does not support CreateMessage` sits in the binary of the
program. The message names the client of the MCP protocol. The binary of the
program also holds the names of the functions `sampling`, `roots`,
`elicitation`, `tools`, `resources`, `prompts` and `logging`. The binary
holds the message `client does not support elicitationURL` and the message
`client does not support rootsserver`. So the client of the program answers
with such a message when it lacks a function.

A sampling call asks the client for a model call. It does not start a turn of
the conversation of the session. The claim that a sampling call cannot wake
the program is `[INFERENCE]`. The reason is that the string of the binary
names a model call and no turn.

The program holds another path to a user message. The document of the apps of
MCP names the method `app.sendMessage()` of a client of an app. That method
sends a user message to the conversation that owns the app. See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/mcp-app-development/SKILL.md:171`.

```text
| `app.sendMessage()` | `message` | Text content only. Sends a user message to the owning conversation.
```

That path belongs to the apps of MCP. The server of this repository is not an
app of MCP. The path needs the function `message` of the host. The same
document says that a global view has no conversation and no function
`message`. See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/mcp-app-development/SKILL.md:292`.

The wake of the main session of this repository thus stays on its own
path. The extension sends the message with `pi.sendUserMessage` and the flag
`triggerTurn`. See `extensions/wezterm-worker.ts:133` and
`extensions/lib/event-wake.ts:10`.

## The modules of the lib that touch the host

The search of the folder `extensions/lib` covered 144 files. Seven modules
name the host API. The other 137 modules never name it.

| Module | Line | What it takes from the host | Mark |
|---|---|---|---|
| `extensions/lib/host.ts` | 73 | The shape of the whole host API. | host-coupled |
| `extensions/lib/owner.ts` | 10 | The type `SessionView`. It reads the id of the session and the file of the session. | host-coupled |
| `extensions/lib/session-lease.ts` | 16 | The type `ExtensionAPI`. It calls `pi.pi.isSessionLeaseHeld`. | host-coupled |
| `extensions/lib/session-switch.ts` | 6 | The type `EventCtx`. It reads `ctx.sessionManager`. | host-coupled |
| `extensions/lib/subagent.ts` | 13 | The type `AgentDescriptor`. It reads `ctx.agent.kind`. | host-coupled |
| `extensions/lib/tool-definition.ts` | 11 | The type `ToolCtx`. The type of the last argument of a tool. | host-coupled |
| `extensions/lib/worker-bootstrap.ts` | 10 | The type `ExtensionAPI`. It calls `pi.registerTool`. | host-coupled |

Every other module of `extensions/lib` is host-free. The runtime of the owner
is host-free as well. The runtime takes the timer of the host as an argument.
See `extensions/lib/runtime.ts:31` and `extensions/lib/runtime.ts:35`. The
delivery of a result uses the seam of the runtime. See
`extensions/lib/deliver.ts:144`.

```text
const channel = rt.sendToMainSession(text);
```

The seam returns the name of the channel. The name `sendUserMessage` or
`sendMessage` or `none`. See `extensions/lib/runtime.ts:119`.

## The tools of the worker-tools

The folder `extensions/worker-tools` holds 23 modules. Every module shows its
tool to the host with `pi.registerTool`. Every module builds its schema with
`pi.zod`. Both calls belong to the registration, not to the work of the tool.

The work of a tool uses the runtime and the modules of the lib. The table
below names the tools that read a value of the host at run time.

| Tool | Line | What it reads from the host | Mark |
|---|---|---|---|
| `extensions/worker-tools/ack.ts` | 45 | `ctx` of the type `ToolCtx`. It refuses a subagent. | host-coupled |
| `extensions/worker-tools/answer-permission.ts` | 52 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/cancel.ts` | 41 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/cleanup.ts` | 40 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/facts.ts` | 63 | The type `ToolCtx` only. The value is named `_ctx`. | host-free |
| `extensions/worker-tools/note-to-main.ts` | 37 | The type `ToolCtx` only. The value is named `_ctx`. | host-free |
| `extensions/worker-tools/note-to-worker.ts` | 42 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/notes-from-main.ts` | 40 | The type `ToolCtx` only. The value is named `_ctx`. | host-free |
| `extensions/worker-tools/notes-from-worker.ts` | 44 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/peek.ts` | 5 | Nothing of the host. It reads the pane through the seam. | host-free |
| `extensions/worker-tools/propose-fact.ts` | 37 | The type `ToolCtx` only. The value is named `_ctx`. | host-free |
| `extensions/worker-tools/prune.ts` | 70 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/release.ts` | 34 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/report.ts` | 62 | The type `ToolCtx` only. The value is named `_ctx`. | host-free |
| `extensions/worker-tools/resolve.ts` | 64 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/resume.ts` | 47 | `ctx` of the type `ToolCtx`. It reads `ctx.sessionManager`. | host-coupled |
| `extensions/worker-tools/result.ts` | 5 | Nothing of the host. | host-free |
| `extensions/worker-tools/roster.ts` | 10 | `ctx.ui.notify`. | host-coupled |
| `extensions/worker-tools/spawn.ts` | 175 | `ctx` of the type `ToolCtx`. It reads `ctx.cwd` and `ctx.sessionManager`. | host-coupled |
| `extensions/worker-tools/status.ts` | 5 | Nothing of the host. | host-free |
| `extensions/worker-tools/steer.ts` | 46 | `ctx` of the type `ToolCtx`. | host-coupled |
| `extensions/worker-tools/takeover.ts` | 57 | `ctx` of the type `ToolCtx`. | host-coupled |

The count of the table is 22. The folder holds one more module.
`extensions/worker-tools/kit.ts` holds the shared parts. It takes the type
`ExtensionAPI` at the line 6 and never reads a value of the host.

Eight tools are host-free. The other 14 read the host at run time.

## What a control tool must change to run in a server process

The name of the control tool of the main session is `wezterm_worker_report`.
The report tool of a worker runs in the server of the session. A control tool
of the main session must run in a server of the main session. The change has
six parts.

### 1. The file of the tool

The tool must move out of `extensions/worker-tools/`. The folder holds one
tool in one module. A tool of the server belongs to the folder
`extensions/agy-mod/mcp/`. The server loads its tools from the module
`extensions/agy-mod/mcp/tools.cjs:19`. The function `tools` returns the list
of the tools. A new tool needs an entry in that list and a function in the
same file or in a new file beside it.

The shape of a tool changes too. The tools of the server hold a plain JSON
schema. See `extensions/agy-mod/mcp/tools.cjs:26`. The tools of the
worker-tools hold a schema that the host builds with `pi.zod`. See
`extensions/worker-tools/report.ts:36`.

### 2. The file of the runtime

The tool must not use the runtime of OMP. The runtime of OMP lives in the
process of the host. A server process is a different process. The server
process already reads its own values from the environment and from the files
of the session.

| Value | Source in the owner of OMP | Source in a server process |
|---|---|---|
| The id of the run | `rt.jobs` and the database. | The variable `WEZTERM_WORKER_RUN_ID`. See `extensions/agy-mod/mcp/server.cjs:65`. |
| The folder of the session | `rt.config.stateDir`. | The variable `WEZTERM_WORKER_SESSION_DIR`. See `extensions/agy-mod/mcp/server.cjs:60`. |
| The address of the owner | The field `rt.bridges`. | The variable `WEZTERM_WORKER_URL` and the token. See `extensions/agy-mod/mcp/server.cjs:41`. |
| The id of the pane of the main session | `rt.sourcePaneId`. | No source. The extension must pass the value in the field `env` of the config. See `extensions/lib/agy-mod.ts:114`. |

### 3. The files of the host API

A tool in a server process must not read `ctx`. The files below name the
values that a server process cannot get.

| File | Line | Value that the process cannot get |
|---|---|---|
| `extensions/worker-tools/spawn.ts` | 262 | `ctx.cwd`. The server process has its own working folder. |
| `extensions/worker-tools/spawn.ts` | 248 | `ctx.sessionManager.getSessionFile()`. |
| `extensions/worker-tools/resume.ts` | 109 | `ctx.sessionManager.getSessionFile()`. |
| `extensions/worker-tools/roster.ts` | 13 | `ctx.ui.notify`. The program of the backend has no such box. |

### 4. The files of the wake

The wake of the main session of OMP needs the host API. The host API lives in
the process of the host. So the server process cannot call it.

| File | Line | Call |
|---|---|---|
| `extensions/wezterm-worker.ts` | 133 | `pi.sendUserMessage(text, { triggerTurn: true })`. |
| `extensions/wezterm-worker.ts` | 136 | `pi.sendMessage(text, { deliverAs: "steer", triggerTurn: true })`. |
| `extensions/lib/runtime.ts` | 119 | The seam `sendToMainSession`. |

The server process must thus use the bridge. The bridge of the owner
holds a route for the observations. See `extensions/lib/claude-bridge.ts:119`.
The server already posts the report to that route. See
`extensions/agy-mod/mcp/server.cjs:181`. The owner reads the observation and
wakes the main session through the seam.

So a control tool of the main
session in a server process posts to the bridge. The owner does the wake.

### 5. The file of the lease and the file of the ownership

The lease of the session belongs to the host. See
`extensions/lib/session-lease.ts:41`. A server process cannot ask for the
lease of a session of OMP. The owner of the task must check the authority
before it runs the action. The route of the bridge holds the observation of the action.
The owner decides.

So the control tool of the main session in a server
process asks the owner through the bridge. The owner checks the
authority.

The check of the authority lives in `extensions/lib/authority.ts:24`. It is a
pure function. It reads no host. The server process can hold the same check.

### 6. The file of the config

The extension writes the config of the servers into the folder of the session.
See `extensions/lib/agy-mod.ts:136`. A main session of the backend has no
such folder today. The extension must create one, and it must write the
files of the server into it. The function `writeAgySessionFiles` writes the
files of the hooks and of the servers. A main session needs the servers only.

The function `agyMcpConfig` writes the file. See `extensions/lib/agy-mod.ts:114`.
The file names the server and the tool that the client loads with the key
`eager`. See `extensions/lib/agy-mod.ts:121`.

## The verdict for the question of the title

| Part | Verdict |
|---|---|
| The server of agy can expose control tools to the program. | VERIFIED. The program discovers the tools of the server and calls them. See `extensions/agy-mod/mcp/server.cjs:292` and `extensions/agy-mod/mcp/server.cjs:296`. |
| The server of agy can drive the main session of OMP. | VERIFIED. The server posts to the bridge of the owner. See `extensions/agy-mod/mcp/server.cjs:181` and `extensions/lib/claude-bridge.ts:119`. |
| The server of agy can wake the program of its own session. | No. The server holds no path that starts a turn. The methods of the protocol give a model call and a list of tools. See the table of Verdict 3. |
| The server of agy can use the host API of OMP. | No. The host API lives in the process of the host. The modules of the lib that need it are named in the table above. |
| A control tool of the main session can run in a server process. | Yes, with the six changes of the last section. The tool moves to `extensions/agy-mod/mcp/`. It takes its values from the environment and the files of the session. It posts to the bridge, and the owner does the wake and the check of the authority. |

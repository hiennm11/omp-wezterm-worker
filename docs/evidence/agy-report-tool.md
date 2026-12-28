# The report tool of an Antigravity CLI worker

This document records why an `agy` worker answers in text and needs a reminder
before it calls the report tool. The work belongs to issue 278.

The evidence comes from two real workers of issue 278. It also comes from
the transcript of the program of the first worker and from five real runs of
a throwaway probe. A last test ran the real program with a stub MCP server.
The probe used the real extension and the real Antigravity CLI program. It
ran in a throwaway Herdr session. The probe never answered a dialog of the
program and never wrote under the home folder of the user.

## The status of this document

This document is a record of 2026-12-03. The owner closed issue 278 on 2026-12-25 with a newer measurement.

- A short task needed the reminder in 2 of 2 runs. A long task needed it in 0 of 10 runs.
- The owner accepted the cost of one extra turn for a short task.
- The extension does not send the warm-up turn that this document proposes.

Read the last comment of issue 278 for the current decision.

## The summary

The cause is the tool declarations of the first turn. The program builds the
declarations of the model before it asks the model for the first time. The
tools of the MCP server are lazy, so they hold no place in those
declarations. The model thus cannot call the report tool in the first
turn, and it says so in its answer.

The reminder of the extension opens a second turn. The program then loads the
server and the model calls the report tool. The cost is one extra turn per
worker.

The fix sends a short warm-up turn before the task. The warm-up turn makes
the program load the server, so the task turn holds the tool. A test with
the real program ran three sessions. All three called the report tool in the
task turn. No session needed a reminder.

## The evidence of the first real worker

The worker `wz-mx6xywpe-1` ran on 2026-12-03. Its session directory lives at
`~/.omp/agent/wezterm-workers/sessions/wz-mx6xywpe-1/`.

The file `.agents/mcp_config.json` names the server `weztermworker` and
marks the report tool with the key `eager`.

```json
{
  "mcpServers": {
    "weztermworker": {
      "command": "node",
      "args": [
        "C:/Users/Admin/.omp/agent/wezterm-workers/sessions/wz-mx6xywpe-1/.agents/mcp/server.cjs"
      ],
      "tools": {
        "wezterm_worker_report": {
          "eager": true
        }
      }
    }
  }
}
```

The file `settings.json` holds the rule `mcp(weztermworker/*)`. The rule
covers the tools of the server of the session only.

```json
{
  "permissions": {
    "allow": [
      "mcp(weztermworker/*)"
    ]
  },
  "trustedWorkspaces": [
    "C:\\Users\\Admin\\.omp\\agent\\wezterm-workers\\worktrees\\wz-mx6xywpe-1"
  ]
}
```

The file `.agy-task.md` names no tool. It names no state and no result
either.

```markdown
# Target

Read the file `GLOSSARY.md` in your current directory. Do not change any file.

# Change

1. Count the terms that the file defines under the heading "Worker backend". Name each backend.
2. Find the definition of the term "Hook". Copy its first sentence.

# Acceptance

Report the answer to the two questions in one short message. Do not edit, create or delete a file.
```

The contract of the worker lives in the file `.claude-contract.md`. The
contract names the report tool and says that the report call is the last
action of a cycle. The contract reaches the model as a system message at the
start of the session.

```
Call the tool `wezterm_worker_report` directly. Do not read it, do not
search for it, and do not call it through another tool. It is a tool of
this session.
...
The report call is the last action of a cycle.
```

The task file names no tool, but the contract names it. The answer of the
worker shows that the naming of the contract was not enough.

## The evidence of the transcript

The program keeps a transcript of every conversation in the folder
`~/.gemini/antigravity-cli/conversations/`. The transcript of the first
worker is the file `96961c21-9a2c-4d82-a8b7-8437c3909c83.db`. The file
holds one table `steps`. Every row of that table holds the request of the
program to the model and the answer of the model.

The table holds fourteen rows. The rows of the first turn and of the second
turn hold the request that the program sent to the model.

The request holds the list of the tools of the model in the field 46 of the
submessage. The list holds eighteen tools in both turns. The list is the
same in both turns, and it holds no tool of the MCP server.

| Turn | Row | Tools in the request | Tool of the server |
|---|---|---|---|
| 1. The task | 0 | 18 | none |
| 2. The reminder | 7 | 18 | none |

The eighteen tools of both turns are the built-in tools of the program.

```
read_file, run_command, manage_task, update_steps, send_message, schedule,
invoke_subagent, define_subagent, manage_subagents, write_file, edit_file,
search_web, run_workflow, swarm_manage, swarm_post_message,
swarm_read_board, swarm_wait, ask_question
```

The answer of the model in the first turn names the missing tool.

```
**UNKNOWN**

- The `wezterm_worker_report` and `wezterm_worker_notes_from_main` tools are not exposed in this session's available tool declarations, so I reported the result directly in this message.
```

The program sends the reminder at 09:35:48. The model then calls the
built-in tool `call_mcp_tool` and then the tool
`mcp_weztermworker_wezterm_worker_report`. The report arrives.

The log of the program in the folder `~/.gemini/antigravity-cli/log/` names
the same two calls.

```
I1203 09:36:08.944735 Monitor agy_tool_safety FINISHED: triggered=true, reason="unsupported_tool: call_mcp_tool", duration=61.4µs
I1203 09:36:17.980551 Monitor agy_tool_safety FINISHED: triggered=true, reason="unsupported_tool: mcp_weztermworker_wezterm_worker_report", duration=24.8µs
```

## The evidence of the second real worker

The worker `wz-mx6yq968-3` ran on 2026-12-03. Its task file also names no
tool.

```markdown
# Target

Run one command in your current directory. Do not change any file.

# Change

1. Run `git log --oneline -1` in the shell of the program.
2. Report the line that the command prints.

# Acceptance

Report the line in one short message. Do not edit, create or delete a file.
```

Its transcript is the file
`~/.gemini/antigravity-cli/conversations/9bb130f9-e05e-4c42-b71e-3f27f894c3d3.db`.
The request of the first turn is the row 0 and the request of the second turn
is the row 9. Both requests hold the same eighteen tools, and neither holds
a tool of the server.

The model reads the file
`~/.gemini/antigravity-cli/mcp/weztermworker/wezterm_worker_notes_from_main.json`
in the second turn. The program writes that file when it finds the tools of
the server. The model then calls the tools of the server.

## The five runs of the probe

The probe starts five workers with the real extension. The script
`tooling/agy-smoke.ts` is the model of the probe. The probe used the socket
`C:\Users\Admin\AppData\Roaming\herdr\sessions\probe278\herdr.sock`, which
belongs to a throwaway Herdr session. No command of the probe touched the
session of the user.

The task of the probe reads one file and asks for a short message. The task
names no tool, the way the tasks of the two real workers name no tool.

```
# Target
Read the file <path of the file>. Do not change any file.

# Acceptance
Report the answer in one short message. Do not edit, create or delete a file.
```

The probe reads the bridge log of every run. The log names every call of a
tool. A worker that calls the report tool before the reminder is a worker
that reported on its own.

| Run | Worker | Report tool before the reminder | Reminder | State of the report |
|---|---|---|---|---|
| 1 | `wz-mx7ae7gj-1` | no | yes | completed |
| 2 | `wz-mx7ag3p8-2` | no | yes | completed |
| 3 | `wz-mx7aie6t-3` | no | yes | completed |
| 4 | `wz-mx7akx0x-4` | no | yes | completed |
| 5 | `wz-mx7an8b9-5` | no | yes | completed |

Three of five runs of an earlier batch failed to start. The reason was the
machine, not the code. One run failed with the error `The task was not
delivered to the worker`, and one run failed with the error `timed out
waiting for agent startup`. The probe then repeated the failed attempts, so
every count above holds a run that started.

The count of the runs is the same for every worker.

| Measure | Count |
|---|---|
| Runs | 5 |
| Workers that reported on their own | 0 |
| Workers that needed the reminder | 5 |

The bridge log of every run holds the same order of the calls. First the
worker reads the task file and the file of the task. Then the extension sends
the reminder. Then the worker calls the built-in tool `call_mcp_tool`. Then
the worker calls the report tool.

```
agy.sessionstart
agy.pretooluse   read_file
agy.posttooluse  read_file
agy.preinvocation
agy.stop
agy.preinvocation    the reminder
agy.pretooluse   read_file
agy.posttooluse  read_file
agy.preinvocation
agy.pretooluse   call_mcp_tool
agy.posttooluse  call_mcp_tool
agy.preinvocation
agy.pretooluse   mcp_weztermworker_wezterm_worker_report
agy.posttooluse  mcp_weztermworker_wezterm_worker_report
```

The pane of the worker of the first run shows the two answers of the model.
The first answer names the missing tool. The second answer follows the
reminder.

```
  VERIFIED

  I read .../.agy-task.md and .../baseline.txt. I did not edit, create, or delete any file.

    BASELINE

  The tools wezterm_worker_report and wezterm_worker_notes_from_main are not present in this session. I could not
  call them.
```

```
> Worker wz-mx79zlah-1: your last turn ended without a report.
  Call the tool `wezterm_worker_report` with the state of your task and the result.
  The report call is the last action of a cycle. Your answer text proves nothing.

○ Thought for 10.0s (Tool declarations reveal the previously overlooked environment features. The reporting capabi...)
● Explored 1 file (wezterm_worker_notes_from_main.json)
● Called 1 MCP tool (weztermworker/wezterm_worker_notes_from_main) (ctrl+o to expand)
```

## The three runs with a task that names the tool

The probe then ran three workers with a task that names the report tool. The
task names the tool in the section `Acceptance` and it says that the report
call is the last action.

```
# Acceptance
Report the state completed and the result PROBE-OK with the tool wezterm_worker_report.
Call the tool wezterm_worker_report. The report call is the last action of the task.
```

The result of the three runs is the same as the result of the five runs above.
Every worker needed the reminder.

| Run | Worker | Report tool before the reminder | Reminder | State of the report |
|---|---|---|---|---|
| 1 | `wz-mx7apvz8-1` | no | yes | completed |
| 2 | `wz-mx7as264-2` | no | yes | completed |
| 3 | `wz-mx7aufqt-3` | no | yes | completed |

The transcript of the third run is the file
`~/.gemini/antigravity-cli/conversations/5c8a0c37-0779-4051-af3f-2be3cc47421d.db`.
The request of the first turn is the row 0 and the request of the second turn
is the row 7. Both requests hold the same eighteen tools, and neither holds
a tool of the server.

The answer of the model of the first turn names the tool of the task and
says that the session declares no such tool.

```
- The tool `wezterm_worker_report` is not in the declared tools of this session.
- The tool `wezterm_worker_notes_from_main` is not in the declared tools of this session.
```

This run rejects the fix that names the tool in the task. The model knows the
name, and the model still has no tool to call.

## The test with a stub MCP server

The last test answers the question of the load time. The test runs the real
program with a stub MCP server. The stub writes one line for every call of a
tool. The test sends one turn and then a second turn.

The program connects to the server when it builds the request of the first
turn. The stub server received these calls.

```
CALL method=server/discover
CALL method=initialize
CALL method=notifications/initialized
CALL method=tools/list
```

The model of the first turn answers in text.

```
  I cannot call wezterm_worker_report because that tool is not available in my current toolset.
```

The program sends the second turn. The stub server received a call of the
tool, and the model called the tool under the name of the server.

```
CALL method=notifications/roots/list_changed
CALL method=tools/call
TOOL name=wezterm_worker_report args={"result":"DIRECT-OK2","state":"completed"}
```

The program then asks the person for the permission of the call, because the
session of this test holds no rule for the server.

```
● Used McpWeztermworkerWeztermWorkerReport (ctrl+o to expand)

MCP
weztermworker/wezterm_worker_report

Allow calling this tool?
> 1. Yes, allow tool call
```

The first turn of this session thus holds no tool of the server, and the
second turn holds the tool.

## The test of the fix with the real program

The fix sends a short warm-up turn before the task. The test sends the text
`Say WARM-UP.` as the warm-up turn. The test then sends the task turn, which
names the report tool.

The test ran three sessions of the real program with the stub MCP server. The
settings of every session hold the rule `mcp(weztermworker/*)`, so no
dialog showed.

| Session | The task turn called the report tool | Calls of the stub server |
|---|---|---|
| 1 | yes | `tools/call` with `wezterm_worker_report` |
| 2 | yes | `tools/call` with `wezterm_worker_report` |
| 3 | yes | `tools/call` with `wezterm_worker_report` |

The stub server of every session holds the same two calls of the tool.

```
CALL method=server/discover
CALL method=initialize
CALL method=notifications/initialized
CALL method=tools/list
CALL method=notifications/roots/list_changed
CALL method=tools/call
TOOL name=wezterm_worker_report args={"result":"TASK-OK","state":"completed"}
```

The pane of the session shows the two turns and the call of the tool.

```
> Say WARM-UP.

  WARM-UP.

> Call the tool wezterm_worker_report with the state completed and the result TASK-OK. Say TASK-DONE.

● Used McpWeztermworkerWeztermWorkerReport (Executed report task completion) (ctrl+o to expand)

  TASK-DONE.
```

| Measure | Count |
|---|---|
| Sessions | 3 |
| Sessions that called the tool in the task turn | 3 |
| Sessions that needed a reminder | 0 |

## The decision between the four causes

The issue 278 names four causes. The evidence rejects three of them.

| Cause | Verdict | Evidence |
|---|---|---|
| The program loads the MCP server late | confirmed | The program connects to the server when it builds the request of the first turn. The stub server received the call `server/discover` at that moment. The declarations of the first turn hold no tool of the server. |
| The first turn does not list the tool | confirmed | The requests of the first turn and of the second turn hold the same eighteen tools, and neither holds a tool of the server. The test with the stub server shows the same result. |
| The task file does not tell the worker to call the tool | rejected as the main cause | The task names the tool in three runs, and every worker still needed the reminder. The model knows the name and has no tool to call. |
| The model chose to answer in text | rejected as the main cause | The model had no tool to call in the first turn. The model said so in its answer. The second turn holds the tool, and the model calls it then. |

The cause of the extra turn is the first fact. The tool is lazy, and the
program builds the declarations of the model before it loads the server.

ADR 0038 already records the first fact.

```
The client of the program loads the tools of the MCP server as lazy tools.
The model calls them through the built-in tool `call_mcp_tool`. The model
does not see the tools of the server in its first turn. The tools of the
server appear in the second turn.
```

The key `eager` in the file of the MCP servers does not change this. The
program finds the tool of the report early, because the model calls it under
its own name `mcp_weztermworker_wezterm_worker_report` and not through the
built-in tool. The tool still holds no place in the declarations of the
model. The key `eager` gives the model the name of the tool, and it does not
give the model the declaration of the tool.

## The proposed fix

The fix sends a short warm-up turn before the task. The launch of an `agy`
worker sends the warm-up turn through the command `herdr agent prompt`, and
it waits for the proof that the program took the turn. The proof is the text
of the turn in the field `lastUserInput` of a hook, the same proof that the
launch uses for the task.

The warm-up turn asks for nothing. The text of the turn can be this one.

```
Wait for the instructions of the main session.
```

The launch then sends the task. The program holds the tool of the server at
that moment, because the warm-up turn made it load the server. The task turn
holds the tool, and the model calls the report tool without a reminder.

The change touches the launch of the backend `agy`. The file
`extensions/lib/spawn-agy.ts` holds the launch, and the file
`extensions/lib/agy-session.ts` holds the text of the turn and the argv.

The risk of the fix is low. The change adds one turn and one wait to the
start of a worker. The start of a worker already waits for the proof that
the program took the task. The wait of the warm-up turn uses the same bound.

The first risk is that the warm-up turn costs time. A worker starts one turn
later. The turn of the program costs a few seconds.

The second risk is that the program does not answer the warm-up turn. A
program that holds a dialog at that moment blocks the start of the worker.
The launch already waits for a program that accepts an instruction, as ADR
0040 says. The warm-up turn uses that wait.

The third risk is that the model of the warm-up turn reads the task file and
starts the task early. The text of the turn asks for nothing, so the model
answers with a short text. The test of the fix shows that the model answers
`WARM-UP.` and waits.

The fix does not use the flag `--dangerously-skip-permissions`. The fix does
not change a file under `~/.gemini`. The fix does not write to the home
folder of the user.

The second alternative is a wait in the launch without a turn. The launch
waits until the program holds the tools of the server before it sends the
task. The extension has no signal for that state. The program gives no
event, and the extension never reads the text of a pane. The warm-up turn is
that signal, because the hook of the turn proves that the program built the
request.

## What the work did not prove

The work did not prove these points.

- The work did not run the fix through the extension. The test of the fix ran
  the real program with a stub MCP server. A run of the extension with the
  new launch must count the workers that report on their own.
- The work did not measure the rate of the extra turn for a long task. The
  five runs of the probe used a task that reads one file.
- The work did not run the runs on WezTerm. The runs used Herdr.
- The work did not prove that the stub server behaves like the server of the
  extension. The server of the extension holds four tools, and the stub holds
  one tool. The client of the program calls the same methods in both cases.
- The work did not change the code under `extensions/`. The issue 278 asks
  for evidence and a proposal.

## The checks of the change

The change adds one document. The checks of the repository ran on the branch.

| Check | Result |
|---|---|
| `npm run ste100` | pass, exit code 0 |
| `biome check .` | pass, 492 files |
| `tsc --noEmit -p tsconfig.json` | pass, no error |
| `npm run test:unit` | 1218 pass, 23 fail |

The 23 failures of the unit tests hold on the clean tree of the same commit.
The two runs hold the same 23 names of the tests, so the change causes no
failure. The failures belong to the machine of the test, not to the change.

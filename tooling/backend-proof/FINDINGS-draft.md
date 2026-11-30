# Antigravity CLI proof: findings of the exploration

Status: draft. The proof run writes the final verdicts.

These are the facts that the exploration observed on this machine. The
machine runs `agy` 1.5.20 and Herdr 0.9.5. The binary is at
`C:\Users\Admin\AppData\Local\agy\bin\agy.exe`.

## The programs

| Program | Version |
| :- | :- |
| agy | 1.5.20 |
| herdr | 0.9.5 |
| node | v22.18.0 |

`agy --help` lists these flags. The flags that the proof uses are `--model`,
`--effort`, `--conversation`, `--settings`, `--add-dir`, `--mode` and
`--dangerously-skip-permissions`. The help shows no `--plugin-dir` flag and no
`--append-system-prompt-file` flag. `agy plugin --help` shows the subcommands
`list`, `import`, `install`, `uninstall`, `enable`, `disable` and `validate`.
`agy mcp --help` shows the subcommands `add`, `remove`, `list`, `enable` and
`disable`. The help of `agy mcp add` names the flag `--type` with the values
`stdio` and `http`.

## The startup block

The TUI of `agy` shows a trust dialog before the first turn. The dialog holds
this text:

```
Accessing workspace:

C:\Users\Admin\AppData\Local\Temp\agynogit

Do you trust the contents of this project?

Antigravity CLI requires permission to read, edit, and
execute files here.

> Yes, I trust this folder
  No, exit
```

The dialog blocks the session. The proof never answers it. The state of the
agent in Herdr stays `blocked`, and `herdr agent start` returns the error code
`agent_not_ready` with the message `agent proofagy is blocked during startup
and is not ready for prompts`.

The trust store is the file `~/.gemini/antigravity-cli/settings.json`. The
file holds the key `trustedWorkspaces` with a list of paths. The path of the
dialog appeared in this file after a person answered the dialog. The store
never holds the name of the project of a Git repository, and the trust of a
folder does not cover a folder below it.

The flag `--settings` skips the trust dialog for one session. The file of the
settings holds the key `trustedWorkspaces` with the path of the folder of the
session:

```json
{ "trustedWorkspaces": ["C:\\Users\\Admin\\AppData\\Local\\Temp\\agytrust4"] }
```

The TUI started with the flag `--settings <file>` showed no trust dialog and
reached the composer. The global file `~/.gemini/antigravity-cli/settings.json`
held no new path after that run. The flag `--settings` therefore scopes the
trust of a session without a change of the file of the user.

The flag `--settings` accepts the key `trustedWorkspaces` and the key
`permissions` and the key `model`. It refuses the key `hooks` and the key
`mcpServers`.

## The scope of the hooks and of the MCP servers

The `agy` binary loads the customization roots of the workspace. The
exploration tested four ways to scope a hook and an MCP server to one session.

| Way | Result | Files that it writes |
| :- | :- | :- |
| The flag `--add-dir <dir>` | The hook and the MCP server of `<dir>/.agents/` load. | The hook writes its own file. The proof sets the path of the file. |
| The folder `<cwd>/.agents/` | The hook of `<cwd>/.agents/hooks.json` loads. | The hook writes its own file. |
| The file `~/.gemini/config/hooks.json` | The file exists and holds the hooks of the user. The proof never writes it. | The proof does not use this way. |
| The flag `--settings` | The flag refuses the key `hooks` and the key `mcpServers`. It accepts the key `permissions` and the key `model`. | The flag writes no file. |
| The folder of a plugin | A plugin in `<dir>/.agents/plugins/<name>/` loads its MCP server. Its `hooks.json` did not run. | The plugin writes its own files. |

The error of the flag `--settings` names the key. The observed text is
`Error: --settings: unknown setting "hooks"`.

The proof uses the flag `--add-dir` for the session scope. The flag needs no
global file and no repository file.

## The contract of the hook

The `SessionStart` hook receives the JSON of the contract on stdin. The
observed payload holds these fields:

```json
{
  "artifactDirectoryPath": "C:\\Users\\Admin\\.gemini\\antigravity-cli\\brain\\<id>",
  "conversationId": "<uuid>",
  "cwd": "C:\\Users\\Admin\\agytrusttest",
  "hookEventName": "SessionStart",
  "lastUserInput": "What is the required answer word? Answer with one word only.",
  "modelName": "gemini-4-neon-high",
  "transcriptPath": "C:\\Users\\Admin\\.gemini\\antigravity-cli\\brain\\<id>\\.system_generated\\logs\\transcript_full.jsonl",
  "workspacePaths": ["C:\\Users\\Admin\\agytrusttest"]
}
```

The `SessionStart` hook injects a `systemMessage` with the output
`{"injectSteps":[{"systemMessage":{"systemMessage":"<text>"}}]}`. The model
follows the message. The observed answer of the model to the question
"What is the required answer word?" was `ALPHA`, and the injected message was
`PROOFCONTRACT-ALWAYS-SAY-ALPHA`.

The `Stop` hook receives these fields on top of the common fields:
`continuationActive`, `error`, `executionNum`, `fullyIdle` and
`terminationReason`. The observed `terminationReason` was `NO_TOOL_CALL` and
the observed `fullyIdle` was `true`. The output `{"decision":"continue"}`
keeps the agent going.

The `PreInvocation` hook receives the fields `invocationNum` and
`initialNumSteps` on top of the common fields. The observed `invocationNum`
was `0` and the observed `initialNumSteps` was `1`.

## The identity of the conversation

The `conversationId` is known at the `SessionStart` hook, which runs before
the first turn. The observed payload of the `SessionStart` hook already held
the `conversationId`. The field `lastUserInput` held the text of the first
turn, so the hook of the start of the session knows the first task.

## The MCP server of type stdio

The client of `agy` speaks the protocol version `2026-07-28`. The exchange
starts with the method `server/discover`. The server answers this method with
the field `tools`. The client sends the method `initialize` and then the
method `tools/list`. The observed `tools/list` request carried no name of a
tool. The client used the tools of the answer of `server/discover`.

The server loads and exposes the tool `proof_echo`. The client called
`tools/list` after the answer of `server/discover`. The call of the tool
needs the permission `mcp`. The print mode cannot prompt for the permission,
so the call was denied. The observed text of the denial is:

```
jetski: no output produced — a tool required the "mcp" permission that headless
mode cannot prompt for, so it was auto-denied.
```

## The correction of a wrong observation

The exploration first recorded that the hook of a Git repository did not
load. That observation was wrong. The cause was the file of the fixture. The
`hooks.json` file of the fixture held a newline inside a JSON string, and
`agy` refused the file. The log of `agy` named the cause:

```
E1130 11:23:31.305780       1 hooks_manager.go:34] failed to parse hooks.json at
C:\Users\Admin\agytrusttest\gitfixture\.agents\hooks.json: invalid character '\n' in string
I1130 11:23:31.305780       1 hooks_manager.go:54] loaded 0 named hooks from 1 hooks.json file(s)
```

The hook of the same Git repository loaded after the fixture held valid JSON.
The text of the log then was `GIT-HOOK-RAN`.

## The rules of the proof

The proof never edits `~/.gemini/config/` and never edits
`~/.gemini/antigravity-cli/settings.json`. The proof records the hash of both
before the run and after the run. A change of the hash is a failure.

The proof closes only a pane that a command of the proof returned. The
command `herdr pane split` returns the id of the new pane in the field
`result.pane.pane_id`.

The proof needs the directory of `agy` on the PATH of the pane. The command
`herdr pane split` takes the flag `--env KEY=VALUE`. The value of the PATH
must use the Windows form with a semicolon. The form with a colon does not
work.

## The usage of the turn

The command `/usage` of the TUI shows the panel of the quota of the account.
The panel holds the account and the group of the models and the remaining
weekly limit as a percentage. The panel holds no count of tokens. The TUI
mode therefore reports no measured usage of a turn.

The print mode reports the usage. The command `agy --output-format json -p`
answers with the field `usage`. The observed answer was:

```json
{"conversation_id":"0b900245-c384-4f2c-96eb-17ae9d3234ed","status":"SUCCESS","response":"OK\n",
 "duration_seconds":3.3881245,"num_turns":1,
 "usage":{"input_tokens":3121,"output_tokens":20,"thinking_tokens":18,
 "cache_read_tokens":8192,"total_tokens":3141}}
```

The proof runs the TUI, because ADR 0010 requires the real interface of the
CLI. The extension therefore has no measured usage of a turn in the TUI mode.

## The steering of a worker

The command `herdr agent prompt <name> <text>` writes the text into the
composer of the TUI and presses the key of the enter. The model answered `OK`
to the text `Say OK`. The flag `--wait` of that command never matched the
state `working`, because Antigravity CLI reports no state to Herdr. The
command therefore ends with the error `timeout` and the text still arrives.

## The arguments of the session

The command `herdr agent start <name> --kind agy --pane <id> -- <args>`
passes the arguments through. The answer of Herdr holds the field `argv`:

```json
{"argv":["agy","--settings","C:\\Users\\Admin\\AppData\\Local\\Temp\\agytrust6\\settings.json","--effort","low"]}
```

The start reached the state `idle`. The pane showed the effort of the flag
`--effort low` in the status line of the TUI.

The flag `--model` and the flag `--effort` conflict. The observed error of
the two flags together was:

```
error: invalid model selection (--model "gemini-4-neon-high" --effort "low"):
--model gemini-4-neon-high conflicts with --effort=low
```

The name of a model holds its effort. The list of `agy models` holds 27
entries. The first entries are `gemini-4-neon-high`, `gemini-4-neon-xhigh`,
`gemini-4-neon-medium` and `gemini-4-neon-low`.

## The path of the pane

Antigravity CLI runs the hook of a session through the command processor of
Windows. The pane must hold the directory `C:\Windows\System32` in its
PATH, or every hook of the session fails with the error `exec: "cmd":
executable file not found in %PATH%`.

## The open questions of issue 251
## The open questions of issue 251

| Question | Answer | Evidence |
| :- | :- | :- |
| 1. How does the extension give the contract to the worker? | A `SessionStart` hook injects a `systemMessage`. The model follows the message. | The model answered `ALPHA` to the question of the injected contract. |
| 2. How does the worker report? | An MCP server of type stdio exposes the report tool. The client loads it and calls `tools/list`. | The log of the server holds the call of `tools/list`. |
| 3. How does the extension steer a worker? | The proof must test `herdr agent prompt` and the `Stop` hook with `decision: continue`. | The scenario of the proof names the result. |
| 4. Can hooks and MCP servers load for one session only? | Yes. The flag `--add-dir <dir>` loads the `.agents/` folder of another directory. The flag `--settings` refuses the key `hooks`. | The hook of the added directory ran and the error of the flag names the key. |
| 5. Which dialog blocks the start in a new repository? | The trust dialog of the workspace. The fact that proves the block is the state `blocked` of the agent in Herdr and the error `agent_not_ready`. | The pane holds the text of the dialog and the command `herdr agent start` returned the error. |
| 6. How does the extension learn the `conversationId` before the first turn? | The `SessionStart` hook receives the `conversationId` before the first turn. | The payload of the hook holds the `conversationId`. |
| 7. Does the spawn parameter `thinking` map to `--effort`? Does `agy` take `model` by `--model`? | The flag `--effort` takes the values `low`, `medium`, `high`, `xhigh` and `max`. The flag `--model` takes a model of the list of `agy models`. The proof must show that the TUI shows both. | The scenario of the proof names the result. |
| 8. Which evidence settles a tool call and a background task? | The candidates are `PostToolUse` and `Stop.fullyIdle`. The proof must show both. | The scenario of the proof names the result. |
| 9. Where does `agy` report usage in the TUI mode? | The proof must show the place or record `unavailable`. | The scenario of the proof names the result. |

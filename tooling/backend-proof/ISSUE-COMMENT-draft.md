# The proof of Antigravity CLI

The proof ran against the real `agy` 1.5.20 and the real Herdr 0.9.5 on this
machine. The evidence directory holds the raw observations, the verdicts and
the versions of the programs.

## The programs

| Program | Version |
| :- | :- |
| agy | 1.5.20 |
| herdr | 0.9.5 |
| node | v22.22.3 |

## The scenarios

| Scenario | Verdict | The evidence of the scenario |
| :- | :- | :- |
| scope | pass | The flag `--add-dir` loads the hook and the MCP server of the added folder. The flag `--settings` refuses the key `hooks`. The help of `agy` shows no flag `--plugin-dir`. |
| contract | pass | The `SessionStart` hook injects a `systemMessage` and the model answered `ALPHA`. The log of the hook holds the JSON of the contract on stdin. |
| report | pass | The client sent `server/discover`, `initialize` and `tools/list` to the local MCP server. |
| identity | pass | The `SessionStart` hook named the `conversationId` before the first turn and held the text of the first turn in `lastUserInput`. |
| prompt-delivery | pass | The hook saw the whole text with its line breaks in `lastUserInput`. |
| steering | pass | The `Stop` hook ran at the end of the turn and held the field `continuationActive`. |
| startup-block | pass | The pane holds the trust dialog. The command `herdr agent start` refused the agent with the error `agent_not_ready`. The `SessionStart` hook never ran in that session and ran in the session that trusts the folder. |
| permission | pass | The `PreToolUse` hook with the decision `ask` raised a prompt in the pane. The proof never answered it. |
| execution | pass | The `PostToolUse` hook ran two times. The `Stop` hook held the field `fullyIdle` with the value `true`. |
| resume | pass | The flag `--conversation` restored the session and the restored session loaded the same hooks. |
| model-effort | pass | The command `agy models` listed 27 models. The flag `--model` worked and the flag `--effort low` worked. The two flags together fail, because the name of the model holds the effort. |
| usage | pass | The command `/usage` shows the panel of the quota of the account. The panel shows no count of tokens. |
| argv | pass | The answer of `herdr agent start` holds the field `argv` with the arguments of the session. The start reached the state `idle` and the pane showed the effort of the flag `--effort low`. |

The hash of `~/.gemini/config/hooks.json` and of
`~/.gemini/antigravity-cli/settings.json` did not change during the run. The
runner records the hash before the run and after the run.

## The answers to the open questions of issue 251

### 1. How does the extension give the contract to the worker?

A `SessionStart` hook injects a `systemMessage`. The output of the hook is
`{"injectSteps":[{"systemMessage":{"systemMessage":"<text>"}}]}`. The model
follows the message. The observed answer of the model was `ALPHA`.

Evidence: the scenario `contract`, the sources `contract.answer` and
`contract.hook-input`.

### 2. How does the worker report?

An MCP server of type stdio exposes the report tool. The client of `agy`
speaks the protocol version `2026-07-28` and starts with the method
`server/discover`. The answer of that method holds the tools. The client then
calls `tools/list`.

The call of the tool needs the permission `mcp`. The print mode cannot ask
for that permission, so the call was denied. The TUI mode asks the person.

Evidence: the scenario `report`, the source `report.mcp`.

### 3. How does the extension steer a worker?

The command `herdr agent prompt <name> <text>` writes the text into the
composer of the TUI and presses the key of the enter. The model answered
`OK` to the text `Say OK`. The flag `--wait` of that command never matched
the state `working`, because `agy` reports no state to Herdr. The command
therefore ends with the error `timeout` and the text still arrives.

The `Stop` hook with the output `{"decision":"continue"}` keeps the agent
going. The field `continuationActive` shows that the agent continues.

Evidence: the scenario `steering`, the sources `steering.pane` and
`steering.stop`.

### 4. Can hooks and MCP servers load for one session only?

Yes. The flag `--add-dir <dir>` loads the `.agents/hooks.json` and the
`.agents/mcp_config.json` of another folder. The flag writes no global file
and no file of the repository. The flag `--settings` refuses the key
`hooks` and the key `mcpServers`, so it cannot carry the hooks.

The flag `--settings` carries the key `trustedWorkspaces`. It skips the trust
dialog for one session, and the file `~/.gemini/antigravity-cli/settings.json`
stays the same.

Evidence: the scenario `scope`, the sources `scope.add-dir`,
`scope.add-dir.mcp` and `scope.settings`.

### 5. Which dialog blocks the start in a new repository?

The trust dialog of the workspace. The pane holds the text `Do you trust the
contents of this project?`.

The fact that proves the block is the error `agent_not_ready` of the command
`herdr agent start`. The state of the agent in Herdr stays `blocked`. The
`SessionStart` hook never runs in that session, and the hook runs in the
session that trusts the folder. The difference proves the block.

Evidence: the scenario `startup-block`, the sources `startup-block.pane`,
`startup-block.start`, `startup-block.hooks` and `startup-block.trusted`.

### 6. How does the extension learn the `conversationId` before the first turn?

The `SessionStart` hook receives the `conversationId` on stdin. The hook runs
at the first turn, before the model of that turn starts. The hook therefore
knows the id and the text of the first task in the field `lastUserInput`.

Evidence: the scenario `identity`, the source `identity.session-start`.

### 7. Does the spawn parameter `thinking` map to `--effort`? Does `agy` take `model` by `--model`?

The flag `--effort` takes the values `low`, `medium`, `high`, `xhigh` and
`max`. The flag `--model` takes a model of the list of `agy models`. The
command `agy models` lists 27 entries.

The two flags conflict. The error of the two flags together is `error:
invalid model selection (--model "gemini-4-neon-high" --effort "low"):
--model gemini-4-neon-high conflicts with --effort=low`. The name of a model
holds its effort. The spawn parameter `thinking` therefore maps to `--effort`
alone, and the spawn parameter `model` maps to `--model` alone.

The pane showed the effort of the flag `--effort low` in the status line of
the TUI.

Evidence: the scenario `model-effort`, the sources `model-effort.models`,
`model-effort.model`, `model-effort.effort` and `model-effort.both`.

### 8. Which evidence settles a tool call and a background task?

The hook `PostToolUse` settles a tool call. It ran two times for one turn
that read one file. The hook `Stop` settles the turn and holds the field
`fullyIdle`. The value of `fullyIdle` was `true` when no background task ran.

The proof did not run a background command that outlives the turn, so the
value of `fullyIdle` for a running background task is not known.

Evidence: the scenario `execution`, the source `execution.events`.

### 9. Where does `agy` report usage in the TUI mode?

The command `/usage` of the TUI shows the panel of the quota of the account.
The panel holds the account, the group of the models and the remaining
weekly limit as a percentage. The panel holds no count of tokens.

The TUI mode therefore reports no measured usage of a turn. The print mode
reports the usage. The command `agy --output-format json -p` answers with the
field `usage` and the fields `input_tokens`, `output_tokens`,
`thinking_tokens`, `cache_read_tokens` and `total_tokens`.

The extension therefore has no measured usage of a turn for a worker of
`agy`, unless the extension reads the file of the session.

Evidence: the scenario `usage`, the sources `usage.panel` and
`usage.after-turn`.

## The facts that the extension needs

The pane of a worker of `agy` must hold the directory
`C:\Windows\System32` in its PATH. Antigravity CLI runs the hooks of a
session through the command processor of Windows. Without that directory every
hook of the session fails with the error `exec: "cmd": executable file not
found in %PATH%`.

The binary of `agy` is at `C:\Users\Admin\AppData\Local\agy\bin\agy.exe`. The
directory of the binary must come first in the PATH of the pane.

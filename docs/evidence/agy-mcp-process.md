# The process of an MCP server of an Antigravity CLI session

This document answers one question. When does the program `agy` start the MCP
server of a session, and when does it stop that server?

The evidence comes from three sources:

- the code of this repository.
- the built-in skill of the local install of the program.
- the log file of a probe server that ran inside the program.

The probe ran in a temporary folder. The folder is
`C:/Users/Admin/AppData/Local/Temp/agy-mcp-probe`. The document marks every
claim without a file and a line as `[INFERENCE]`.

## The status of this document

This document is a record of 2026-12-15. The line numbers belong to the commit `ac2c297`.
The probe folder no longer exists.

## The probe server

The probe server is the file `server.cjs` of the temporary folder. It copies
the shape of the file `extensions/agy-mod/mcp/server.cjs` of this repository.
It uses the stdio protocol and the plain library of node.

The server exposes one tool. The tool is named `probe_ping`. It takes no
argument. It answers with the text `pong`.

The server writes one JSON line into the file `probe.log` at these moments:

- the start of the process.
- the end of the input.
- the exit of the process.
- each call of the tool.

The start line holds the time, the process id, the current directory, the
values of `ANTIGRAVITY_CONVERSATION_ID`, `HERDR_PANE_ID` and `HERDR_ENV`, and
the names of all variables that start with `ANTIGRAVITY_`, `AGY_` or
`HERDR_`.

## The configuration of the server

The program loads the MCP servers of a session from the file
`.agents/mcp_config.json` of a folder of the workspace. The file of the
temporary folder holds the server `probe`.

```json
{
  "mcpServers": {
    "probe": {
      "command": "node",
      "args": ["C:/Users/Admin/AppData/Local/Temp/agy-mcp-probe/server.cjs"]
    }
  }
}
```

The built-in skill of the local install of the program names the same file.
See
`C:/Users/Admin/.gemini/antigravity-cli/builtin/skills/agy-customizations/docs/mcp_servers.md`,
in the section "Configuration File (`mcp_config.json`)". That section names
the key `mcpServers` and the keys `command`, `args` and `env` of a server of
the type stdio.

The program finds the file in the current folder of the session. The runs
below disagree about the flag `--add-dir`. The run `O` loaded the server of the
added folder. The run `J` did not load it. The cause of the difference is unknown. The extension of this repository puts the file in the
session directory and passes that directory with the flag `--add-dir`. See
`extensions/lib/agy-mod.ts:137` and `extensions/lib/agy-session.ts:187`.

The evidence for the rule about the current folder:

- The run `O` started the program in the folder `D:\repos\omp-wezterm-worker`.
  The flag `--add-dir` named the folder of the probe. The server started. Its
  line shows the current directory `D:\repos\omp-wezterm-worker`.
- The run `J` started the program in the folder `agy-mcp-probe`. The flag
  `--add-dir` named the folder `agy-mcp-probe2`. The server of the folder
  `agy-mcp-probe` started. The server of the folder `agy-mcp-probe2` did not
  start.
- The run `K` started the program in the folder `agy-mcp-probe/sub`. The
  folder `agy-mcp-probe` holds the file `.agents/mcp_config.json`. No server
  started. The program does not read the file of a parent folder.

## The settings of the session

The program reads the settings of a session from the flag `--settings`. The
flag holds a file or an inline JSON object. See the output of the command
`agy --help` for the flag `--settings`.

The file `settings.json` of the temporary folder holds one allow rule for the
tool of the probe. The file holds no other rule.

```json
{
  "permissions": {
    "allow": ["mcp(probe/*)"]
  },
  "trustedWorkspaces": ["C:\\Users\\Admin\\AppData\\Local\\Temp\\agy-mcp-probe"]
}
```

The extension of this repository builds the same rule for its own server. See
`extensions/lib/agy-session.ts:121`. The rule of the extension is
`mcp(weztermworker/*)`.

The run `L` used no settings file. The program denied the call of the tool.
The program printed this text.

```text
jetski: no output produced — a tool required the "mcp" permission that headless mode cannot prompt for, so it was auto-denied. Add an allow-rule under permissions.allow in settings.json (e.g. mcp(<target>)). Alternatively, re-run with --dangerously-skip-permissions to auto-approve all tools.
```

## Run A: a prompt with no call of the tool

The command of the run was:

```text
agy --settings settings.json -p "Reply with exactly: A"
```

The program printed `A`. The exit code of the command was `0`.

The command started at `2026-12-15T05:35:35.417Z`. The program ended at
`2026-12-15T05:35:41.707Z`.

The file `probe.log` held these lines.

```text
{"time":"2026-12-15T05:35:38.532Z","event":"start","pid":60196,"cwd":"C:\\Users\\Admin\\AppData\\Local\\Temp\\agy-mcp-probe","conversationId":null,"herdrPaneId":"wH:p11","herdrEnv":"1","variableNames":["HERDR_BIN_PATH","HERDR_ENV","HERDR_PANE_ID","HERDR_SOCKET_PATH","HERDR_TAB_ID","HERDR_WORKSPACE_ID"]}
{"time":"2026-12-15T05:35:41.471Z","event":"stdin-end","pid":60196,"rest":""}
{"time":"2026-12-15T05:35:41.474Z","event":"exit","pid":60196,"code":0}
```

The server started although the prompt made no call of the tool. The server
started `3.115` seconds after the command started. The server lived `2.942`
seconds, from the start line to the exit line.

## Run B: a prompt with one call of the tool

The command of the run was:

```text
agy --settings settings.json -p "Call the tool probe_ping exactly one time. Then reply with exactly: B"
```

The program printed `B`. The exit code of the command was `0`.

The command started at `2026-12-15T05:35:44.624Z`. The program ended at
`2026-12-15T05:36:02.216Z`.

The file `probe.log` held these lines.

```text
{"time":"2026-12-15T05:35:47.800Z","event":"start","pid":40340,"cwd":"C:\\Users\\Admin\\AppData\\Local\\Temp\\agy-mcp-probe","conversationId":null,"herdrPaneId":"wH:p11","herdrEnv":"1","variableNames":["HERDR_BIN_PATH","HERDR_ENV","HERDR_PANE_ID","HERDR_SOCKET_PATH","HERDR_TAB_ID","HERDR_WORKSPACE_ID"]}
{"time":"2026-12-15T05:35:57.733Z","event":"call","tool":"probe_ping","args":{},"pid":40340,"cwd":"C:\\Users\\Admin\\AppData\\Local\\Temp\\agy-mcp-probe"}
{"time":"2026-12-15T05:36:01.492Z","event":"stdin-end","pid":40340,"rest":""}
{"time":"2026-12-15T05:36:01.494Z","event":"exit","pid":40340,"code":0}
```

The server started `3.176` seconds after the command started. The call of the
tool came `9.933` seconds after the start line. The server lived `13.694`
seconds, from the start line to the exit line.

The server started before the first call of the tool. The start line came
`9.933` seconds before the call line.

The server exited `3.759` seconds after the call of the tool. The line of the
end of the input came `3.759` seconds after the call line.

## The variables of the session

The server read the values of `HERDR_PANE_ID` and `HERDR_ENV`. The value of
`HERDR_PANE_ID` was `wH:p11`. The value of `HERDR_ENV` was `1`.

The value of `HERDR_PANE_ID` in the environment of this worker was also
`wH:p11`. The two values are equal.

The server could not read `ANTIGRAVITY_CONVERSATION_ID`. The value of the
variable was absent, so the line of the server holds `null`. The list of the
names of the variables holds no name that starts with `ANTIGRAVITY_` and no
name that starts with `AGY_`. The environment of this worker holds the same
six names. The program `agy` did not add a variable with such a name.

The list of the names of the variables holds these names.

```text
HERDR_BIN_PATH
HERDR_ENV
HERDR_PANE_ID
HERDR_SOCKET_PATH
HERDR_TAB_ID
HERDR_WORKSPACE_ID
```

## The answers

The table holds the answers to the questions of the task.

| Question | Answer |
|---|---|
| Did the server read `ANTIGRAVITY_CONVERSATION_ID`? | No. The variable was absent. The line holds `null`. |
| Did the server read `HERDR_PANE_ID`? | Yes. The value was `wH:p11`. |
| Did the server read `HERDR_ENV`? | Yes. The value was `1`. |
| Was the value of `HERDR_PANE_ID` equal to the value of this worker? | Yes. Both values were `wH:p11`. |
| How long did the server live in run A? | `2.942` seconds. |
| How long did the server live in run B? | `13.694` seconds. |
| Did the server start before the first call of the tool? | Yes. The start came `9.933` seconds before the call. |
| When did the server start? | At the start of the session, before any call of a tool. |
| When did the server exit? | At the end of the session, when the program closed its input. |

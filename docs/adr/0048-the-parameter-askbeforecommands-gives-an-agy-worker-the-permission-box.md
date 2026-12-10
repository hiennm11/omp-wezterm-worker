# The parameter askBeforeCommands gives an agy worker the permission box

Status: accepted design. The owner chose these decisions on 2026-12-10.

## Context

ADR 0041 lets the orchestrator answer the permission box of a worker of the
Antigravity CLI. The extension finds the box in the pane and the orchestrator
answers it with `wezterm_worker_answer_permission`.

A real run showed that an isolated worker in the mode `auto` never shows that
box. Four probes on Antigravity CLI 1.5.28 ran shell commands in the mode
`auto`. The program approved every command, and no box appeared. The rule of
ADR 0041 then had nothing to answer.

A manual run used a file of settings that holds the rule
`permissions.ask: ["command(*)"]`. The box appeared for a shell command. The
box has four numbered items. The key `enter` chooses item 1, and the key `4`
chooses item 4.

The extension writes the file of settings of a session in `agySettings`, in
the file `extensions/lib/agy-session.ts`. That file held only the rule
`permissions.allow: ["mcp(weztermworker/*)"]` and the key
`trustedWorkspaces`.

## The decision

### The spawn accepts the parameter

The spawn tool accepts the optional boolean parameter `askBeforeCommands`.
The parameter is `false` when the caller gives no value.

When the parameter is `true`, `agySettings` also writes
`permissions.ask: ["command(*)"]`. The rule `allow` for the report tools
stays in the file.

A call without the parameter writes exactly the same JSON as before. A test
compares both outputs.

### The rule does not block the report tools

The documentation of the program says that a rule `ask` beats a rule `allow`
(Deny > Ask > Allow). The rule `command(*)` names the kind `command`. The
rule `allow` for the report tools names the kind `mcp`. The extension
therefore expects that `command(*)` does not match the report tools.

A test reads the settings file and shows that the file holds both rules.

### The refusals

A worker of the backend `omp` or the backend `claude` refuses the parameter.
The refusal happens before any pane opens. The message names the parameter
and the backend.

The parameter `askBeforeCommands` and the parameter `bypassPermissions`
conflict. The first shows a box for every shell command. The second removes
every box. The spawn refuses the two together before any pane opens. The
message names both parameters. The check also covers the values that a preset
gives.

### The parameter needs no worktree

The parameter does not need an isolated worktree. The rule only adds a box,
so it removes no guard of the person. The rule of ADR 0047 for the bypass
does not apply.

### The other places

A preset accepts the field `askBeforeCommands`. The value of the call wins
over the value of the preset.

The job keeps the choice. The database keeps the field, so a restart of the
owner reads the choice of the run.

A resume of an agy worker writes the settings of the session again with the
choice of its source run.

The reply of the spawn names the choice. The line reads
`askBeforeCommands: on`.

The monitor of ADR 0041 stays as it is. It watches the pane for the box.

## What is lost

A worker with the parameter waits for the orchestrator at each shell command.
The worker is slower, and an orchestrator that does not answer blocks it.

## Tradeoffs

The parameter is opt in. A worker without the parameter runs as before, and
the mode `auto` approves its commands without a box.

The rule `command(*)` covers every shell command. The extension has no
narrower rule, so the orchestrator answers a harmless command as well.

## Assumptions and unknowns

The extension cannot run the real program in its tests. These points are
assumptions:

- The rule `ask` beats the rule `allow` in the real program, as the
  documentation of the program says. No test against the real program shows
  that `command(*)` leaves the MCP report tools alone.
- A worker with the rule `ask` shows the box of a shell command in the same
  form that ADR 0041 describes.

A test against the real program must show both points. The owner decides then.

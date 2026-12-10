# An agy worker can bypass permissions

Status: accepted design. The owner chose these decisions on 2026-12-10.

## Context

ADR 0038 and ADR 0041 say that the extension never uses the flag
`--dangerously-skip-permissions` for a worker of the Antigravity CLI. The
worker keeps the permission rules of the user. The program asks the person
for the permission of each call that no rule covers.

The owner answered each permission box by hand. The box of a shell command
arrives in the pane of the worker, as ADR 0041 describes.

The program `agy` 1.5.27 has the flag `--dangerously-skip-permissions`. The
help of the program and the documentation of the program say that the flag
approves every tool permission request. The flag removes the box of a shell
command, of a file edit and of a tool of an MCP server.

The flag keeps the rules of the user. A rule with the value `deny` and a rule
with the value `ask` still apply when the flag is on. The flag approves only
the calls that no rule covers.

The key `defaultMode` does not exist in the flag `--settings`. The mode keys
of the file of the settings are `agentMode` and `toolPermission`. The owner
therefore uses the flag and no setting.

The flag `--sandbox` has no effect on this host. Windows 10 has no support
for it. The extension never passes that flag.

No source states the effect of the flag on the trust dialog of the program.

## The decision

### The spawn accepts the parameter

The spawn tool accepts the optional boolean parameter `bypassPermissions`.
The parameter is `false` when the caller gives no value.

The parameter belongs to a worker of the Antigravity CLI only. A spawn that
gives the parameter with the backend `omp` or the backend `claude` is refused
before any pane opens. The message names the parameter and the backend.

A preset of the configuration file accepts the field `bypassPermissions`.
The value of the call wins over the value of the preset.

The reply of the spawn names the bypass. The line reads
`bypassPermissions: on`. The line appears next to the line `advisor: on`.

### The worker runs in a worktree of its own

A worker with the bypass runs in an isolated worktree. A spawn that gives the
parameter with a resolved isolation of false is refused before any pane opens.
The message names the parameter and the reason.

The resolved isolation is the value of the call parameter `isolated` or else
the value `isolated` of the configuration file.

The worktree keeps a mistake of the worker inside the worktree. The worker
never edits the checkout of the user.

### The program starts with the flag

The launch of a worker with the bypass passes the flag
`--dangerously-skip-permissions` to the program. The argv holds no other new
value.

The choice lives on the job of the run. A run without the field asks for no
bypass. The database keeps the field, so a restart of the owner reads the
choice of the run.

### A resume keeps the choice

A resume of a worker with the bypass passes the flag again. The resume reads
the choice from the source run.

### The monitor reads no pane

The monitor of a worker with the bypass does not watch for a permission box.
The program shows no box, so a read of the pane costs a command of Herdr for
nothing. The watch of the box stays for a worker without the bypass.

### The rules of the user still apply

The flag approves only the calls that no rule of the user covers. A rule with
the value `deny` and a rule with the value `ask` still apply. The extension
adds no rule of its own.

The extension keeps its handling of the trust dialog. The extension never
answers the trust dialog of the program.

## What is lost

The person no longer sees the box of a shell command of a worker with the
bypass. The worker runs a command that writes outside its worktree without a
question.

The rule of the orchestrator of ADR 0041 covers a box. A worker with the
bypass shows no box, so the rule never applies to that worker.

The orchestrator of ADR 0041 cannot answer a box of a worker with the
bypass. That worker needs no answer.

The extension gives no notice of a call of a worker with the bypass. The
notice of ADR 0041 comes from the text of the pane, and a worker with the
bypass has no box in its pane.

## Tradeoffs

The worker with the bypass is faster, because it waits for no person. The
owner loses the control over each call of that worker.

The worktree limits a mistake to the worktree. A command of the worker can
still reach the network or a file outside the worktree.

The rule of the orchestrator of ADR 0041 is guidance, and the extension
cannot make the orchestrator follow it. The bypass removes the box that the
guidance needs.

The monitor reads no pane of a worker with the bypass. The owner sees no box
of that worker in the pane of the person either.

## Not decided

### The effect of the flag on the trust dialog

No source states the effect of the flag on the trust dialog of the program.
The extension keeps its current handling of that dialog. A worker with the
bypass may still wait at the trust dialog.

A test against the real program must show the effect of the flag on that
dialog. The owner decides then.

### The rules of a file of settings

The behaviour of a rule with the value `ask` and of a rule with the value
`deny` in a file of the settings is unknown for each kind of box. The
documentation of the program says that such a rule still applies when the
flag is on. No observation shows the behaviour for the box of a shell
command, for the box of a file edit and for the box of a tool of an MCP
server.

A test against the real program must show the behaviour of each kind of box.
The owner decides then.

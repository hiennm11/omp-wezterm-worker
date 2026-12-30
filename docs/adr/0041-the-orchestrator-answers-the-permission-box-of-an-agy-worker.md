# The orchestrator answers the permission box of an agy worker

Status: accepted design. The owner chose these decisions on 2026-12-03.

## Context

ADR 0038 gives a worker of the Antigravity CLI the permission rules of the
user. The extension never uses the flag `--dangerously-skip-permissions`. The
program asks the person for the permission of each call that no rule covers.

ADR 0047 replaces that rule for a worker that opts in. A worker with the
parameter `bypassPermissions` runs with the flag, so it shows no box. The
rule of this ADR then has no box to answer.

2026-12-10: A worker in the mode `auto` shows no box unless the settings hold
the rule `ask`. ADR 0048 adds the spawn parameter `askBeforeCommands` as the
way to get a box.

The section "The permissions" of ADR 0038 shows that the proof of issue 253
saw a person answer a permission. The person answered for each tool call in
the TUI.

The point "no permission event" of ADR 0038 says that the first release
creates no permission event for this backend. It says that the only evidence
of a request is the text of the pane. It says that ADR 0010 holds that the
text of a pane proves nothing. It asks issue 256 to run a probe before the
release adds a permission event.

The probe of issue 256 ran. The update of issue 256 in ADR 0038 shows the
rule of the key `permissions` in the file of the settings of the session. That
rule covers the tools of the MCP server of the session. It covers no shell
command of the worker. Comment 7269736564 shows that the key `permissions`
exists in the flag `--settings`.

The owner saw the box of a shell command in a real pane on 2026-12-03.
Antigravity CLI 1.5.22 ran in that pane. The observation of 2026-12-03 holds
these facts.

- A worker that runs a shell command that no rule covers makes the program
  show a box.
- The box holds the line "Requesting permission for:", the command, the
  question "Run this command?" and four numbered items.
- Item 1 reads "Yes, run command". Item 2 lets the prefix of the command run
  for the conversation. Item 3 lets the prefix run and writes it to the
  `settings.json` of the user. Item 4 reads "No, cancel".
- The key `Enter` selected item 1, and the command then ran.
- The program asks again for each new form of a command, for example `git log`
  and then `git -C <folder> log`.
- The status of the worker said "0 open call(s), cycle closed" while the box
  waited. The extension saw no box. The worker waited for a person.
- The default directory of the shell of a worker is the session directory. The
  working folder of the program is the worktree.

Issue 278 holds two more observations of the same box. Comment 7366056979
says that a worker ran a command after the person answered the box. Comment
7366070692 says that the first `git log` ran in the session directory and
failed, and that the second command `git -C <worktree> log` caused a second
box.

## The decision

### The extension finds the box

The extension reads the pane of a worker of the Antigravity CLI at the poll
interval. It looks for the line "Requesting permission for:" and for the
question "Run this command?".

A read of the pane that holds both texts shows a box. The extension records
the text of the command of that box.

The state of the worker becomes "waits for a permission". The status of the
worker names that state.

The extension creates one notice for each box. A poll that sees the same box
again creates no second notice.

Evidence: the observation of 2026-12-03. The box holds the line and the
question, and the status of the worker showed no sign of the box while it
waited. Comment 7269429484 holds nothing about a request of a shell command.
The proof of issue 253 names no other source.

### The orchestrator answers the box

The extension never answers the box by itself. The orchestrator answers it
with a new tool.

The tool is `wezterm_worker_answer_permission`. It takes the id of the
worker, the decision and the text of the command that the orchestrator saw.

The decision is `allow_once` or `deny`. No other value exists. The tool
answers a worker of the Antigravity CLI only.

Evidence: ADR 0010 says that the person answers a native request in the pane.
ADR 0038 says that the extension never answers the prompt of the program. The
owner chose this on 2026-12-03.

### The tool refuses an answer to another box

The tool refuses when the box is gone. The tool refuses when the command of
the pane differs from the given text of the command.

The tool reads the pane again before it answers. It compares the command of
the box with the text that the orchestrator gave.

Evidence: the observation of 2026-12-03. The program asks again for each new
form of a command, so the box can change between the notice and the answer.

### The two decisions

The decision `allow_once` sends the key that selects item 1. The decision
`deny` sends the key that selects item 4.

No decision sends the key that selects item 2 or item 3. Item 3 writes to the
`settings.json` of the user, so that file would change for every later
session of the program.

Evidence: the observation of 2026-12-03. The key `Enter` selected item 1 and
the command ran. The amendment of 2026-12-10 shows the key of item 4.

### The rule of the orchestrator

The orchestrator lets a command run when the command only reads and stays in
the worktree.

The orchestrator denies a command that writes outside the worktree, that
erases, that uses the network, or that reads a secret such as a `.env` file.

The orchestrator reports each denial to the owner.

This rule is guidance for the orchestrator. It must live in the skill
document `skills/wezterm-omp-pane-ops/SKILL.md`. It is not code of the
extension.

Evidence: the observation of 2026-12-03. The command in the session
directory failed, and the path of the worktree was not in the task. The owner
chose this rule on 2026-12-03.

### The first release covers Herdr

The first release of the tool covers Herdr. The path of WezTerm stays under
the last section of this ADR.

Evidence: the owner chose this on 2026-12-03. The observations of 2026-12-03
name no runtime, and comment 7366070692 says that the shell directory of
WezTerm is unknown.

### The task file names the worktree

The file of the task of a worker of the Antigravity CLI names the path of the
worktree. It says that the shell commands of the worker must run in that
path.

The decision touches the file of the task only. It changes no launch and no
code of the extension.

The rule removes the box of the second form of a command. The worker then
uses the path of the worktree in its first command, so the program asks once
for that form. The box of the first command stays.

Evidence: comment 7366070692. The default directory of the shell is the
session directory, the first `git log` failed there, and the command
`git -C <worktree> log` caused a second box.

## What is lost

The extension reads the pane of the worker at every poll of this backend. A
read of a pane costs a command of Herdr.

The rule of the orchestrator is guidance. The extension cannot make the
orchestrator follow it. A command that the orchestrator lets run in error
runs on the machine of the user.

The person no longer answers the box of a shell command of this backend. The
orchestrator answers it, and the owner learns of each denial only.

The extension finds no box on WezTerm, so a worker of this backend there
waits for the person.

The text of the box in another build of the program is unknown, so a new
build of the program can leave the worker waiting.

## Tradeoffs

The extension keeps the text of a program of the user in its own source. A
new build of the program can change the box, and the extension then finds no
box.

The notice of the box comes from the pane, so the rule of ADR 0010 changes
for this one case. The text of a pane was a diagnostic view, and it is now a
trigger for the orchestrator.

The tool reads the pane again before it answers. That read gives a second
chance to refuse an answer to a box that changed.

The file of the task names the path of the worktree, so the command of the
worker holds a long path. The text of the box holds that path, and the
orchestrator reads it.

## The contradictions with the evidence of the issues

### The permission event of ADR 0038

ADR 0038 puts the point `the permission event of agy` under the last section
of that ADR. That section says that the first release creates no permission
event, and that the only evidence of a request is the text of the pane. It
asks issue 256 to run a probe that records the payload of the `PreToolUse`
hook at the moment of a request. It says that a payload that names the call
and its kind of permission can give the event.

This ADR adds a notice for the box of a shell command. It replaces the rule
that no event exists for that box.

The facts of 2026-12-03 hold no payload of a hook. They hold the text of the
pane and the answer of the person. The probe of ADR 0038 stays open for the
other prompts of the program. The point `no permission event` of ADR 0038
keeps its rule for the prompt of the MCP server. It keeps its rule for the
prompt of a file of the user.

### The pane as the source of a request

ADR 0010 says that the text of a pane is a diagnostic view. It says that the
text never proves that a request exists or that the person resolved it. ADR
0038 says the same for the permission of `agy`.

This ADR uses the text of the pane to find the box. The text proves nothing
about a permission request. It proves nothing about the answer of the person.
It starts one notice for the orchestrator. The tool checks the pane again
before it answers. The extension then never answers a box on the evidence of
an old text.

### The person answers the box

ADR 0010 says that the person answers a native request in the pane. It says
that the extension never answers a request on behalf of the person. ADR 0038
says that the extension never answers the prompt of the program of `agy`.

This ADR lets the orchestrator answer the box of a shell command. The
extension never answers it on its own. The decision of the orchestrator is a
decision of the owner, because the orchestrator reports each denial to the
owner.

Comment 7269702408 records that the exploration of issue 253 answered the
trust dialog of the program for the person. ADR 0039 replaced that rule for
the trust dialog. This ADR does the same for the box of a shell command.

### The ledger of the run

ADR 0038 opens a row of the ledger at a `PreToolUse` hook, and an open row
blocks a completion report. The status of the worker said "0 open call(s),
cycle closed" while the box waited. So the box holds no open row, and the
ledger did not block the report of that worker.

The rule of the ledger stays. The box is a state that the ledger does not
cover, and this ADR adds that state.

### The rule of the key `permissions`

The body of issue 278 says that the rule `mcp(weztermworker/*)` of the
settings of the session removed the prompt of the person. Comment
7366056979 shows a box for a shell command in such a session.

The two facts agree. The rule of the key `permissions` covers the tools of
the MCP server, and a shell command stays outside it.

### The build of the program

The proof of issue 253 ran Antigravity CLI 1.5.20. The observations of
2026-12-03 ran 1.5.22. Comment 7269429484 holds no text of the box of a
shell command, so the proof supports no statement about the box of 1.5.22.

## Not decided

### The text of the box in another build of the program

The box of 1.5.22 holds the line "Requesting permission for:" and the
question "Run this command?". Another build of the program can name them
differently.

A new build of the program can leave the worker waiting, because the
extension finds no box. The owner opens a new ticket when a new build
changes the text.

### The path of WezTerm

The proof of issue 253 ran on Herdr only. The observations of 2026-12-03 name
no runtime, and comment 7366070692 says that the shell directory of WezTerm
is unknown.

ADR 0027 requires both runtimes. A test must run a worker of this backend on
WezTerm before the release covers that runtime. The tool must then read the
pane of WezTerm and send the key of the box into that pane.

### The box of a tool call that is not a shell command

The observation of 2026-12-03 covers a shell command. The program asks other
questions, for example "Allow calling this tool?" and "Allow creation of this
file?".

A test must show the box of a tool call that is not a shell command. The
extension then looks for any other box. The tool of ADR 0041 answers the box
of a shell command only. Another box stays unanswered until that test gives
the evidence.

### The payload of the hook at the moment of the box

The probe of ADR 0038 records the payload of the `PreToolUse` hook at the
moment of a permission request. The facts of 2026-12-03 hold no payload of a
hook.

A payload that names the call and its kind of permission can give a fact that
the text of a pane cannot give. The owner opens a new ticket when that
payload matters for another backend.

## Amendment: scope of the first release

The first release of `wezterm_worker_answer_permission` covers `allow_once`
for an Antigravity CLI worker on Herdr only. The decision `allow_once` sends
the key `enter` once.

The items below stay open and are refused or unhandled in this release:

- The permission box of a Claude Code worker.
- The file-edit box with the question "Accept this file edit?".
- The WezTerm runtime.

A small race remains between the second pane read and the key press. If the
pane changes in that window, the single key press can hit the new state. The
tool never sends the key a second time, and it reads the pane again to report
whether the box closed.

## Amendment: the key of item 4 (2026-12-10)

The orchestrator ran Antigravity CLI 1.5.28 on Herdr 0.9.5 with a real
permission box. Two facts follow.

- Fact A. The box held the command `git status --short && echo box-sim-done`.
  The function `permissionBoxCommand` parses it. The key `enter` closed the
  box and ran the command (item 1). The fixture
  `tests/fixtures/agy/permission-box-real.txt` holds the pane text.
- Fact B. The key `4` on a second real box printed
  `User declined the tool call`. The command did not run. Item 4 is
  `No, cancel`.

The decision `deny` now sends the key `4`. The tool checks the box and the
text of the command for `deny` as it does for `allow_once`. No decision
selects item 2 or item 3.

## Amendment: Claude Code Bash boxes (2026-12-30)

ADR 0068 extends `wezterm_worker_answer_permission` to the open Bash
permission box of a Claude Code worker on Herdr. The behavior of the `agy`
backend stays unchanged.

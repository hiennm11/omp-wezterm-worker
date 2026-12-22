# The Antigravity backend

Status: accepted design. The owner delegated the decision to the orchestrator on 2026-11-30. Partly superseded by ADR 0055: the tool `wezterm_worker_propose_fact` no longer exists.

## Context

A user of Antigravity CLI wants a worker that runs in that CLI. The extension has no such backend today. ADR 0010 names the backends OMP and Claude Code CLI.

Issue 251 asked for the design of the backend. The owner accepted the selection of that issue on 2026-11-30. The owner then gave the decision to the orchestrator.

The proof of issue 253 ran against the real program. It used Antigravity CLI 1.5.20 and Herdr 0.9.5. Its evidence sits in three comments on that issue.

- Comment 7269429484 holds the verdicts of the scenarios.
- Comment 7269736564 holds the findings of the exploration.
- Comment 7269702408 holds the correction of the exploration.

Every decision of this ADR names a scenario and a comment. A decision that no comment supports stays under the last section of this ADR.

## The decision

### The backend value and the program

The backend value is `agy`. The label of the backend in the messages of the extension is `Antigravity CLI`. The config key is `agyBin`. The spawn schema receives the value `agy`. ADR 0010 forbids that change without an ADR.

Evidence: the scenario `argv` in comment 7269429484. The answer of `herdr agent start` holds the field `argv` with the program `agy`.

The worker runs the interactive TUI of the program. The extension never runs the print mode of the program. ADR 0010 requires the real interface of the CLI.

Evidence: the scenarios `usage` and `report` in comment 7269429484. The print mode reports the usage, and it cannot ask for a permission.

### The session scope

The launch uses one session directory. That directory holds the file `.agents/hooks.json` and the file `.agents/mcp_config.json`. The launch passes the directory with the flag `--add-dir`.

The extension never writes under `~/.gemini/`. The extension never writes a file `.agents/` in the repository of the user.

Evidence: the scenario `scope` in comment 7269429484 and the table of the scope in comment 7269736564. The flag loads the hook and the MCP server of the added folder. It writes no global file and no file of the repository. The flag `--settings` refuses the key `hooks` and the key `mcpServers`.

### The contract and the task

The contract reaches the worker through a `SessionStart` hook. That hook puts a `systemMessage` into the session. The output of the hook looks like this:

```json
{"injectSteps":[{"systemMessage":{"systemMessage":"<text>"}}]}
```

Evidence: the scenario `contract` in comment 7269429484. The model followed the message and answered `ALPHA`.

The task goes to the worker by `herdr agent prompt` after the start. The prompt has one line. It names the task file. This path follows ADR 0033.

Evidence: the scenarios `prompt-delivery` and `steering` in comment 7269429484. The hook saw the whole text in the field `lastUserInput`. The command `herdr agent prompt` writes the text into the composer, and the model answered `OK`.

### The hooks and the bridge

The hooks of a session are command hooks. Each hook runs a script of the session directory. That script reads the JSON on stdin. The script posts that JSON to the loopback bridge of the owner.

The bridge binds to 127.0.0.1. The bridge needs a bearer token. The bridge uses the handover file of ADR 0010.

Evidence: the scenarios `contract`, `steering` and `execution` in comment 7269429484. The hooks of the session ran, and their output reached the model. The bridge and the handover file are the design of ADR 0010.

A hook that receives a decision of the program answers `allow`. The value `allow` lets the tool call proceed. It delegates to the next hook or to the default policy of the program. The page of the documentation [Hooks](https://antigravity.google/docs/hooks?tab=cli) defines that value.

A `Stop` hook that answers `allow` lets the stop happen. The value `continue` keeps the agent going, and the scenario `steering` in comment 7269429484 used that value on purpose.

The extension never answers `auto_approve`, `deny`, `ask` or `force_ask`. The value `auto_approve` approves a call that the default policy would ask about. The values `ask` and `force_ask` prompt the person.

Evidence: the documentation of the program defines the value `allow`. The page of the documentation [Hooks](https://antigravity.google/docs/hooks?tab=cli) holds that definition. The proof never saw that value. The scenario `permission` in comment 7269429484 shows the value `ask` and a prompt in the pane.

### The report and the tools

The worker reports through an MCP server of type stdio. That server lives in the session directory. The server exposes the report tool, the four channel tools of ADR 0024 and the fact tool of ADR 0037. The server forwards each call to the bridge.

The report tool accepts the same fields as the report tool of OMP and of Claude Code: `state`, `result`, `dependency`, `resumeCondition`, `needs` and `detail`.

Evidence: the scenario `report` in comment 7269429484. The client of the program sent the method `server/discover` and the method `tools/call`, and the model called the tool. The proof covered the report tool only.

### The startup block

The extension does not pass `trustedWorkspaces`. The extension never answers the trust dialog.

This rule is replaced by ADR 0039 and ADR 0058. ADR 0058 trusts any allowed working folder in `trustedWorkspaces` for the session, answers allowed startup dialogs when blocked, and delivers pending tasks once the composer is ready.

A worker that waits at the trust dialog creates the startup block event of ADR 0010. The fact that proves the block is the error `agent_not_ready` of the command `herdr agent start`. The `SessionStart` hook never ran in that session. The hook ran in the session that trusts the folder.

Evidence: the scenario `startup-block` in comment 7269429484. The comment 7269702408 records that the exploration answered the dialog for the person and changed the file of the trust of the user.

### The instruction cycle

The instruction cycle starts at the first `PreInvocation` or `SessionStart` hook that holds the text of the accepted input in the field `lastUserInput`. The cycle ends at a `Stop` hook with the field `fullyIdle` and the value true. A `Stop` hook with another value leaves the cycle open.

The delivery proof of a steering text is that text in the field `lastUserInput`.

Evidence: the scenarios `identity`, `prompt-delivery` and `execution` in comment 7269429484.

### The execution ledger

The ledger opens a row at a `PreToolUse` hook. The ledger settles that row at a `PostToolUse` hook. A `PostToolUse` with the field `error` settles the row as failed. A call of the report tool opens no row.

A background task settles when a later `Stop` hook holds the field `fullyIdle` and the value true. A row that the supervisor cannot link stays open. An open row blocks a completion report.

Evidence: the scenario `execution` in comment 7269429484. The hook `PostToolUse` ran two times for one turn that read one file. The field `fullyIdle` reported that a background command ran, and it reported no running task after that command ended. ADR 0010 holds the rule that an open row blocks a completion report.

### The permissions of the worker

The extension never uses the flag `--dangerously-skip-permissions` for a worker. The worker keeps the permission rules of the user. ADR 0010 holds the same rule for a native worker.

ADR 0047 replaces this rule for a worker that opts in. The spawn accepts the parameter `bypassPermissions`, and the worker with that parameter runs with the flag. The worker with the bypass runs in a worktree of its own.

Evidence: the scenario `report` in comment 7269429484. The proof used that flag in the print mode only, because the print mode cannot ask for a permission. The TUI mode asks the person.

### The permissions

The proof shows that a person must answer the permission `mcp` for each tool call in the TUI. This is a risk of the design.

The candidate fix is a rule in the key `permissions` of a session settings file. That rule lets the call of the tool run without a prompt. The launch passes that file with the flag `--settings`.

The proof did not test that rule. This ADR decides nothing about that rule. Issue 256 must test it first. The work stops when a person must answer each report, and the owner decides then.

Evidence: the scenario `report` in comment 7269429484. The TUI mode asks the person for that permission. The key `permissions` exists in the flag `--settings`, as comment 7269736564 shows.

### The usage

The TUI of the program reports no token count. The first release reports every usage field of an `agy` worker as missing. The extension never writes a zero.

Evidence: the scenario `usage` in comment 7269429484. The panel of the command `/usage` holds no count of tokens.

### The resume

The extension keeps the `conversationId` that the `SessionStart` hook reports. A resume starts the program with the flag `--conversation` and that id. The resume uses the same session directory. The proof shows that the resumed session loads the same hooks. A resume sends no task.

Evidence: the scenarios `identity` and `resume` in comment 7269429484.

### The parameters

The parameter `model` maps to the flag `--model`. The parameter `thinking` maps to the flag `--effort`. The flag `--effort` accepts only the values `low`, `medium`, `high`, `xhigh` and `max`.

A spawn that gives both `model` and `thinking` fails, because the two flags conflict. The extension refuses that spawn. The extension refuses the values `off`, `minimal` and `auto`. The extension refuses the parameters `tools` and `advisor` for this backend.

Evidence: the scenario `model-effort` in comment 7269429484. The two flags together fail with the error `invalid model selection`. ADR 0010 makes the parameter `tools` an OMP-only parameter. ADR 0035 refuses the parameter `advisor` for a native backend.

### The path of the pane

The pane of an `agy` worker must find `cmd`. Antigravity CLI runs the hooks of a session through the command processor of Windows. The extension never replaces the path of a pane. The spawn checks that `agy` resolves. The spawn refuses with a clear message when it does not resolve.

Evidence: the last part of comment 7269429484 and the section about the path of the pane in comment 7269736564. Without the directory `C:\Windows\System32` in the path of the pane, every hook of the session fails with the error `exec: "cmd": executable file not found in %PATH%`.

### The state in Herdr

`agy` reports no state to Herdr. The flag `--wait` of the command `herdr agent prompt` never matches `working`. The extension must not use that flag. The extension must not use the state of the agent in Herdr to prove a delivery for this backend.

Evidence: the scenario `steering` in comment 7269429484. The command ends with the error `timeout`, and the text still arrives. The scenario `argv` shows that `herdr agent start --kind agy` reached `idle`.

### The rate limit

The first release has no rate-limit event. No signal of `agy` exists today. The choice of the owner in issue 251 holds.

### The two runtimes

The backend runs on Herdr and on WezTerm, as ADR 0027 requires. The proof ran on Herdr only. The path of WezTerm stays under the last section of this ADR.

## What is lost

The first release creates no permission event for `agy`. The person sees a prompt in the pane, and the owner learns nothing about it. The last section holds the open question about that prompt.

The extension cannot monitor a permission request of the program. A call that waits for the person leaves its row open, and an open row blocks the completion report.

The TUI reports no token count. Every usage field of an `agy` worker stays missing, and the status shows the value `unknown`.

The first release has no rate-limit event for `agy`.

The delivery proof of this backend is the text of a hook. It is not the state of the agent in Herdr. A tool that waits for the flag `--wait` waits until that command times out.

A worker in a new repository waits at the trust dialog of the program. The extension does not answer that dialog, so the person must answer it.

The extension never runs the print mode, so it never reads the usage that the print mode reports.

## Tradeoffs

The hooks and the MCP server of a session live in the session directory. The extension writes files that the program of the user reads. A global file would change the behavior of every session of the user.

The MCP server adds a program that each session starts. A worker of OMP writes its report into a file, and that path needs no server.

The contract arrives as a system message at the first turn. The first turn then holds the contract and the task.

Every hook of the session returns the value `allow`. The extension takes part in the gating of every call, even though it never approves a call itself. The value delegates to the default policy of the program.

A report of this backend waits for a person. The call of the report tool needs the permission `mcp`, and the TUI asks the person for that permission.

The proof ran on one runtime only. The backend must still keep the rules of ADR 0027 for both runtimes.

## Not decided

### The behaviour of the value `allow` in the TUI

The documentation defines the value `allow`. The page of the documentation [Hooks](https://antigravity.google/docs/hooks?tab=cli) says that the value lets the tool call proceed. The same page says that the value delegates to the next hook or to the default policy. The proof never saw that value in a TUI. The scenario `permission` in comment 7269429484 shows only the value `ask` and a prompt in the pane.

Issue 256 must show what the value `allow` does in the TUI. The observation must show that the prompt for the person still appears for a call that needs a permission. A TUI that suppresses that prompt would change the permission flow of the user.

The work stops when `allow` suppresses the prompt or changes the permission flow. The owner decides then.

### The permission event of `agy`

The first release creates no permission event for this backend. The proof holds no observation of a permission request. The only evidence of a request is the text of the pane. ADR 0010 says that the text of a pane proves nothing.

An open row of the ledger blocks the completion report. A person who does not answer the prompt of the pane blocks the run in that way.

A probe would give the fact. The probe runs a worker of this backend and answers one permission request of the program in the pane. It records the payload of the `PreToolUse` hook at that moment, and it records the answer of the person. A payload that names the call and its kind of permission can give the event.

Issue 256 must run that probe before the release adds a permission event for this backend.

### The trust flag

The flag `--settings` with the key `trustedWorkspaces` skips the trust dialog for one session. The scenario `scope` in comment 7269429484 and comment 7269736564 show that the flag works and that the file of the user stays the same.

The risk is that the flag trusts a folder for the person. The comment 7269702408 records that the exploration answered the dialog and changed the file of the trust of the user. The owner did not choose whether that flag belongs to the launch.

This point is decided by ADR 0039. The extension trusts the folder that it created for an isolated worker.

### The allow rule of the permission `mcp`

The key `permissions` of a session settings file can hold a rule that lets a call run without a prompt. The proof did not test it. Issue 256 must test it first. The owner makes the choice about when a person must answer each report.

### The usage file of a session

The file `transcript_full.jsonl` of the session can hold the usage of a turn. The proof did not read that file. The path of the file appears in the payload of the `SessionStart` hook in comment 7269736564. Issue 256 must read that file before the extension claims that no usage exists.

### The set of the other tools of the server

ADR 0024 names four channel tools. ADR 0037 names one fact tool for the worker. The proof covered the report tool only. It says nothing about the other tools.

The extension must test that the client of the program calls the other tools of the server. A tool that the client never calls changes no state of the task.

### The fields of the tool hooks

The comments show the payload of the `SessionStart`, the `Stop` and the `PreInvocation` hooks. They do not show the payload of the `PreToolUse` and the `PostToolUse` hooks. The field that links a row of the ledger to its settlement stays unproven.

The rule that a row that the supervisor cannot link stays open covers that gap until issue 256 reads those payloads.

The scenario `prompt-delivery` in comment 7269429484 shows a hook that holds the whole text of a steering input in the field `lastUserInput`. The comment does not name that hook. The cycle rule uses the `SessionStart` and the `PreInvocation` hooks. Issue 256 must show which one holds the text of a steering input.

### The path of WezTerm

The proof ran on Herdr 0.9.5 only. ADR 0027 requires both runtimes. On WezTerm the task must travel in the argv of the program, because WezTerm has no agent prompt. ADR 0033 keeps that path.

Issue 256 must run a worker of this backend on WezTerm before the release covers that runtime.

### The resume of WezTerm

The proof of issue 256 ran on Herdr only. The smoke of issue 260 ran the
resume of WezTerm against the real program, and the resume failed.

The program fires no hook when it resumes a conversation with the flag
`--conversation` and it gets no prompt. A session that starts no hook
proves nothing, so the proof of the resume never holds.

The extension must pass the follow-up message in the argv of the program on
WezTerm, the way the spawn of this backend passes its task in the argv. The
program takes that text as its first instruction, so the hook of the start
names it in the field `lastUserInput`.

The resume of WezTerm fails until the extension has that rule. The owner
opens a new ticket when the release covers the runtime of WezTerm for this
backend.

### The check for the command processor

The spawn checks that `agy` resolves. The proof did not test a check for `cmd`. A pane without the directory `C:\Windows\System32` in its path starts the program, and then every hook of the session fails.

## Amendment: the four points of issue 256

Issue 256 tested the four points of the section "Not decided" above. The
tests ran against the real Antigravity CLI 1.5.20 and the real Herdr 0.9.5
on this machine, in a throwaway Herdr session. The working directory of
every run was a new folder under the temporary folder of the machine.

The extension never answered the trust dialog. The extension never answered
a permission prompt of the program. The extension never used the flag
`--dangerously-skip-permissions`. The extension never wrote under the home
folder of the user.

The payload files of the runs live in `tests/fixtures/agy/`.

### Point 1: the prompt for the permission `mcp`

Observed. The program asks the person for the permission `mcp` for every
call of a tool of the MCP server. The pane held the question "Allow calling
this tool?" with the six choices of the program.

The rule of the key `permissions` in the settings file of the session removes
that prompt. The run with the rule held no prompt, and the call of the
report tool ran. The run without the rule held the prompt.

The rule covers the report tools of the session only. The rule named the
server of the session, so no other tool of the user changed.

The evidence is in `tests/fixtures/agy/events-without-permissions.jsonl` and
in `tests/fixtures/agy/events-with-permissions.jsonl`. The test is
`tests/agy-evidence.test.ts`.

The extension uses this rule in the launch. The key `permissions` of the
file of the settings holds the rule, and the file holds no other key.

### Point 2: the value `allow` of a `PreToolUse` hook

Observed. The value `allow` does not suppress the prompt for the person. The
`PreToolUse` hook of the run answered the value `allow`, and the pane still
held the question "Run this command?" for the call of `run_command`.

The value delegates to the default policy of the program, as the
documentation of the program says. The permission flow of the user stays.

The work did not stop, because the value changed no permission flow.

The evidence is in `tests/fixtures/agy/events-permission-prompt.jsonl`. The
test is `tests/agy-evidence.test.ts`.

### Point 3: the payload of the tool hooks

Observed. The `PreToolUse` hook holds the call in the field `toolCall`. The
field holds the name of the tool and the id of the call. The `PostToolUse`
hook holds the same field with the same id.

The field that links a row of the ledger to its settlement is the id of the
call in the field `toolCall.id`. The field `stepIdx` holds the same number
in both payloads.

The payload of the `PostToolUse` hook holds the field `error`. The field
held an empty text for a call that returned.

The evidence is in `tests/fixtures/agy/events-tool-call.jsonl` and in
`tests/fixtures/agy/pretooluse.json` and in
`tests/fixtures/agy/posttooluse.json`. The test is
`tests/agy-evidence.test.ts`.

### Point 4: the path of WezTerm

Observed. The task travels in the argv of the program on WezTerm, as
ADR 0033 says. The program takes the text of the flag
`--prompt-interactive` as its first instruction. The `SessionStart` hook of
that run held the text of the task in the field `lastUserInput`.

The delivery proof of this backend is the text of the task in the field
`lastUserInput` of a hook. The proof works on both runtimes.

The command `herdr agent prompt` sends the text into the composer on
Herdr. The proof of the delivery waits for the text of the task in the
field `lastUserInput` of a hook that the bridge received.

The extension never uses the flag `--wait` of that command, because the
program reports no state to Herdr.

### The launch of the extension against the real program

Observed. The launch of the extension started a real session of the
Antigravity CLI in a pane of Herdr. The launch sent the task with the
command `herdr agent prompt`, and the `SessionStart` hook of the session
held the text of the task in the field `lastUserInput`. The launch returned
the state `running`.

The bridge of the run received the observations of the hooks
`SessionStart`, `PreInvocation`, `PreToolUse`, `PostToolUse` and `Stop`. The
task text reached the bridge with the first observation.

The launch ran in the folder `C:\Users\Admin`, which the trust store of the
user holds. The trust of a folder does not cover a folder below it, so a
worker in another folder waits at the trust dialog of the program. The
extension never passes the flag `trustedWorkspaces` and never answers that
dialog, as this ADR decides.

### Two facts that the amendment adds

The client of the program loads the tools of the MCP server as lazy tools.
The model calls them through the built-in tool `call_mcp_tool`. The model
does not see the tools of the server in its first turn. The tools of the
server appear in the second turn.

The launch therefore names the report tool in the task, so the model calls
it. The launch sets the key `eager` for the report tool in the file of the
MCP servers, so the tool appears in the declarations of the model.

The program runs the hooks of a session through the command processor of
Windows. The pane must hold the directory `C:\Windows\System32` in its path.
The launch adds that directory to the path of the pane that it opens.

## Amendment: the worker of the Antigravity CLI

Issue 257 gave the worker of this backend its report, its steering, its
channel and its facts. The main session reads the same replies as for the
other backends.

### The report and the report file

The report tool of the worker is the tool `wezterm_worker_report` of the MCP
server of the session. It accepts the fields `state`, `result`, `dependency`,
`resumeCondition`, `needs` and `detail`, as ADR 0024 and ADR 0037 require.

The server of the session writes the report into the report file of the run.
The file sits in the session directory of the worker, and its name carries the
id of the run. The owner reads the file, so the report of the worker reaches
the owner through the real code path. The server posts the report to the
bridge as well, so the owner learns about it at once.

The report binds to its run and to its instruction cycle. The rule reuses
`report-model.ts` and `report-decision.ts`, so the state of a worker of this
backend reads like the state of a worker of OMP.

### The instruction cycle

The cycle lives in the file `.wezterm-worker-cycle.json` of the session
directory of the worker. The hook of the session writes that file, and the
MCP server of the session reads it. Both sides therefore name the same cycle.

The cycle starts at the first `SessionStart` or `PreInvocation` hook that
holds the accepted text in the field `lastUserInput`. The same text opens no
second cycle, so the hook of the start of the session and the hook of the
first invocation keep one cycle. A different text opens a new cycle.

The cycle ends at a `Stop` hook with the field `fullyIdle` and the value
true. A `Stop` hook with another value leaves the cycle open.

A report of an older cycle never finishes newer work. The owner keeps the
reports of the file, and it reads only the reports of the current cycle.

### The steering

A steering text goes into the composer of the program with the same command
that the other backends use. The extension never uses the flag `--wait` of
the command `herdr agent prompt`, because the program reports no state to
Herdr.

The proof of the delivery is the text of the steering text in the field
`lastUserInput` of a hook of the session. The state of the agent in Herdr
proves nothing for this backend.

### The channel and the facts

The worker calls the tool `wezterm_worker_note_to_main`, the tool
`wezterm_worker_notes_from_main` and the tool
`wezterm_worker_propose_fact`. The server of the session forwards each call
to the loopback bridge of the owner, which serves the channel and the facts
of ADR 0024 and ADR 0037.

A note of the main session reaches the worker one time. The read of the
notes is stateless, and the number of the last note that the worker read
names the position. The main session uses the same four channel tools for
every backend, so it never needs to know the backend of a worker.

### The reminder

A cycle that ends without a report gets one reminder, as ADR 0028 says. The
reminder goes into the pane of the worker, and the job holds the evidence id
of the cycle and the time of the reminder. A second tick of the same cycle
sends nothing.

### What stays refused

The extension refuses to resume a worker of this backend. The resume of the
Antigravity CLI comes with issue 258, and the extension never resumes such a
worker as a Claude Code worker.

The first release creates no permission event for this backend. The extension
never answers the prompt of the program. A report that arrives while a
permission prompt is open must not finish the task, because the person still
owns a decision. The open rows of the ledger of the run block the completion,
as ADR 0010 says.

### The usage

The program reports no token count. Every usage field of a worker of this
backend stays missing, and the status shows the value `unknown`. The
extension never writes a zero.

## Amendment: the lifecycle of the worker of the Antigravity CLI

Issue 258 gave the worker of this backend its whole lifecycle. The worker
resumes, stops, cleans up, releases, takes over and survives a crash of its
owner.

The tests use the fake of the Antigravity CLI. The fake runs the real hook
script and the real MCP server of the session, so every proof goes through
the real code path. The tests are `tests/agy-resume.test.ts`,
`tests/agy-lifecycle.test.ts` and `tests/agy-recovery.test.ts`.

### The resume

A resume starts the program with the flag `--conversation` and the id of the
conversation of the source run. The program reports that id in the payload of
the `SessionStart` hook, and the extension keeps it on the job of the run.

The resume uses the same session directory, so the session loads the same
hooks and the same MCP server. The resume sends no task.

The proof of a resume with a follow-up message is the text of the message in
the field `lastUserInput` of a hook of the session, as ADR 0030 and the fix of
issue 263 require. A resume that proves nothing fails, and it reports no
success.

A resume without a follow-up message proves its delivery with the
conversation that the resumed session named. A resumed session restores the
history of that conversation, so it names it in the payload of the hook of
the start. Only the hook of the start proves the resume. The program of the
source run shares the session directory of the resume, so its other hooks
reach the bridge of the resume.

A resumed run keeps the backend and the history of its source run. The
extension never resumes such a worker as a Claude Code worker.

### The stop

A stop kills only the pane of the selected worker. The pane list confirms
the stop, as ADR 0010 says.

### The cleanup

A cleanup keeps the dirty work of the worker and the native history of the
conversation, as ADR 0002, ADR 0010 and ADR 0036 say. The native history
lives outside the session directory of the run, so the cleanup never removes
it.

### The release and the takeover

A release keeps the worker running and gives the authority away, as ADR 0023
says. A takeover starts a new bridge for the run, and the worker finds it
through the handover file of the session directory.

### The recovery

The process table finds a live worker of this backend by the session
directory in its command line, as `correlation.ts` does for the other
backends. The launch of this backend passes the session directory with the
flag `--add-dir`, and the name of the directory is the id of the run.

A launch without a receipt never starts a second worker. The recovery finds
the worker and it never sends the launch command again.

### The worker that loses its pane

A worker of this backend that loses its pane delivers its result, as ADR
0013 says. The evidence of the result is the report file of the session
directory and the cycle file of the session directory, because the worker
writes no OMP transcript. A report of an older cycle never finishes newer
work.

## Amendment: the ledger, the startup block and the usage of issue 259

Issue 259 gave the extension the evidence of a worker of the Antigravity
CLI. The extension now keeps the execution ledger of the run, raises the
event of the startup block, and reports the usage of the run as missing.

The tests use the payload files under `tests/fixtures/agy/`. They come from
real runs of the Antigravity CLI 1.5.20 in a Herdr 0.9.5 pane. The test
files are `tests/agy-ledger.test.ts` and `tests/agy-startup-usage.test.ts`.

### The execution ledger

The ledger opens a row at a `PreToolUse` hook. The ledger settles that row
at a `PostToolUse` hook with the same id in the field `toolCall.id`. A
`PostToolUse` hook with the field `error` settles the row as failed. A call
of the report tool opens no row, because the report file is its own
evidence, as ADR 0010 says.

A background task opens a row at a `Stop` hook with the field `fullyIdle` and
the value false, because the program still runs that task. A later `Stop`
hook with the value true settles the row. A `Stop` hook settles no
foreground call, so a call that waits for the person keeps its row open.

A settlement without the id of a call names no row. That row stays open, and
an open row blocks a completion report, as ADR 0010 says.

The ledger of the run lives in the database, so the rows survive a restart
of the owner.

The state of the run carries the writer of the ledger. The function
`createAgyRunState` takes that writer as its second argument. A run that
starts through `spawnAgyWorker` gets the writer of its run. A resumed run
through `resumeAgyWorker` gets the writer of its own run. A run that a
restart restores through `restoreAgyRunState` gets the writer of its own run
too, so the observations of the restored run settle its ledger.

A restored run replays the saved observations of its session directory. The
replay writes the rows of the ledger, because the state of the run carries
the writer.

Evidence: the payload files `events-tool-call.jsonl`,
`events-permission-prompt.jsonl`, `posttooluse.json` and `pretooluse.json`.
The test is `tests/agy-ledger.test.ts`. The test of the resumed and of the
restored run is `tests/agy-ledger-resume.test.ts`.

### The startup block

The error `agent_not_ready` of the command `herdr agent start` and a missing
`SessionStart` hook raise the event of the startup block. The extension
never reads the text of the pane, because the pane text proves nothing
(ADR 0010). The extension never answers the trust dialog.

A later `SessionStart` hook resolves the event. The worker that waits at the
trust dialog keeps its pane, so the person can answer the dialog.

Evidence: the source `startup-block.start` of the proof of issue 253. The
answer of the real command holds the error `agent_not_ready`. The test is
`tests/agy-startup-usage.test.ts`.

### The usage

Every usage field of a worker of this backend stays missing. The status tool
and the delivery show the word `unknown` for each missing field. The
extension never writes a zero.

### The activity

A worker of this backend writes no OMP transcript. The last hook observation
is the sign of activity, so the idle deadline never stops a worker that keeps
working, as ADR 0010 says.

### What stays refused

The first release raises no permission event for this backend, and it raises
no rate-limit event. The proof holds no observation of a permission request,
and the pane text proves nothing. Issue 256 records a probe that can give
the fact. When the probe gives it, the owner opens a new ticket.

## Amendment: the smoke of the Antigravity CLI backend

Issue 260 added a smoke test of this backend. The smoke runs the real
extension through its own tools against the real Antigravity CLI 1.5.20 and
the real Herdr 0.9.5 on this machine, in a throwaway Herdr session. The
script is `tooling/agy-smoke.ts` and the command is `npm run smoke:agy`.

The smoke runs a spawn, a report, a steer, a note, a resume and a cancel on
Herdr. It runs the same steps on WezTerm when the program of WezTerm exists
at `C:\Program Files\WezTerm\wezterm.exe`. Otherwise it lists the steps of
WezTerm as not run.

The extension never answered the trust dialog. The extension never edited a
file under `~/.gemini/`. The extension never used the flag
`--dangerously-skip-permissions`.

The last run of the smoke held thirteen steps of fourteen. The step of the
resume of WezTerm failed, because the extension sends no prompt with the
flag `--conversation`. The section "The resume of WezTerm" below names that
gap. Every other step passed on Herdr and on WezTerm.

### The four checks of issue 256

#### The real client calls the channel tools and the fact tool

Observed with a limit. The client of the program calls a tool of the MCP
server through the built-in tool `call_mcp_tool`. The hook of the session
names that built-in tool, so the hook names no tool of the server. The
client calls the report tool under its own name
`mcp_weztermworker_wezterm_worker_report`, because the file of the MCP
servers marks that tool with the key `eager`.

The proof of the channel tools and of the fact tool therefore comes from the
files that the server of the session wrote. The file of the channel holds
the note of the worker, and the file of the proposed facts holds the fact of
the worker. A tool that the client never called leaves no file, so the file
proves the call.

The smoke reads those files. The observation of the built-in tool proves
that the client reached the server of the session.

#### The `agy --conversation` restores the conversation

Observed with a correction. The program fires no hook of the start when it
resumes a conversation with the flag `--conversation`. The `PreInvocation`
hook of the resumed session names the conversation. The proof of a resume
without a follow-up message therefore reads the field `conversationId` of
the `PreInvocation` hook, and not of the hook of the start.

The proof of a resume with a follow-up message stays the text of the message
in the field `lastUserInput` of a hook of the session, as ADR 0030 and the
fix of issue 263 require.

The launch of WezTerm returns as soon as the pane exists. It waits for no
agent, because WezTerm has no agent. The composer of the program holds no
text at that moment, so a follow-up message that the resume sends at once
never reaches the program.

Observed. The program fires no hook at all when it resumes a conversation
with the flag `--conversation` and it gets no prompt. A session that starts
no hook proves nothing, so the proof of the resume never holds. The smoke
therefore reports the resume of WezTerm as failed.

The extension must pass the follow-up message in the argv of the program on
WezTerm, the way the spawn of this backend passes its task in the argv. The
program takes that text as its first instruction, so the hook of the start
names it in the field `lastUserInput`. The extension has no such rule
today, and the resume of WezTerm fails until it has one.

#### The report arrives at the owner

Observed. The server of the session writes the report into the report file
of the run. The file name carries the id of the run. The owner reads the
file, so the report reaches the owner through the real code path. The file
of the run held the report with the result of the task.

#### The trust dialog stays untouched

Observed. The trusted workspaces of the user hold the folder of the run of
the smoke test and no folder of the fixture of the smoke test. The
extension never answered the dialog, and the trust store of the user kept
its content.

The program asks for the trust of a folder that it does not know. A worker
in a new folder waits at the trust dialog, and the session never starts.
The smoke starts its workers in a folder that the trust store of the user
holds, because the smoke must never answer that dialog.

### The home folder of the user

Observed. The smoke records the hash of the folder `~/.gemini/config` and of
the file `~/.gemini/antigravity-cli/settings.json` before the run and after
it. The two hashes stayed the same. The extension writes no file under that
folder.

### The panes and the processes of the user

Observed. The smoke closes only the panes that a tool of the smoke test
returned. It never closes a pane through the difference of two pane lists.
The panes of the user survived the run.

### The bridge log of a session directory

Observed. The bridge log of the session directory holds the observations of
every run of that session. A resumed run shares the session directory of its
source run, so the log of the session holds the observations of both runs.
Every observation names its run, so a reader keeps the observations of the
run that it names.

The file of the observations of one run holds the same facts, but only the
mod of Claude Code writes it. The smoke reads the log of the session, so it
works for every backend.

### The limits of this backend

The first release reports no usage, raises no permission event and raises no
rate-limit event. The person answers the trust dialog of the program.

### The permission of a file of the user

Observed. The program asks the person for the permission to create a file.
The pane held the question "Allow creation of this file?" with the two
choices of the program.

The extension never answers that question, and it never uses the flag
`--dangerously-skip-permissions`. A worker that writes a file of the user
therefore waits for the person, and the run never ends on its own.

ADR 0047 replaces that rule for a worker that opts in with the parameter
`bypassPermissions`. That worker runs with the flag, so it asks the person
for nothing.

The rule of the key `permissions` in the file of the settings of the session
covers the tools of the MCP server only. It names no file of the user, so
the question of the program stays.

The case of the Antigravity CLI in the test that mixes the backends
therefore reads a file and reports its result. It writes no file, because a
task that writes a file waits for the person for ever. The owner decides
whether the release adds a rule that covers the files of the user.

## Amendment: the resume of WezTerm of issue 272

Issue 272 fixed the resume of a worker of the Antigravity CLI on WezTerm.
The smoke of issue 260 found the gap on the real program.

### The observation of the real program

The proof ran the real Antigravity CLI 1.5.20 in a pane of WezTerm and in a
pane of Herdr 0.9.5. The proof used the real hook script of a session, so
every payload came from the real program. The proof never answered a dialog.

Observed on both runtimes. A new session that takes a prompt in the argv
fires the hooks `SessionStart`, `PreInvocation` and `Stop`. The field
`lastUserInput` holds the text of the prompt.

Observed on both runtimes. A resume with the flag `--conversation` and no
prompt fires no hook at all. The program restores the conversation of the
history, and it waits for an input.

Observed on both runtimes. A resume with the flag `--conversation` and the
flag `--prompt-interactive` fires the hooks `PreInvocation` and `Stop`. The
field `lastUserInput` holds the text of the prompt. The program fires no
hook of the start on a resume in most runs, and it fires it in some runs.
The proof of a resume therefore accepts any hook of the session.

Observed on both runtimes. A prompt with a line break reaches the program
whole. The field `lastUserInput` holds every line of the prompt.

This observation corrects the section "The resume of WezTerm" above. That
section said that the `PreInvocation` hook of a resumed session names the
conversation. A resumed session with no prompt fires no hook, so no hook
names the conversation.

### The decision

A resume with a follow-up message passes that message in the argv of the
program on WezTerm, the way the spawn of this backend passes its task in the
argv. The program takes the text as its first instruction, and the hook of
the invocation names it in the field `lastUserInput`.

Herdr keeps its path. The message goes into the composer of the program with
the command `herdr agent prompt`. The proof of the delivery is the same on
both runtimes: the text of the message in the field `lastUserInput` of a
hook of the session.

The extension sends the message into the pane no time on WezTerm. The
composer of the program holds no text at that moment, so the send would be
lost.

A resume without a follow-up message on WezTerm is refused. The program
fires no hook when it resumes a conversation with no prompt, so the proof of
that resume never holds. The refusal names the reason and it comes before
the reservation of the group, so a refused resume holds no group and
releases none.

### The proof of a resume

The proof of a resume with a message is a hook of the resumed session that
holds the text of the message in the field `lastUserInput` and that names
the conversation of the source run. The proof takes the observations of the
resumed run only. The program of the source run shares the session
directory of the resume, so its hooks reach the bridge of the resume.

The proof of a resume without a message is a hook of the resumed session
that names the conversation of the source run. The hook of the invocation is
the one that names it, because the program fires no hook of the start on a
resume. The proof takes the observations of the resumed run only, for the
same reason.

A resume without a message on Herdr has no proof either, because the
program fires no hook on a resume without a prompt. That resume fails after
the wait of the delivery bound, and it reports no success.

### The tests

The tests use the fake of the program. The fake fires no hook of the start
on a resume, like the real program does. The fake runs the real hook script
of the session, so every proof goes through the real code path.

The test files are `tests/agy-resume.test.ts` and
`tests/agy-resume-wezterm.test.ts`. The helper of the runtime of WezTerm is
`tests/agy-wezterm-helpers.ts`.

The test "a hook of the source run proves nothing about the resume" fires a
hook of the program of the source run after the resume. That hook reaches
the bridge of the resume, because both runs share the session directory. The
hook holds the text of the message and it names the conversation, and the
proof of the resume rejects it.

The real program confirmed the fix. A resume of a real conversation with
the flag `--conversation` and the flag `--prompt-interactive` fired the hooks
of the session, and the field `lastUserInput` held the text of the message.
The same hook named the conversation of the source run.

Evidence: the observation of the real program above, and the scenarios of
the tests.

## Note of 2026-12-11: the first turn and the reminder

The text above about the key `eager` is wrong for the interactive mode. The
key `eager` puts the report tool into the declarations of the first turn only
in the print mode.

The orchestrator measured agy 1.5.29 in a real pane. In the interactive mode,
neither the report tool nor `call_mcp_tool` is in the first turn. Both appear
from the second turn. The first turn of a worker therefore ends with text.

The reminder starts the second turn. The rule for the reminder of this backend
is now this. A cycle that ended with `fullyIdle: true` gets the reminder at
once, without the settle time of 30 s. An open call still blocks the reminder.
Each cycle gets one reminder, and a report of the cycle cancels it. The omp
and claude backends keep the settle time.

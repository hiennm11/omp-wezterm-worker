# Pane Workers

An OMP extension that runs a worker session independently inside a Herdr or
WezTerm pane or tab. The user sees a long task run live, and the main agent
keeps working. The worker runs in OMP, in Claude Code CLI or in Antigravity CLI.

## Language

**Worker**:
A separate CLI session that runs a task in a pane and reports to a
main session. It does not inherit the main conversation.
_Avoid_: Agent, subtask, background job

**Pane runtime**:
The program that opens the pane of a worker: Herdr or WezTerm. A worker keeps
the runtime that started it, so a tool that acts on that worker later uses the
same runtime. A run that the database holds from before the runtime existed
has no runtime, and the extension never guesses one for it. Every pane call
of a worker goes through this runtime.
_Avoid_: Pane program, terminal, backend

**WezTerm instance**:
The WezTerm GUI process that owns a worker pane, recorded at launch by its
`WEZTERM_UNIX_SOCKET` path, its process id, and its process start time. Every
WezTerm command for a job targets that recorded socket after checking that the
process is still the same live program. A dead or replaced process marks the
pane `gone` without sending a command. See ADR 0063.
_Avoid_: WezTerm session, WezTerm server, socket handle

**Main session**:
The OMP session that spawned the worker and receives its events.
_Avoid_: Parent session, host session

**Worker backend**:
The CLI that runs the worker: OMP, Claude Code CLI or Antigravity CLI.
_Avoid_: Model, provider, agent type

**Backend value**:
The name that a spawn uses for a worker backend: `omp`, `claude` or `agy`.
The value `agy` names the Antigravity CLI. The label of that backend in the
messages of the extension is `Antigravity CLI`.
_Avoid_: Backend label, program name

**Removed backend**:
The Codex backend. It was removed by ADR 0026. A run that the database still
holds with the backend `codex` loads as history. Every tool that gets such a
run refuses it.
_Avoid_: Legacy backend, old backend

**Mod validation**:
The check that Claude Code accepts the session-scoped mod before a worker starts or resumes. Warnings do not refuse the worker.
_Avoid_: Plugin check

**Contract file**:
The file in the session directory that holds the reporting contract of a
worker. The file of a Claude Code worker is `.claude-contract.md`. The file
of an Antigravity CLI worker is `.agy-contract.md`. The launch passes its path
to Claude Code, because Herdr refuses an argument with a line break. The hook
of the start of the session reads the path from the environment. The file
holds the same bytes for every run.
_Avoid_: Bootstrap prompt file, system prompt

**Report tool of the Antigravity CLI**:
The report tool of a worker of the Antigravity CLI. The client of the program
prefixes the tools of the MCP server with the name of the server. The report
tool of this backend therefore carries the name
`mcp_weztermworker_wezterm_worker_report`.
_Avoid_: Plain report tool

**Lazy tool of the Antigravity CLI**:
One of the tools `wezterm_worker_note_to_main` and
`wezterm_worker_notes_from_main`. The client of the Antigravity CLI loads
these tools as lazy tools. The model calls them through the built-in tool
`call_mcp_tool`.
_Avoid_: Eager tool

**Task**:
The self-contained instruction that a worker receives. It is the full input of
the worker. The worker never sees the main conversation.
_Avoid_: Prompt, request, job

**Result**:
The final task answer that a valid completion report transmits for the current
run and instruction cycle.
_Avoid_: Output, reply, response

**Preamble**:
The text that an assistant message carries alongside a tool call ("I'll read
that file."). It announces work. It does not answer.
_Avoid_: Lead-in, narration

**Steering message**:
A follow-up instruction sent to a running worker, so it changes course
without a restart.
_Avoid_: Follow-up, interrupt, correction

**Resume**:
Reopening a finished worker in a new pane from its own transcript. The worker
continues with its full history.
_Avoid_: Restart, continue, reopen

**Transcript**:
The session JSONL file of the worker. It is the authoritative record of what
the worker did and said.
_Avoid_: Log, history, session file

**Turn**:
One assistant message. A turn that issues a tool call is not the end of the
worker's work. Only a text-only turn concludes it. The missing report rule
uses the instruction cycle instead of the turn.
_Avoid_: Message, response, step

**File change**:
A tool call of a worker that writes to a file. The calls are `edit`, `write`
and `ast_edit`. The status tool counts them for an OMP worker.
_Avoid_: Edit, write operation

**Delivery**:
The act of putting a worker's result into the main session. The main agent
then reacts to it. A delivery that does not wake the agent is not a delivery.
_Avoid_: Notification, callback, push

**Delivery replay**:
The delivery of a result again after a restart lost it. The replay sends only
the results that the session owns and that never reached the main session.
_Avoid_: Redelivery, retry, resend

**Attachment delivery**:
The delivery of the result of a worker whose pane is gone. The attachment ends
the worker and delivers the result in the same step. The replay of a later
start cannot deliver it, because the worker ended before that start.
_Avoid_: Detached delivery, late delivery
**Event wake**:
The message that puts an actionable worker event into the main session. It
uses the channel of a delivery, and it names the event id. It happens once per
event. It holds no result text, and it never tells the worker to continue.
_Avoid_: Notification, event delivery, result delivery

**Registry**:
The file that records every worker, so a worker survives an OMP restart.
The new release keeps the records in a database. The old file stays as evidence.
_Avoid_: Index, cache, state

**Run row**:
The row of the database that holds the state of one run. A main session writes
the row only for a dirty run whose task it owns. A session that does not hold
the authority writes no row.
_Avoid_: Registry, execution record, worker event

**Dirty run**:
A run whose in-memory record changed in this session since the session loaded
the run or wrote it last. A session writes only a dirty run to its run row.
An unchanged finished run stays as the database holds it, so a stale copy
does not overwrite a repaired row. See ADR 0044.
_Avoid_: Changed job, pending write, run snapshot

**Worktree**:
The isolated git checkout an isolated worker works in, on its own branch.
_Avoid_: Sandbox, clone, workspace

**Clean worktree**:
A worktree with no uncommitted changes and no untracked files. The extension
removes only a clean worktree without the user saying so.
_Avoid_: Untouched worktree, pristine worktree

**Kept worktree**:
A worktree that the cleanup of a worker kept. The cleanup keeps a worktree
whose pane is open, whose pane list the extension cannot read, or that holds
uncommitted changes without the force of the user. A kept worktree keeps the
transcript directory of that worker too. The work and its transcript stay
together. See ADR 0046.
_Avoid_: Kept checkout, leftover worktree, stale worktree

**Prune**:
The removal of the worktree and the branch of an old worker whose every patch
the target branch already holds. The check compares the patches with
`git cherry`, so a rebase merge does not change the result. The prune never
forces, and its default is a dry run.
_Avoid_: Garbage collection, vacuum, sweep

**Target branch**:
The branch that must hold the work of a worker. The prune reads the ref
`refs/remotes/origin/HEAD` of the repository of the worker. A repository
without that ref asks the remote with `git ls-remote --symref origin HEAD`. A
repository that names no branch keeps its workers. The prune keeps the answer
of a repository for one call of the tool.
_See also_: Prune

**Stopped**:
The state of a worker whose pane the pane list confirms is gone. A close
request that the pane runtime accepted is not enough.
_Avoid_: Killed, terminated, closed

**Active worker count**:
The list of worker ids that count toward `maxActiveWorkers` at a launch. The
extension computes it from the local jobs, the lifecycle database, and the pane
list across every tab and every session that uses the same state directory. A
worker whose pane is gone drops from the count. An unreadable pane list keeps
the worker in the count. See ADR 0054.
_Avoid_: Running count, local active count

**Owner attestation**:
The note in `evidenceNote` that the owner passes to `wezterm_worker_cancel` for
a run without a pane runtime. The note states how the owner checked that the
worker stopped. The run ends as `cancelled` with an unconfirmed stop. A run
with a pane runtime never uses an owner attestation.
_Avoid_: Confirmed stop, force cancel, pane close

**Launch**:
A spawn or a resume that reached a pane. A launch that fails before the pane
exists does not count.
_Avoid_: Start, run, attempt

**Delivery proof**:
The evidence that a worker took its task. The evidence of a spawn is a
session file that the send created, or a transcript that grew past the size
that it had before the send. The proof of a resume is the text of its
message, because a resume shares the transcript of its source run. A launch
without the delivery proof fails, and it never reports a running worker.
_Avoid_: Launch receipt, delivery confirmation

**Readiness proof**:
The evidence that a program accepts an instruction. A program that shows a
startup question holds no composer, and a prompt in that state goes to the
question. A launch waits for the readiness proof before it sends the task.
The wait sends no text.
_Avoid_: Composer proof, startup check

**Busy pane**:
A pane of Herdr whose shell is not ready for a program. The command
`herdr agent start` refuses such a pane with the error `agent_pane_busy`.
Herdr sends no byte to the pane then, so the refusal starts no program. A
launch waits for the shell of the pane and tries again. See ADR 0056.
_Avoid_: Busy worker, blocked pane

**Pasted block**:
The composer of the OMP TUI renders a long multi-line task as one pasted
block. The Enter of the agent prompt does not submit that block, so the
worker never starts. One Enter key submits it. That Enter key is not a
second instruction. The launch sends the task text one time only.
_Avoid_: Multiline input, composer block

**Request**:
The span of work from one user prompt to the next. The limit on launches
applies to one request.
_Avoid_: Session, conversation, turn

**Usage**:
The tokens a worker used, summed from its transcript, the transcripts of its
subagents and the transcripts of its advisors. The status names the tokens of
the advisors apart, because they are part of the total. A missing value is
`unknown`, never an estimate.
_Avoid_: Consumption, cost, billing

**Communication check**:
The score that the extension gives to the text that the main session and the
workers exchange. The check starts the checker of the ste100 skill. A low
score adds a warning. The enforce mode refuses a task, a steering message and
a follow-up instruction that score below the minimum. A machine without the
skill gives the verdict skipped, and the tool never refuses a text then.
This verdict is not the acceptance verdict of a benchmark.
_Avoid_: Style check, lint, grammar check

**Task shape**:
The two sections that a task text needs: Target and Acceptance. Target names the
files that the worker can change and the files that it must not touch. Acceptance
names one command and its expected output. The check looks for the headings only.
The mode of the communication check sets the strictness.
_Avoid_: Task format, task schema

**Orchestrator**:
The main session while the skill wezterm-omp-pane-ops is loaded. It reads, grills the user, writes the task text and checks the report. It gives each change to a worker. It does the work itself only when the user confirms it for the current task.
_Avoid_: Manager, coordinator

**Thinking level**:
The level of thought that OMP gives a worker. The user selects the level of
each worker. The extension asks OMP for that level and never asks for
another. OMP maps a level that the model lacks.
_Avoid_: Effort, budget, reasoning level

**Advisor**:
A reviewer model that OMP attaches to a worker. It reads each turn of the
worker and injects notes. It does not approve an action.
_Avoid_: Watchdog, reviewer, supervisor

**Preset**:
A named set of worker values in the configuration file. A spawn can override each preset value.
_Avoid_: Profile, template

**Restricted tool list**:
A non-empty list that limits the tools available to an OMP worker. The worker report tool is added when it is absent.
_Avoid_: Tool preset

**Worker policy hook**:
The self-contained hook file in the session directory of an OMP worker that blocks forbidden shell commands on the `bash` tool. The launch passes it with `--hook`. See ADR 0057.
_Avoid_: Safety script, bash filter
## Agreed supervision terms

These terms describe the supervision model. The runtime enforces the acquisition, the release and the takeover of a task. It also checks the authority of the control tools `steer`, `cancel`, `cleanup` and `resume`, of the record tools `ack` and `resolve`, and of the delivery of a result. The runtime checks the authority of the automatic path of a monitor too. The end and the stop of a monitor run as counted actions, so the release waits for them.

**Task state**:
The worker's declared condition: working, waiting, needs input, or completed.
A missing or invalid declaration leaves the task state unknown.
_Avoid_: Pane state, process health

**Supervision owner**:
The main session with exclusive authority to control a worker and deliver its events.
_Avoid_: Watcher, daemon, recipient

**Main session**:
The session of the person. It holds supervision authority. Subagents cannot
control its workers. A subagent that starts a worker leaves it in this session.
The main session sets the shared message channel in `session_start`. A subagent
never sets this channel.
_Avoid_: Owner, primary session

**Subagent session**:
A session that OMP starts for an agent below the main session. It loads the
extension again in the same process. It binds no session, recovers nothing,
attaches no monitor and stops no monitor of the main session. It can read
workers and start one. It cannot control a worker.
_Avoid_: Child session, nested session, worker

**Read-only session**:
A main session that sees the records of a worker and does not hold its authority.
It does not control the worker. It writes no row of a run of that worker.
_Avoid_: Observer, guest

**Acquisition**:
The first claim of a task by the main session that started its worker. The
same session claims the task again after a restart. It claims the task back
when the lease of its session is free.
_Avoid_: Claim, lock, registration

**Session lease**:
The hold that OMP keeps for a session. The key of the hold is the session id.
A process holds the lease of a session at the first write of that session.
The host releases the lease when the session closes. The kernel releases it
when the process exits. The lease proves that no process holds the session.
_Avoid_: Session lock, session file, process table

**Takeover**:
The explicit handover of supervision to a main session. The previous owner
must release the task, or the extension must confirm that the process of the
previous owner ended. A session can also take back a task that it released.
_Avoid_: Resume, restart

**Vacant task**:
A task whose run ended and whose owner process is gone. Another session can
claim the task on demand.
_See also_: Takeover

**Worker event**:
A result, input request, or intervention condition that the main session must handle.
_Avoid_: Task, turn, notification text

**Result event**:
The actionable event that represents a completed or failed worker result. The delivery carries its id, and the main session must acknowledge it.
_See also_: Handling acknowledgement

**Expired event**:
A no-action event that the owner closes after its run and event exceed the expiry limit. The system records `expired`. It does not delete the event row.
_Avoid_: Accepted event, discarded event

**Handling acknowledgement**:
The main session's record that it handled a worker event and chose a
disposition. Receipt or inspection alone does not count as handling
acknowledgement.
_Avoid_: Delivery, acceptance

**Result acceptance**:
The main session's decision that a worker result satisfies its requirements.
_Avoid_: Task completion, delivery

**External wait**:
A declared pause for a named dependency whose change the worker can observe.
_Avoid_: Stall, task completion

**Pending worker event**:
A worker event that remains unhandled and still needs action from the main session.
_Avoid_: Unread message, undelivered result

**Execution loss**:
The confirmed end of a worker's execution when no evidence settles its task outcome.
An expected stop (cancel or deadline) or a run that never started marks open rows
as `unknown` without creating an `execution_loss` event. See ADR 0062.
_Avoid_: Task failure, completion

**Legacy result**:
A saved answer whose completion used the earlier text-only rule and remains unverified.
_Avoid_: Explicit completion, accepted result

**Report**:
The state that a worker declares through its own tool. Claude saves the report
in the run's JSONL file before it posts to the bridge. The owner reads that file
when it restores a released run. Claude also saves background observations in
a separate run JSONL file, so the owner can settle execution rows after takeover.
The report is the only evidence that the owner accepts.
_Avoid_: Answer, message, result

**Execution condition**:
What the supervisor knows about the execution of a worker. The worker started,
it runs, it stopped, it had an execution loss, or its health is unknown.
_Avoid_: Task state, worker state

**Instruction cycle**:
One stretch of worker work that starts at the task instruction or a steering input.
It ends at a terminal assistant boundary. That boundary is an assistant message
that ends its turn with text and holds no tool call. A tool result that follows
the last assistant message keeps the cycle open.
_Avoid_: Turn, assistant message, step

**Cycle start**:
The time of the last user entry of a transcript. It is the start of the current
instruction cycle. A report belongs to that cycle when the report was written
at or after that time. The start is unknown when the entry holds no valid
timestamp, and then every report belongs to the cycle.
_Avoid_: Cycle end, report time

**Execution record**:
A durable row that holds one unit of worker execution. The row holds the start
evidence and the settlement evidence. A record that never settles keeps an
unknown state.
_Avoid_: Tool call, task, background job

**Job result**:
The end of a background job as the transcript shows it. It is an entry of the type async-result, the result of the tool wait, the result of a read of `proc://bg_N` or the result of a kill of that job. One job ends through one of them. Only an OMP worker has a job result today.
_Avoid_: Completion, callback


**Declared background command**:
A command that outlives its turn and that the worker declares with `wezterm_worker_background`. Its open execution record blocks a completed report until the worker settles it.
_Avoid_: Background job
**Outstanding execution**:
An execution record that is open or unknown. It blocks a completion report.
_Avoid_: pending call

**Resource group**:
The shared transcript directory and worktree that two runs of one task use.
A run finds its group through its session directory.
_Avoid_: Session directory, worktree, task

**Group release**:
The end of the reservation of a resource group. A run releases its group when
the run ends and its pane is gone. The startup recovery releases a group whose
holder ended and whose pane is gone. A resume and a cleanup release a group
whose holder ended and whose pane is gone.
_Avoid_: Cleanup, deletion, cancel

**Launch attempt**:
One attempt to start a worker, with its own identity and reservation state.
The owner of the task settles it. Another session leaves it alone.
_Avoid_: Launch, spawn, request

**Launch reservation**:
A short-lived row in `launch_reservations` that holds one `maxActiveWorkers`
slot during a launch. A launch inserts the row inside one write transaction and
deletes it in a `finally` block. A row of a dead process does not count and is
removed. See ADR 0064.
_Avoid_: Launch attempt, slot lock, pending launch

**Unresolved launch**:
A launch attempt that a crash left without a receipt. It holds no counted capacity. It raises one event and waits for the owner.
_Avoid_: Failed launch, lost worker, uncertain launch

**Owner resolution**:
The owner's record of an unknown task outcome. It does not create a worker completion report.
_Avoid_: Acknowledgement, report, result acceptance

**Disposing**:
The state of a resource group whose deletion started. It refuses every new run against it.
_Avoid_: Deleted, cleaned, closed

**Release**:
The end of the supervision of a task. The worker keeps running and the authority moves to another session. The session that released the task keeps no bridge, no client and no run state of the worker, so no observation of the worker reaches it any more.
_Avoid_: Cancel, stop, close

**Drain**:
The wait for the external actions that a release started before it gives the authority away.
_Avoid_: Wait, flush, cleanup

**Closing release**:
The release that a main session makes when its session closes. It gives back
the tasks that the session still supervises. The next program of the same
session takes over the running worker through the released row. The answer of
the lease is not evidence that the old owner is alive, because the new program
holds the lease itself.
_Avoid_: Session end, disposal, shutdown

**Session switch**:
The host event that confirms a move to another session. The extension releases
the tasks of the old session, binds the new session id, and attaches tasks that
the new session already owns. See ADR 0022.
_Avoid_: Session start, shutdown

**Native bridge**:
The link that connects a native worker to the main session. It carries the
observations of the worker and the commands of the owner. A new owner starts a
new bridge, and the worker follows it through the handover file.
_Avoid_: Plugin, adapter, socket

**Session-scoped mod**:
The Claude Code plugin that a worker session loads. It lives in the session directory of the worker and holds the report tool.
_Avoid_: Extension, plugin directory, hook

**Accepted input**:
An instruction that the native program accepted. It is not yet a delivered input.
_Avoid_: Received message, queued message, receipt

**Delivered input**:
An accepted instruction that the native program transmitted into a cycle.
_Avoid_: Accepted input, processed message

**Permission request**:
A native request that asks the person for the approval of a call. The person
answers it in the pane. The settlement of the call resolves the request, because
the decision of the person arrives without the id of the call.
_Avoid_: Approval, tool check, dialog

**Approval policy**:
The setting that decides when a native worker asks the person for the approval
of a command. The values are `untrusted`, `on-request` and `never`. No value
means that the worker keeps the policy of the user.
_Avoid_: Sandbox mode, permission, approval mode

**Startup block**:
The state of a native worker whose session did not start because an unanswerable startup dialog waits for the person in the pane. Allowed folder-trust and add-directory dialogs are answered automatically (ADR 0058).
_Avoid_: Dialog, permission request, idle worker

**Rate limit**:
The state of a Claude or Antigravity CLI worker that reached the usage limit of
its account. The worker stops its work, and the run stays running. The event
`rate_limited` tells the owner. The owner decides to cancel the worker or to
wait.
_Avoid_: Execution loss, startup block, failed worker

**Stall**:
A worker cycle that makes no transcript progress for 600 seconds while work stays open. A thinking stall and an open call stall are two kinds of stall. Each stall raises one event for the owner.
_Avoid_: Hang, freeze, timeout

**Thinking stall**:
An OMP worker cycle that remains in the thinking state for 600 seconds after its last transcript entry. It raises one event for the owner.
_Avoid_: Missing report, idle worker

**Open call stall**:
A worker cycle that holds an open tool call for 600 seconds without progress. It raises one event for the owner.
_Avoid_: Missing report, hung call, timeout

**Report reminder**:
The instruction that the extension sends into the pane of a worker whose cycle ended without a report. One instruction of the owner gets one reminder. The reminder goes to the pane of that worker only. The owner wakes when the worker does not report within the grace of the reminder.
_Avoid_: Steer, wake, notification

**Native cycle**:
The native turn that carries one instruction. A cycle starts at the accepted instruction and ends when its turn ends.

**Run snapshot**:
The account that a native worker gives to a new owner about its own state. The
account names the current cycle, the instruction that waits for a cycle, the
calls that run and the permission requests that wait.
_Avoid_: Checkpoint, state dump, sync

**Restored run**:
A native run whose owner starts again. The run holds only what the new owner
saw since then and what the run snapshot told it. Its counts of turns and
tokens start at the restart.
_Avoid_: Recovered run, resumed run

**Native background task**:
A command that a native worker starts in the background. It settles through its own notification or through a stop of the task, and not through the return of the call that started it.
_Avoid_: Background call, foreground tool, background job

**Measured usage**:
The token counts that the native program reported for its turns. A count that the program did not report stays missing.
_Avoid_: Estimated cost, token estimate, zero usage

**Pending event**:
An event of a worker that nobody handled yet. The status tool lists it, and the owner acknowledges it with its event id.
_Avoid_: Open event, unread event, notification

**Stop intent reconciliation**:
The act of settling the stop intents that a restart left pending. It reads the pane state of each run. A gone pane confirms the intent, and an existing pane fails the intent.
_Avoid_: Stop retry, pane check, intent repair

**Monitor authority**:
The authority that a session needs to end a worker with its monitor. A session that released its task, or that lost it to another session, has no monitor authority and its monitor stops without a write.
_Avoid_: Ownership, monitor, session identity

**Supervision line**:
The line of the status tool that tells if a monitor of this process watches an active worker. The line `NOT SUPERVISED` names a task that this process owns without a monitor. The line `read-only here` names a task that another session or process owns, and it does not claim that the owner is gone.
_Avoid_: Orphan, unsupervised, ghost

**Counted action**:
An external action that the runtime counts until it settles. The release waits for the counted actions that started before it. The end and the stop of a monitor run as counted actions.
_Avoid_: Operation, call, write

**Open turn**:
The cycle of a run that no completed turn closes. A stop interrupts the open turn of a native worker before it ends the program of the worker.
_Avoid_: Running turn, current cycle

**Released client**:
A bridge that its session closed with a release. A closed bridge delivers no message to its handler, so the released session receives no observation of the worker.
_Avoid_: Live client, stale client

**Report file**:
The file of a session directory that holds the reports of a run. The file keeps a report that arrived while no owner held the task.
_Avoid_: Transcript, log, bridge

**Proof**:
A run of the protocol harness in `tooling/backend-proof/` against a real native program. It shows what the native program does. It never shows what the extension does.
_Avoid_: Smoke, end-to-end test, trial

**Antigravity CLI**:
The native program that the backend value `agy` runs. The label of the backend in the messages of the extension is `Antigravity CLI`. The program names its own binary `agy`. A worker of this backend runs a real session of the program in a pane.
_Avoid_: agy, Gemini CLI, Codex

**Effort of the Antigravity CLI**:
The effort of a worker of the Antigravity CLI. The parameter `thinking` maps to the flag `--effort` of the program. The program accepts only the values `low`, `medium`, `high`, `xhigh` and `max`.
_Avoid_: Thinking level, effort

**Session scope of Antigravity CLI**:
The scope of the hooks and of the MCP servers that holds for one session of the Antigravity CLI. The launch passes the folder of the session with the flag `--add-dir`. The folder holds the file `.agents/hooks.json` and the file `.agents/mcp_config.json`.
_Avoid_: Global scope, project scope

**Rule of the report tools**:
The rule of the key `permissions` in the file of the settings of a session of the Antigravity CLI. The rule lets the call of the report tools run without a prompt of the person. The rule covers the report tools of the session only.
_Avoid_: Allow rule, permission rule

**Trust dialog**:
The dialog of Antigravity CLI that asks for the trust of the workspace before the first turn. The dialog blocks the session. The proof never answers it.
_Avoid_: Permission prompt, startup block

**Trusted workspace of an Antigravity CLI worker**:
The working folder that the extension trusts for one session of an Antigravity CLI worker. The extension trusts any folder that passes the folder rule of ADR 0058, on both isolated and non-isolated spawns and on resume. The session settings file holds that folder in `trustedWorkspaces`, and the trust store of the user stays unchanged. The home folder, each parent of the home folder and each drive root get no trust.
_Avoid_: Trust store of the user, trust dialog

**Session scope**:
The scope of the hooks and of the MCP servers that holds for one session only. Antigravity CLI loads the scope with the flag `--add-dir`. The flag `--settings` cannot carry the hooks and the MCP servers. The scope writes no global file and no file of the repository.
_Avoid_: Global scope, project scope

**Hook**:
A command that the native program of a worker runs at a named point of a session. A hook can send an answer to the program.
_Avoid_: Plugin, event, listener

**Smoke**:
A run of the real extension through its own tools against a real native program. It shows what the extension does. A criterion of a backend closes with a smoke or with a test of the behavior, and never with a proof alone.
_Avoid_: Proof, trial, integration test

**Direct input**:
A task text that the person types into the pane of a running native worker. It joins the same run and opens a new instruction cycle. The arrival of the input and its native delivery are separate evidence.
_Avoid_: Steering input, manual prompt

**Worker channel**:
The shared space where the main session and one worker exchange channel notes.
It belongs to one task. Each side writes its own file in the session
directory, and a resume of the task finds the same files. A note never steers
a worker and never wakes the main session. A worker of Claude Code reads the
channel through the bridge of its run.
_Avoid_: Board, message, agent

**Channel note**:
A short piece of free text that travels over a worker channel. It changes no
state of the task. A note of the worker names the run that wrote it, and a
note of the main session names no run. The text holds 4000 characters at
most. A note that reaches a worker of Claude Code becomes the next prompt of
the worker, and that turn is no instruction cycle.
_Avoid_: Board, message, agent

**Fact**:
A named piece of text that the main session controls. A fact has a key, a
text, a writer, a time and a state. The key is unique in the store. The text
holds 4000 characters at most. A new fact with an existing key replaces the
older fact, and the replaced line stays in the file.
_Avoid_: Note, board, message

**Promoted fact**:
A fact that the main session stored with `wezterm_worker_facts`. It lives in the facts folder of the
state directory. Only a promoted fact reaches a worker through a snapshot. The main
session can retract it, and a retraction is a new line in the same file.
_Avoid_: Fact, note

**Fact snapshot**:
The frozen texts of the promoted facts that a worker receives at its spawn.
It lives in the session directory of the worker. The bootstrap prompt of the
worker holds it. A resume keeps the snapshot of its source run. The snapshot
never changes, so a later retraction does not reach a worker that started.
_Avoid_: Fact, note, channel note

**Cycle of the Antigravity CLI**:
The instruction cycle of a worker of the Antigravity CLI. It starts at the
first `SessionStart` or `PreInvocation` hook that holds the accepted text in
the field `lastUserInput`. It ends at a `Stop` hook with the field `fullyIdle`
and the value true. A `Stop` hook with another value leaves the cycle open.
The cycle lives in the file `.wezterm-worker-cycle.json` of the session
directory, so the report of the worker and the owner name the same cycle.
_Avoid_: Turn, instruction cycle of OMP

**Delivery proof of the Antigravity CLI**:
The text of an accepted input in the field `lastUserInput` of a hook of the
session. It proves that the program took a task or a steering text. The
state of the agent in Herdr proves nothing for this backend.
_Avoid_: Delivery proof, wait flag

**Conversation of the Antigravity CLI**:
The session of the program that the flag `--conversation` names. The program
reports its id in the payload of a hook of the session. The extension keeps
that id on the job of the run, so a resume restores the history of the run.
A hook of the resumed session proves that the program restored the
conversation. The program fires no hook of the start on a resume.
_Avoid_: Native session id, transcript

**Resume of the Antigravity CLI**:
A new run of the Antigravity CLI that restores the conversation of its source
run. It starts the program with the flag `--conversation` and that id. It
uses the same session directory and it sends no task. It keeps the backend
and the history of its source run. On WezTerm the follow-up message travels
in the argv of the program, the way the task of a spawn travels.
_Avoid_: Restart, recovery

**Native history of the Antigravity CLI**:
The history of a conversation of the Antigravity CLI. It lives outside the
session directory of a run, so the cleanup of a run never removes it.
_Avoid_: Report file, session directory

**Report file of the Antigravity CLI**:
The file of a session directory that holds the reports of a run of the
Antigravity CLI. The MCP server of the session writes it, so the report of
the worker reaches the owner through the real code path.
_Avoid_: Report file, bridge log

**Permission prompt of the Antigravity CLI**:
A question that the program of a worker asks the person. The question asks
about a call that is not a shell command. The box of a shell command is the
permission box. The first release creates no event for a prompt that the
extension cannot see. The extension never answers a prompt.
_Avoid_: Permission request, trust dialog, permission box

**Permission box**:
The box that Antigravity CLI or Claude Code shows when a shell command of a
worker needs permission. The Antigravity CLI box holds "Requesting permission
for:", the command, "Run this command?" and four numbered items. The Claude
Code Bash box holds "Bash command" or "Run shell command", dashed dividers,
"Do you want to proceed?" and numbered items. The pane can cut a long command
at the column of the pane. The orchestrator answers an open shell-command box
on Herdr with `wezterm_worker_answer_permission`. The extension never answers
the box on its own. See ADR 0041 and ADR 0068.
_Avoid_: Permission request, permission prompt, trust dialog

**Permission bypass**:
The choice of a worker of the Antigravity CLI that approves every tool call
of that worker. The program then shows no box, and the person answers no
question. The worker with the bypass runs in a worktree of its own. The
choice stays with a resume of that worker.
_Avoid_: Permission box, permission prompt, trust dialog

**Ask before commands**:
The choice of a worker of the Antigravity CLI that adds the rule
`permissions.ask: ["command(*)"]` to the settings of the session. The program
then shows a permission box for every shell command. Without this choice the
program in the mode `auto` shows no box. The choice conflicts with the
permission bypass. The choice stays with a resume of that worker.
_Avoid_: Permission box, permission bypass

**Permission answer**:
The decision that the orchestrator sends through `wezterm_worker_answer_permission`
for an open shell-command permission box of an `agy` or `claude` worker on
Herdr. The tool reads the pane again and compares the command without white
space. For `agy`, `allow_once` sends `enter` and `deny` sends `4`. For `claude`,
`allow_once` sends the digit of the exact `Yes` row and `deny` sends the digit
of the exact `No` row. It never selects a permanent rule row. See ADR 0041 and
ADR 0068.
_Avoid_: Auto-approve, blind key press, permission override

**Waits for a permission**:
The state of a worker whose pane holds a permission box. The status of such
a worker names the state and the command of the box. The state ends when the
box is gone.
_Avoid_: Permission box, permission request, startup block

**Row of the ledger of the Antigravity CLI**:
One call of a worker of the Antigravity CLI. The `PreToolUse` hook opens the
row. The `PostToolUse` hook settles the row of the same call. A
`PostToolUse` hook with the field `error` settles the row as failed. A call
of the report tool opens no row. An open row blocks a completion report,
except a superseded orphan foreground row.
_Avoid_: Call, execution row, background job

**Orphan foreground row**:
A foreground row of the ledger of the Antigravity CLI (`agy.pretooluse`) that
holds no `PostToolUse` settlement, for example after a denied permission box.
When a later settled foreground call of the same run supersedes it, the row
does not block a completed report of the current cycle. A background row
(`agy.stop`) and a trailing foreground row still block completion. See ADR 0043.
_Avoid_: Stuck call, dropped hook, background task

**Background task of the Antigravity CLI**:
A command of a worker of the Antigravity CLI that outlives its turn. The
program names it with a `Stop` hook that holds the field `fullyIdle` and the
value false. A later `Stop` hook with the value true settles the row of the
task.
_Avoid_: Background job, background call, native background task

**Startup block of the Antigravity CLI**:
A worker of the Antigravity CLI that waits at a startup dialog that the
extension could not answer. The error `agent_not_ready` of `herdr agent start`
and a missing `SessionStart` hook prove the block. The status tool names
`Antigravity CLI` for this event. Once the person unblocks the composer, the
monitor sends the pending task prompt and the `SessionStart` hook resolves the
event. See ADR 0058.
_Avoid_: Trust dialog, startup block of Claude Code

**Usage of the Antigravity CLI**:
The token counts of a worker of the Antigravity CLI. The program reports no
count in its TUI, so every field stays missing. The status tool and the
delivery show the word `unknown` for each missing field. The extension never
writes a zero.
_Avoid_: Measured usage, usage report

**Wake mark**:
The line `wake: not delivered` that `wezterm_worker_status` prints under a pending event when the table `deliveries` holds no attempt in the state `sent` for that event. Once a `sent` attempt exists, the mark goes away.
_Avoid_: Refusal flag, failed wake column

**Session retention**:
The manual command `npm run retention` that lists or removes old session directories under `<stateDir>/sessions`. The default run is read-only. `--apply` deletes only directories whose runs all pass every keep rule, and it keeps every database row, worktree and branch. See ADR 0065.
_Avoid_: Auto-purge, database cleanup, transcript vacuum

**Dialog stall**:
The condition `dialog_stall` that a monitor raises on Herdr when an OMP or Claude Code worker waits at a dialog without new activity. The rule lifts one event per silent period, resolves it when new activity arrives, and sends no key to the pane.
_Avoid_: Auto-answer, permission request

**Handoff note**:
The Markdown document that records the state of a main session and its workers so a successor session can continue the work without a model call.
_Avoid_: Handoff, Brief, Summary

**Successor session**:
Another CLI session, such as `agy` or `claude`, that reads a handoff note after the main session runs out of tokens. It is read-only and holds no authority over any worker.
_Avoid_: Handoff, Replacement session, New main session

**Database lock wait**:
The fixed 1000 ms `PRAGMA busy_timeout` that each SQLite connection sets before every other statement. It absorbs short cross-process write locks without losing a write. See ADR 0059.
_Avoid_: Lock timeout, busy retry

**Poll pause**:
The 5000 ms window during which every poll callback of a session skips work after one database lock error. It reduces lock contention across processes. See ADR 0059.
_Avoid_: Backoff, cooldown

**Deferred write step**:
A named post-end step or event wake that retries every 5000 ms on a lock error. Each retry round stops at its first lock error. At `session_shutdown`, the extension flushes waiting database steps (including `markSent`), stops at its first lock error, and skips unstarted deliveries and event wakes so the next start replays them. See ADR 0059 and ADR 0060.
_Avoid_: Pending write, background flush

**Session recovery**:
The ordered steps that restore supervision at `session_start`, `session_switch`, and `session_branch`. Each step and each worker runs separately. A non-lock error logs and does not stop later steps. A lock error stops the pass after one lock wait and retries every 5000 ms until complete, switched, or shut down. See ADR 0060.
_Avoid_: Startup loop, boot sync

**Blocked completion**:
The condition `completion_blocked` that a monitor raises after 120 seconds when a `completed` report of the current cycle cannot finish because an execution row or native turn stays open. The wake names the blocker and tells the owner to steer or cancel the worker. See ADR 0061.
_Avoid_: Stuck completion, silent block

## Eval terms

**Experiment**:
One run of one task with one model and one effort. It holds evidence. It is not the result of a worker.
_Avoid_: Trial, test run, benchmark

**Benchmark run**:
Every experiment of one plan, written to one artifact directory.
_Avoid_: Batch, session, evaluation

**Acceptance verdict**:
The value `PASS`, `FAIL` or `BLOCKED` that an external verifier gives a fixture. The report of a worker never sets it. A verdict of the communication check is not an acceptance verdict.
_Avoid_: Job status, worker report, self-assessment

**Dataset version**:
The version string of a dataset directory. A change to a fixture, a task text or a verifier changes the version.
_Avoid_: Dataset tag, snapshot

**Fixture checksum**:
The SHA-256 of the sorted list of the paths and bytes of a fixture. It proves that two runs started from the same tree.
_Avoid_: Hash, fingerprint

**Protected path**:
A path that the runner copies from the dataset template before the verifier runs. It stops a worker from weakening a test.
_Avoid_: Read-only file, immutable path

**Measured cost**:
The cost that the provider reported for a model call, summed from the transcript. A missing value stays `unknown`.
_Avoid_: Estimate, price table, zero cost


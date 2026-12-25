# The Antigravity CLI backend

This file holds the rules of the Antigravity CLI backend.

The Antigravity CLI backend runs a real session of the Antigravity CLI in a pane.
The session loads the hooks and the MCP server of the session directory of
the worker. The worker holds the contract and takes its task.

| Rule | Behavior |
|---|---|
| The spawn | A spawn that names `agy` starts a session of the Antigravity CLI in a pane of Herdr or of WezTerm. |
| The label | The messages of the tools name the backend `Antigravity CLI`. |
| The stored run | A run that the database holds with the backend `agy` loads as history. |
| The configuration | The key `agyBin` names the binary of Antigravity CLI. The default is `agy`. |
| The scope | The launch passes the folder of the session with the flag `--add-dir`. The extension never writes under `~/.gemini/`. |
| The trust | The extension trusts any allowed working folder in `trustedWorkspaces` of the session settings file, on both isolated and non-isolated spawns and on resume. It refuses the home folder, each parent of the home folder and each drive root. The trust store of the user never changes. |
| The contract | The extension writes the contract of the worker into the file `.agy-contract.md` of the session directory. A `SessionStart` hook puts the contract into the session. The contract names the report tool `mcp_weztermworker_wezterm_worker_report` and the lazy tools of the server `weztermworker`. The model calls the lazy tools through the built-in tool `call_mcp_tool`. |
| The task | Herdr takes the task with `herdr agent prompt`. WezTerm takes it in the argv of the program. |
| The proof | The text of the task in the field `lastUserInput` of a hook proves the delivery. |
| The parameters | The parameter `model` maps to the flag `--model`. The parameter `thinking` maps to the flag `--effort`. A spawn that gives both is refused. The parameters `tools` and `advisor` are refused. |
| The permissions | The session holds a rule that lets the report tools of the session run without a prompt of the person. The rule covers the report tools only. |
| The ask rule | The spawn accepts the parameter `askBeforeCommands`. The settings of that worker then hold the rule `permissions.ask: ["command(*)"]`, so the program shows a box for every shell command. The worker needs no worktree of its own. The parameter conflicts with `bypassPermissions`. A resume of that worker keeps the choice. See [ADR 0048](adr/0048-the-parameter-askbeforecommands-gives-an-agy-worker-the-permission-box.md). |
| The permission bypass | The spawn accepts the parameter `bypassPermissions`. A worker with that parameter starts the program with the flag `--dangerously-skip-permissions`, so it runs every tool call without a box. The worker must be isolated, so the spawn refuses a worker with the bypass and no worktree of its own. A rule of the user with the value `deny` or the value `ask` still applies. A resume of that worker passes the flag again. The monitor of that worker reads no pane, because the program shows no box. See [ADR 0047](adr/0047-an-agy-worker-can-bypass-permissions.md). |
| The report | The worker calls the tool `mcp_weztermworker_wezterm_worker_report` of the MCP server of the session. The client of the program prefixes the tools of the server with the name of the server. The report lands in the report file of the run. The report binds to its run and to its instruction cycle. |
| The cycle | The cycle starts at the first `SessionStart` or `PreInvocation` hook that holds the accepted text in the field `lastUserInput`. The cycle ends at a `Stop` hook with the field `fullyIdle` and the value true. |
| The steering | A steering text goes into the composer of the program. The text of the steering text in the field `lastUserInput` of a hook proves the delivery. The extension never uses the flag `--wait`. |
| The channel | The worker calls the tools `wezterm_worker_note_to_main` and `wezterm_worker_notes_from_main`. The client of the program loads them as lazy tools, so the model calls them through the built-in tool `call_mcp_tool`. The main session calls the same tools for every backend. |
| The facts | The main session manages promoted facts with `wezterm_worker_facts` and passes selected keys to a worker at spawn with the parameter `facts`. The contract file `.agy-contract.md` holds the snapshot of those facts. See ADR 0055. |
| The reminder | One instruction of the owner gets one reminder when a cycle ends without a report, as ADR 0028 says. |
| The resume | A resume starts the program with the flag `--conversation` and the id of the conversation of the source run. The resume uses the same session directory and it sends no task. A resume keeps the backend and the history of its source run. On WezTerm the follow-up message travels in the argv of the program, the way the task of a spawn travels. |
| The proof of a resume | The text of the follow-up message in the field `lastUserInput` of a hook of the resumed session proves the delivery. The same hook names the conversation of the source run. A resume without a message proves its delivery with the conversation that a hook of the resumed session named. A resume that proves nothing fails. A resume without a message on WezTerm is refused, because the program fires no hook when it resumes a conversation without a prompt. |
| The stop | A stop kills only the pane of the selected worker. On WezTerm, every pane command checks the recorded WezTerm instance first and sends no command to a dead or unknown instance. The pane list confirms the stop, or a dead WezTerm instance confirms it. |
| The cleanup | The cleanup keeps the dirty work and the native history of the conversation. |
| The release | A release keeps the worker running and gives the authority away. |
| The takeover | The new owner starts a new bridge, and the worker finds it through the handover file. |
| The recovery | The process table finds a live worker of this backend by the session directory in its command line. A launch without a receipt never starts a second worker. |
| The usage | The program reports no token count. The status of such a worker shows the value `unknown`. |
| The ledger | A `PreToolUse` hook opens a row of the ledger. A `PostToolUse` hook settles the row of the same call. A `PostToolUse` hook with the field `error` settles the row as failed. A call of the report tool opens no row. An open row blocks a completion report. |
| The background task | A `Stop` hook with the field `fullyIdle` and the value false opens the row of a background task. A later `Stop` hook with the value true settles that row. A row that the supervisor cannot link stays open. |
| The startup block | When `herdr agent start` returns `agent_not_ready`, the extension answers an allowed trust dialog, waits for the composer and sends the task. When the folder or dialog is refused, the pane stays open and the monitor creates `startup_blocked` naming `Antigravity CLI`. Once the person unblocks the composer, the monitor sends the pending task and `SessionStart` resolves the event. |
| The activity | The worker writes no OMP transcript. The last hook observation is the sign of activity, so the idle deadline never stops a worker that keeps working. |
| The permission event | The first release raises no permission event. The proof holds no observation of a request. Issue 256 records a probe that can give the fact. |
| The permission box | The monitor reads the pane of the worker at the poll interval. A pane that holds the line "Requesting permission for:" and the question "Run this command?" shows a box. The extension records the command of the box and raises one notice for it. A poll that finds the same box raises no second notice. A new command is a new box, and it raises a new notice. The state of the worker becomes "waits for a permission", and the status of the worker names that state and the command. The state clears when the box is gone. The pane cuts a long command at the column of the pane, and it does not cut at a space. The extension joins a cut line with no space, so the word before the cut stays one word. The extension never sends a key into the pane, so the orchestrator answers the box. The first release covers Herdr only. A worker on WezTerm reads no pane, and the extension refuses nothing. |
| The folder of the work | The file of the task of a worker names the path of the worktree. It says that the shell commands of the worker must run in that path. |
| The rate limit | When a `Stop` hook closes a cycle with `RESOURCE_EXHAUSTED` and no bound report, the hook writes `stopError` with `closedAt` to the cycle file and the monitor raises `rate_limited` with no reminder and no `missing_report`. The run stays `running`, and a new cycle resolves older open `rate_limited` events from the database. See [ADR 0032](adr/0032-a-rate-limit-of-a-claude-worker-raises-an-event.md). |

See [ADR 0038](adr/0038-the-antigravity-backend.md), [ADR 0039](adr/0039-the-extension-trusts-the-folder-it-creates-for-an-agy-worker.md) and [ADR 0058](adr/0058-the-extension-answers-the-startup-dialogs-of-a-native-worker.md).
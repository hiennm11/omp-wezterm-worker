# Development

This file holds the commands of the repository and the benchmark of the models.

The commands need Node 22 or later. Node reads the TypeScript files directly,
so the suite needs no build step and no test framework.

| Command | What it does |
|---|---|
| `npm test` | Run every test. The integration tests spawn a real worker in a real pane. |
| `npm run test:unit` | Run only the tests that need no worker. They run one file at a time. |
| `npm run test:integration` | Run only the tests that spawn a real worker. |
| `npm run test:integration:panes` | Run only the integration tests that read the pane list. They run one at a time. |
| `npm run test:integration:free` | Run the integration tests that do not read the pane list. They run one file at a time. |
| `npm run lint` | Check the format and the lint rules. |
| `npm run lint:fix` | Apply the fixes that Biome can apply. |
| `npm run ste100` | Score every agent-facing document with the checker of the ste100 skill. The score must reach 80. |
| `npm run trial` | Run the Windows trial with real workers. It writes `docs/trials/windows-trial.md`. |
| `npm run proof:claude` | Run the compatibility probe against a real Claude Code session. It needs an evidence directory. |
| `npm run proof:agy` | Run the compatibility probe against a real Antigravity CLI session. It needs an evidence directory. |
| `npm run smoke:claude` | Run the smoke test of the Claude Code backend. It starts a real session, reports, resumes, steers and cancels. It closes only the panes and the processes that it created. |
| `npm run smoke:agy` | Run the smoke test of the Antigravity CLI backend. It starts a real session, reports, steers, notes, resumes and cancels. It closes only the panes that its own tools returned. It never answers the trust dialog of the program. |
| `npm run typecheck` | Type check the extension, the tools and the tests. |
| `npm run check` | Run the lint, the type check, the scores and the tests. |

The integration tests need `omp`, `claude` and `herdr` on PATH, and a Herdr session
(`HERDR_ENV=1`). Run them in a throwaway session with `HERDR_SOCKET_PATH` set
to that session, so that a test never touches the panes of your own session.
A new session holds no workspace. Create one first with `herdr workspace create`,
and set `HERDR_WORKSPACE_ID` to its id. Without a workspace, every spawn fails with
"The spawn tool returned no pane id".
Without them the tests report that they cannot run. They never report a pass
they did not observe.

Every test file runs one at a time. A test that counts the panes would see the
panes of the other test. A check also starts real workers and real panes, so
two checks that run at the same time load the machine twice. Run one check
at a time.

## The temp root of the unit tests

The script `test:unit` loads the module `tests/temp-root.ts` with `--import`.
The module makes one directory in the temp folder of the machine. The name of
the directory starts with `wt-run-`. The module points `TEMP`, `TMP` and
`TMPDIR` at that directory, so every temp file of a unit test lands inside it.
The module removes the directory when the process exits, so a test that never
removes its temp files leaves nothing behind.

The module also guards `DatabaseSync` from `node:sqlite`. It refuses each open
of a database file inside the default state directory. It writes one line to
the standard error output, sets a failed exit code and throws an error.

The module also sets a fixed fake Herdr environment for the test process. It
sets `HERDR_ENV` to `1`, `HERDR_WORKSPACE_ID` to `w1`, `HERDR_PANE_ID` to
`w1:p1` and `HERDR_TAB_ID` to `w1:t1`. It sets `HERDR_SOCKET_PATH` to a file
inside the temp root that does not exist, so no unit test can reach a real
Herdr server. It deletes `WEZTERM_PANE`, `WEZTERM_UNIX_SOCKET`,
`OMP_WORKER_SESSION_DIR` and `PI_SESSION_FILE`. With this fake environment, `npm run test:unit` passes in a
plain terminal and in CI.

The integration tests do not load the module. They start real programs that
need the normal temp folder of the machine.

## Continuous integration

The workflow `.github/workflows/check.yml` runs on every pull request and on
every push to `master`. It runs on `windows-latest` with Node 22. One job runs
`npm run lint` and `npm run typecheck`. A second job runs `npm run test:unit`.
Each job runs `npm ci` first.

The workflow does not run `npm run ste100`, because the ste100 checker lives in
a private repository. Run `npm run ste100` on the machine of the owner. The
workflow also does not run the integration tests, because they need a real
Herdr session.

## The essential tests

Each test prevents the loss of one behaviour. A change that breaks a behaviour
breaks a test.

| Test | The behaviour it protects |
|---|---|
| `transcript.test.ts` | A preamble is not the result. A new user message resets the counts. A resumed worker reports only a turn beyond its baseline. |
| `config.test.ts` | The environment wins over the file. A value of the wrong type leaves the default. A malformed file leaves the defaults. A nonzero idle deadline is refused with guidance. A score outside the range is refused with guidance. The settings function refuses a score outside the range. The settings function keeps a wrong mode and a wrong score type. Two problems in one file give both guidance messages. |
| `registry.test.ts` | A running worker with a pane comes back as alive. A job of the wrong shape does not break the load. The write is atomic. |
| `run-authority.test.ts` | A session that does not hold the authority keeps the row of the owner. A run without an ownership row gets its first row. A session without an identity writes the row of the run. A run of a task that another session released gets no row. The release writes the row of the run that it releases. |
| `stop.test.ts` | A cancel ends a worker only when the pane list shows the pane gone. An unreadable pane list does not count as a closed pane. An unconfirmed stop leaves the worker running, and a retry ends it. |
| `stop-reconcile.test.ts` | The verdict follows the pane state and never guesses. A pending intent is confirmed when its pane is gone. A run without a pane counts as gone. A pending intent fails when its pane still exists. A pending intent stays pending when the pane list cannot be read. The reconciliation leaves the intent of another session alone. A pending intent refuses the action and a settled intent does not. |
| `stop-intent-gate.test.ts` | The cleanup refuses a run with a pending stop intent and goes on after the confirmation. The status shows the pending stop intent of a run. |
| `worktree-leftover-dir.test.ts` | A process holds the empty directory of a removed worktree. The removal waits and succeeds after the process ends. A held directory is reported after the wait. A directory with a file and a directory that git still lists are kept. |
| `worktree-origin-gone.test.ts` | A worktree whose start folder is gone or empty is removed by cleanup and prune. Cleanup keeps the branch and keeps a dirty worktree. Prune removes the worktree and its merged branch. |
| `steer.test.ts` | A steer call sends the instruction once. The transcript confirms the delivery. An unrelated message does not confirm it. An old message with the same text does not confirm it. An unconfirmed delivery is not sent again. |
| `monitor.test.ts` | A worker with no deadline never times out. An active worker still times out at the total deadline. A worker that keeps writing is not stopped as idle. A resumed worker does not report its old answer. |
| `monitor-authority.test.ts` | The verdict follows the owner, the session and the phase. The monitor of the owner ends an overdue worker. A released task stops its monitor and leaves the worker alone. A task that another session took stops the monitor of the old session. The releasing phase makes the monitor wait and does not stop it. A native monitor stops when the task is released. |
| `monitor-actions.test.ts` | The release of the owner waits for the action of the monitor. An action that starts after the owner changed writes nothing. |
| `monitor-pane-gone.test.ts` | A worker with a transcript and a gone pane leaves the active set on a tick. An unreadable pane list does not settle the worker. A finished worker is not read and not changed by the pane check. |
| `supervision.test.ts` | An active task that this process owns and no monitor watches shows `NOT SUPERVISED`. An active task that another session or process owns shows `read-only here` with the session and the process. A read-only row names the answer of the lease and the process id. A watched task, a finished worker and a missing ownership row show no line. The status tool prints the line. |
| `architecture.test.ts` | No source file exceeds 350 lines. The `lib/` folder never imports the entry or `worker-tools/`. Only `lib/process.ts` starts a child process. Only the entry creates the runtime. |
| `temp-root.test.ts` | A test that imports the temp root writes its temp files under the root. The root is gone when the process that made it exits. An open of a database inside the default state directory throws, names the file and fails the test process even when a catch block hides the error. An open in a temporary directory or a sibling folder with the same prefix works. The process sees the fixed fake Herdr environment and no `WEZTERM_PANE`, whether the caller sets other values or sets none. |
| `limits.test.ts` | One active worker blocks a launch at the default limit. A worker with an unconfirmed stop still counts. A launch that failed before its pane existed does not count. A worker session cannot launch a worker. A user prompt resets the request count. |
| `usage.test.ts` | A number comes only from a transcript. A model call without usage makes the count partial. A transcript without usage shows unknown. A resumed worker counts only what came after the resume. The request total adds the workers of the request. |
| `nested.integration.test.ts` | A real worker cannot launch a worker and opens no pane. A second spawn is refused while one worker is active. |
| `ste100-docs.test.ts` | The document check gives every document and the reporting contract to the checker of the skill. The check fails with the code 2 when the skill is not built. |
| `comms-check.test.ts` | A text that scores 80 or more passes. A low score warns in the warn mode and fails in the enforce mode. The checker runs with node on a file that holds the text. A missing skill gives the verdict skipped with a note. A Vietnamese text, a short text and the off mode never start the checker. |
| `task-shape.test.ts` | A heading of any level and any case names a section. A section inside a sentence does not count. The enforce mode refuses a task without Acceptance before a pane opens. The warn mode only warns. |
| `claude-argv.test.ts` | A new Claude Code worker and a resumed one both get the path of the contract file. The contract never goes into the argv as text. The argv holds no prompt. The task prompt names the task file and holds no line break. |
| `claude-contract-file.test.ts` | The contract file holds the reporting contract and the same bytes for every run. A spawn on Herdr gives the program the path of the contract file. A spawn on Herdr starts Claude bare, then sends the one-line task prompt through the agent prompt. A resume writes its own contract file. |
| `launch-delivery.test.ts` | The default bound waits 1000 ms and polls 30 times. A session file that the send created is the evidence. A transcript that grew past the size of the baseline is the evidence. A transcript of the size of the baseline is no evidence. The action waits before the bound and sends one Enter at the bound. The action fails after the Enter and the bound. The wait sends one Enter and returns when the worker took the task. The wait fails when the worker never took the task. The wait sends no Enter when the worker took the task at once. |
| `launch-delivery-proof.test.ts` | A task that arrives at once needs no Enter and keeps the pane. A task that arrives only after the Enter gets exactly one Enter. A task that never arrives fails the launch and closes the pane. A launch without a task sends no prompt and no Enter. |
| `launch-screen.test.ts` | A launch without the proof saves the last screen of the pane before it closes the pane. The error names the file and holds no screen text. A screen with the mark of a startup block makes no startup block. A failed read, an empty screen or a failed write keeps the original error. |
| `claude-launch-readiness.test.ts` | A Claude spawn waits for a session that shows its startup question. The task reaches the session, and the spawn sends the task once. |
| `agent-start.test.ts` | A busy pane is retried, and the program starts. A refusal of another kind is not retried. A busy pane that stays busy ends the start with the text of the first refusal. |
| `resume-proof.test.ts` | A bootstrap entry does not confirm the delivery of a resume message. A message that the transcript already held does not confirm the delivery. |
| `resume-delivery.test.ts` | A resume whose message stays in the composer fails after the bound. A resume whose message reaches the transcript succeeds. A resume sends one Enter after the bound and never sends the message twice. |
| `worker.integration.test.ts` | A real worker completes. The result is delivered. The pane closes. The registry survives a new process. A resumed worker answers the new message. |
| `worktree.integration.test.ts` | The worktree survives the worker. Cleanup keeps a worktree with changes. Cleanup with force removes it, and the branch survives. |
| `native-worktree.integration.test.ts` | A native worker gets its own worktree. A native worker finds its bridge through the handover file. |
| `mixed-backends.integration.test.ts` | An OMP worker and a Claude worker run at the same time in one session, each on its own backend. An OMP worker and an Antigravity worker run at the same time too. The cleanup refuses a result that nobody acknowledged, and the acknowledgement of one result does not settle the other. The cleanup keeps a worktree with changes, and a force removes it while the branch survives. The case of the Antigravity CLI skips when the program of the Antigravity CLI or Herdr is missing. |
| `mixed-backends-helpers.ts` | The helpers of the test that mixes the backends. The file builds the repository, reads the status of a worker and reads the changes of a checkout. |
| `result.integration.test.ts` | The result tool returns the answer of a finished worker. |
| `live-worker.integration.test.ts` | A running worker can be steered, peeked at and cancelled. A steering message reaches the worker. A cancel closes only the pane that the extension created. A worker past its deadline is stopped and its pane is confirmed closed. A session releases the worker that it started, and the worker keeps running. |
| `restart-adoption.integration.test.ts` | A new OMP process adopts the worker of a closed session. |
| `owner.test.ts` | A session that starts a worker owns it. A session without an identity acquires nothing. The same session acquires its task again after a restart only when the old process is gone. A second live process of the same session does not take the task. A reused process id does not count as the old owner. An unreadable process table refuses the acquisition. Another session never takes a task. A released task of another session waits for an explicit takeover. A session takes its task back when the lease of the session is free. A session keeps its task while a process holds the lease. A session keeps its task while the host cannot answer about the lease. Another session takes no task even when the lease is free. A stale owner of the same session cannot write after the second process took the task. A new process takes the task of a closed session while it holds the lease. |
| `session-lease.test.ts` | The probe reports that a process holds the lease. The probe reports that the lease is free. The probe awaits a promise of the host. The probe gives no answer when the host has no lease API. The probe gives no answer when the lease function is missing. The probe gives no answer when the call throws. The probe gives no answer when the call rejects. The probe gives no answer for a value that is not a boolean. |
| `session-release.test.ts` | A running job of this process is released. A queued job of this process is released. A row of an ended run stays as it is. A row of another session stays as it is. A row of another process stays as it is. A row of another incarnation of this process stays as it is. A row that is not active stays as it is. A job without an ownership row stays as it is. A session without an identity releases nothing. |
| `session-shutdown-release.test.ts` | A closing session releases the running worker and keeps the ended run. A closing session clears the monitors and closes the database. The shutdown of a subagent releases no task of the main session. A new process of the same session adopts the worker of a closed session. |
| `process-probe.test.ts` | The probe reads the start time of a live process. Two reads of one process give the same start time. The probe reports a gone process as gone. |
| `trial-report.test.ts` | The report names a failing check. A check detail stays on one line. The report holds no path of the machine. |
| `trial-paths.test.ts` | A path under the project becomes a relative path. A path outside it becomes a placeholder. The name of the user never appears. |
| `registration.test.ts` | The extension registers the tools that the agent needs. It registers the roster command. |
| `error-drain.test.ts` | The errors of a session reach the logger when the session shuts down. The extension registers no handler for `session_end`, because OMP emits no such event. |
| `backend.test.ts` | A run without a backend field is an OMP run. A run of the removed backend keeps its value. The removed backend is not a backend that a spawn may name. A report of an earlier cycle cannot finish newer work. |
| `agy-backend.test.ts` | A stored run of the backend agy loads and reads as agy. A run without a backend field still reads as OMP. The label of the backend agy names the Antigravity CLI. A spawn with the backend agy is refused when the binary of the program is missing. The config loader reads the key agyBin and keeps the default agy when the key is missing. |
| `agy-spawn.test.ts` | A spawn with the backend agy starts a worker on Herdr and on WezTerm. The thinking parameter maps to the flag --effort of the program. The model parameter maps to the flag --model of the program. A launch that fails closes the pane that it opened. |
| `agy-contract.test.ts` | The contract of an agy worker names the report tool and the lazy tools. The contract of the Claude Code backend and of the OMP backend keeps its bytes. A spawn of an agy worker writes the contract of the program. A resume of an agy worker writes the contract of the program again. The contract of an agy worker holds the snapshot of the facts. |
| `agy-session-files.test.ts` | The session of the worker holds the hooks and the MCP server. A spawn with the tools parameter is refused for the backend agy. A spawn with the advisor parameter is refused for the backend agy. A spawn with the model and the thinking parameter is refused for the backend agy. |
| `agy-ask.test.ts` | The settings with the ask rule hold the rule `ask` and keep the rule `allow`. The settings without the ask rule are the same JSON as before. A spawn with the parameter writes the rule. A spawn with the backend omp or claude is refused. A spawn with `askBeforeCommands` and `bypassPermissions` is refused. A preset with the parameter turns the rule on. A resume keeps the choice of its source run. |
| `agy-bypass.test.ts` | The argv of a session with the bypass holds the flag. The argv of a session without the bypass holds no flag. A spawn with the bypass and the backend omp is refused. A spawn with the bypass and the backend agy without isolation is refused. A spawn with the bypass and the backend agy starts in isolation with the flag. A preset with the bypass turns the bypass on. A call that turns the bypass off wins over the preset. A resume of a worker with the bypass passes the flag again. The monitor reads no pane of a worker with the bypass. |
| `agy-rules.test.ts` | The extension writes nothing under the home folder of Antigravity CLI. The backend agy has no refusal now that its launch exists. The effort of the program accepts only its five values. The argv of a session holds no prompt. |
| `agy-evidence.test.ts` | The payload of the PreToolUse hook names the call and its id. The payload of the PostToolUse hook names the same call. The hook of the start of the session holds the text of the task. The value allow of the PreToolUse hook leaves the prompt of the person. The rule of the permissions of the session lets the call of the report tool run. The rule of the permissions of the session removes the prompt of the report tool. |
| `agy-resume.test.ts` | A resume of an agy worker starts the program with the flag --conversation. A resumed run of the Antigravity CLI keeps the backend and the history of its source run. A resume that proves nothing fails. A resume that restores another conversation fails. A resume with a message proves its delivery with the text in lastUserInput. |
| `agy-resume-wezterm.test.ts` | A resume with a message on WezTerm passes the message in the argv. A resume with a message on WezTerm proves the delivery with the text in lastUserInput. A resume without a message on WezTerm refuses and names the reason. A resume with a message on Herdr sends the message into the pane. A hook of the source run proves nothing about the resume. |
| `agy-lifecycle.test.ts` | A stop of an agy worker kills only the pane of that worker. A worker of the Antigravity CLI that loses its pane delivers its result. A cleanup of an agy worker keeps the dirty work and the native history. A release of an agy worker keeps the worker running. A takeover of an agy worker gives the new owner a bridge again. |
| `agy-recovery.test.ts` | The job id of a worker of the Antigravity CLI comes from its session directory. A command line of the Antigravity CLI without a session directory names no worker. The process table finds the worker of the Antigravity CLI. A launch of the Antigravity CLI without a receipt never starts a second worker. |
| `agy-worker.test.ts` | A report of an agy worker lands in the report file of the run. A report of an older cycle never finishes newer work. A note of the main session reaches the worker one time. A cycle that ends without a report gets one reminder. A stop hook with fullyIdle false keeps the cycle open. A report that arrives while a call waits for the person does not finish the task. A steer of an agy worker takes effect and proves its delivery. |
| `agy-ledger.test.ts` | The payload of the PreToolUse hook opens a row of the ledger. The payload of the PostToolUse hook settles the row of the same call. A PostToolUse hook with the field error settles the row as failed. A call of the report tool opens no row. A Stop hook with the field fullyIdle settles the row of the background task. A Stop hook with the field fullyIdle false leaves a foreground call open. A row that the supervisor cannot link stays open. An open row blocks a completion report. |
| `agy-startup-usage.test.ts` | The error agent_not_ready of herdr agent start with a missing SessionStart raises the startup block. A later SessionStart hook resolves the startup block. Every usage field of an agy worker stays missing. The status tool shows the word unknown for every missing usage field. The delivery shows the word unknown for every missing usage field. The result of a worker of the Antigravity CLI reaches the owner. The last hook observation is the sign of activity of an agy worker. |
| `agy-rate-limit.test.ts` | The hook writes `stopError` and `closedAt` in one write and omits `stopError` when empty. A quota error with `RESOURCE_EXHAUSTED` parses `Resets in` relative to `closedAt` and raises one `rate_limited` event with no reminder and no `missing_report`. Another error keeps the reminder, a bound report wins, and a new cycle resolves the event from the database after a restart. |
| `agy-permission.test.ts` | The text of a box gives the command of the box. A box that holds a command that the pane cut at the column gives the whole command. A box that holds a command with a space inside it keeps that space. A pane without the box gives no command. A pane with the line of the box and no question gives no command. A pane with the question and no line of the box gives no command. The same box sends no second notice and a new command sends a new notice. The monitor finds the box of a worker and tells the owner once. The monitor names the whole command of a box that the pane cut. A new command in the pane sends a new notice. The status of a worker that waits for a permission names the state and the command. The task file of an agy worker names the worktree. The extension sends no key into the pane of a box. A worker of this backend on WezTerm reads no pane and raises no notice. |
| `agy-ledger-resume.test.ts` | A resumed run writes the rows of the ledger of its observations. A restored run writes the rows of the ledger of its observations. A restored run replays the saved observations into the ledger. |
| `legacy-codex-run.test.ts` | A run with the backend codex still loads from the database. A run of the removed backend that was active loads as an ended run. The status tool lists it as an ended run. A resume, a steer and a cancel refuse it. The run never looks like a run of OMP. |
| `codex-config.test.ts` | A config file with codexBin gives guidance that names the key. A config file with a codex section gives guidance that names the key. A config file with both gives one guidance line. A config file without them gives no guidance. |
| `claude-run-state.test.ts` | A native turn starts the cycle. A call settles only when the same call settles. A failed call leaves the open calls and the completion blocker. A failed call closes its permission request. A permission request holds the completion. An accepted instruction blocks the completion until its cycle carries it. |
| `spawn-backend.test.ts` | A spawn with an unknown backend is refused. A spawn with the backend codex is refused and the reply lists the known backends. A spawn with a tool list and a native backend is refused before the launch. |
| `thinking-argv.test.ts` | A job with a thinking level asks OMP for that level. A job without a level asks for none. A resumed job keeps the level of the source run. |
| `thinking-spawn.test.ts` | A spawn with an unknown thinking level is refused before the launch. The Claude backend refuses every level. A spawn asks OMP for the level. The reply names the requested level. A spawn parameter wins over the config file. A spawn without a parameter takes the level of the config file. A resume keeps the level of the source run. |
| `advisor-argv.test.ts` | A job with the advisor asks OMP for the advisor. A job without the advisor asks for nothing. A job from before the advisor field asks for nothing. A resumed job keeps the advisor of the source run. |
| `advisor-spawn.test.ts` | A spawn with the advisor asks OMP for the advisor. A spawn without the advisor asks for nothing. The Claude backend refuses the parameter before the launch. The reply names the advisor only when it is on. A preset with the advisor turns the advisor on. A call that turns the advisor off wins over the preset. A resume keeps the advisor of the source run. |
| `ledger-sync.test.ts` | A call without a result leaves one outstanding row, and the result settles it. A call at or before the baseline turn opens no row. A call to the report tool opens no row. A background call stays outstanding until the async result names its job. A second sync of the same transcript writes nothing. The close of a run turns an open row into unknown and creates one execution loss event. A sync never reopens a row that is unknown. |
| `native-ledger.test.ts` | An opened native call opens one row. A settled native call settles its row. A failed native call settles its row. A native call without a call id opens no row. A native call to the report tool opens no row. A native settlement without a row creates no row. Another native observation changes no row. Observing a native call updates the state and writes the row. A database error of a native observation does not reach the bridge. |
| `monitor-native.test.ts` | The native monitor keeps a worker that has an open execution row. The native monitor ends a worker when its execution row settles. |
| `native-permission-event.test.ts` | The event of a permission request leaves the pending events when the call settles. The event of a permission request stays when another call settles. |
| `startup-block.test.ts` | The three facts of the startup block give the reason of the trust dialog (including Claude 2.1 and agy wording) or add-directory dialog. A session that started gives no reason. A launch of 59 seconds gives no reason and a launch of 61 seconds gives the reason. A pane without the words of the dialog gives no reason. |
| `startup-trust.test.ts` | The folder rule allows normal repositories and worktrees and refuses the home folder, parents of home, drive roots, junctions, `..` paths to home, and fs errors. The row choice answers allowed trust and add-directory dialogs, never selects a home-folder row, and gives nothing for MCP prompts, permission boxes or unknown dialogs. |
| `startup-auto-answer.test.ts` | Launch and resume answer allowed startup dialogs, wait for readiness, send the task, bound key attempts, refuse unsafe folders and home rows, deliver pending agy tasks after manual unblock, and name `Antigravity CLI` on agy `startup_blocked` events. |
| `startup-block-monitor.test.ts` | The native monitor raises one event for a worker that waits at the trust dialog or at the add-directory dialog, and a second poll raises no second event. A pane without the dialog raises no event. A session that starts later resolves the event. The status names the dialog and tells the person to answer it in the pane. |
| `claude-api-error.test.ts` | The last error row of the tail gives the error and its status. The reset time of the row is in milliseconds. A row without quota limits gives no reset time. A cut first line does not hide the last error row. An empty file gives no error row. A file without an error row gives no error row. The reader finds the error row at the end of a large file. The reader refuses a path outside the projects of Claude Code. |
| `claude-rate-limit.test.ts` | A failed turn with a rate limit raises one event. A failed turn without quota limits raises the event without a reset time. A failed turn with another error raises no rate limit event. A rate limit at the end of a large transcript raises the event. A path outside the projects of Claude Code raises no event. A replayed failed turn raises no second event. A later turn resolves the event and the history stays. |
| `claude-rate-limit-text.test.ts` | The text of a rate limit names the reset time and the owner decides. The text of a rate limit without a reset time says that the time is unknown. The status shows the text of the rate limit. |
| `claude-mod-rate-limit.test.ts` | A failed turn sends the path of the transcript. A turn without an error sends no path. A failed host call sends a null path. |
| `unresolved-launch.test.ts` | An unresolved launch raises one actionable event, and the payload names the attempt and the job. A second recovery raises no second event. The takeover path raises the event for a task that it took. The status lists the event. The resolution `abandoned` and the resolution `incomplete` free the attempt. The resolution `recorded_result` is refused, and the attempt stays unresolved. A session that does not own the task cannot resolve the event. |
| `native-snapshot.test.ts` | A report of the cycle of the snapshot binds after the snapshot. A second snapshot holds the newer state. A snapshot of a closed turn lets the run finish. A snapshot of an open turn blocks the run until the turn ends. A pending instruction of the snapshot blocks the run until it is delivered. The calls and the permission requests of the snapshot become the open ones. An open tool row that the snapshot does not hold becomes settled. A tool row that the snapshot holds stays open. A tool row that the worker created after the snapshot stays open. A background row stays open. A new owner binds the report of a snapshot run and settles the old row. |
| `native-background.test.ts` | A background call opens a row of kind background, and a foreground call opens a row of kind tool. The return of a background call leaves its row open, and the return of a foreground call settles its row. A failed background call settles its row. A started task stores its task id. A notification settles the row of its call for the statuses `completed` and `failed`, and a notification without a call id or without a status leaves the row open. A second notification changes nothing. Two background tasks settle their own rows. A stop settles the row of its task id, and a stop of an unknown task changes nothing. A settled or a stopped task leaves the open calls. A completion report waits for the row of a background task. |
| `claude-mod-background.test.ts` | A background call posts the background flag, and a foreground call posts none. The result of a background call posts the started observation with the call id and the task id. The result of a stop posts the stopped observation with the task id, and it names the call that started the task. A stop of an unknown task posts no call id. A notification posts the settled observation with its ids and its status. A notification without the tags posts null fields. A row of another kind posts none of the background observations. Every handler returns the result of `next` unchanged. |
| `claude-mod-snapshot.test.ts` | The first poll with the launch address sends no snapshot. A change of the token of the owner sends one snapshot. A change of the address of the owner sends one snapshot with the state of the run. A failed snapshot is sent again, and an accepted snapshot is not sent again. The snapshot holds the turn of the run. |
| `wait-result.test.ts` | A wait result with a completed job settles the row of that job, and the completion blocker is null. A wait result with a failed job settles the row. A wait result with a cancelled job settles the row. A wait result with a running job keeps the row open. A wait result and an async result for the same job settle the row once, and the second signal does not overwrite the settlement evidence. A wait result without jobs changes nothing. An interrupted wait result changes nothing. An async result with a running job keeps the row open. A wait result for a job without a row creates no row. |
| `report-poll.test.ts` | The report poll keeps a worker that has an open call. The report poll ends a worker when the result of its call arrives. |
| `background-job-settlement.test.ts` | The result of a read of a background job settles the row of that job. The result of a kill of that job settles the row. The tool result of a background call names its job and its command. A terminal status in that result settles the row. The entries of the measured run settle the row. A background job without a terminal status keeps its row open. The blocker names the job id and the command. |
| `report-reminder.test.ts` | A terminal cycle without a report gives one reminder after the settle time, and none before it. Many ticks give exactly one reminder for the cycle. A report before the end of the grace gives no wake. A report after the wake resolves the event. A thinking cycle and a cycle with an open call give no reminder. The reminder text names `wezterm_worker_report`. A worker with an unknown runtime gets no reminder. A restart sends no second reminder. |
| `reminder-cycle.test.ts` | A reminder opens a new cycle in the transcript or cycle file. One instruction of the owner gets one reminder, and the owner wakes once after 120 seconds for both OMP and the Antigravity CLI. A new instruction of the owner gets its own reminder. A report in the reminder cycle gives no wake. A restart sends no second reminder. A reminder for another worker id is not the reminder of this run. |
| `status-blocker.test.ts` | The status prints the completion blocker of a worker that cannot end. The status hides the old workers and names the count. The status shows one old worker when the call names it. |
| `status-list.test.ts` | 12 finished workers show 10 and hide 2. An active worker always shows. A finished worker with a pending event always shows. No hidden worker gives hidden 0. The order is newest first inside each group. No worker appears twice. |
| `resume-comms.test.ts` | A resume refuses a message that scores below the minimum. A resume with a clean message goes on. A resume without a message runs no checker command. |
| `takeover.test.ts` | A released task of another session is taken over. A dead owner process gives the task. A live owner process keeps the task. An unreadable process table refuses the takeover. A session that owns an active task refuses the takeover. A session that owns a releasing task refuses the takeover. A session takes back a task that it released. A native worker is taken over and gets a bridge. An ownership that changes during the check refuses the takeover. A takeover of a live worker starts the monitor. A takeover of a worker whose pane is gone ends the worker. A session that takes back a released task of a worker whose pane is gone ends the worker. A takeover of a finished worker keeps its status and starts no monitor. A takeover of a task with an open attempt settles the attempt. |
| `takeover-process.test.ts` | A takeover of a session without a start time stores the start time of its process. A takeover refuses when the session cannot read the start time of its process. A task taken over with a start time is not a lock. |
| `reattach-native.test.ts` | A native worker gets a new bridge and a new handover. The worker follows the new bridge and the old token is refused. The run state keeps the native session id of the worker. Only the open rows of the run become the open calls of the state. The new owner receives the report of the worker and ends the run. An open row blocks the completion until a settlement arrives. attachWorker gives a native worker a bridge and a monitor. attachWorker ends a native worker whose pane is gone. attachWorker keeps the old behaviour for an OMP worker. A handover that cannot be written leaves no bridge and no state. attachWorker fails the worker when the re-attachment fails. |
| `agy-smoke-rules.test.ts` | The smoke closes only the panes that a tool of the smoke returned. The difference of two pane lists never names a pane to close. The cleanup removes the fixture only when its name matches. A change of the home folder of the Antigravity CLI is a failure. The hash of a folder names a change of a file of that folder. The smoke detects the trust dialog of the program and never sends a key into that pane. The trusted workspaces of the user are read from the settings file. The WezTerm steps run only when the program of WezTerm exists. The report of a run is read from the lines of its report file. The observations name the tools that the client of the program called. The channel tools appear in the calls of the client. The id of the conversation comes from the hook of the start of the session. The verdict of the run fails when a step failed, when a step could not run and when a step stopped. |
| `agy-trust.test.ts` | An isolated or non-isolated worker of the Antigravity CLI trusts an allowed folder in `trustedWorkspaces`, refuses the home folder, keeps the user trust store unchanged, leaves no trusted folder on a failed worktree, answers an allowed blocked trust dialog, and keeps trust on resume. |
| `claude-smoke-decisions.test.ts` | The report of a run is read from the lines of its report file. A report binds to the cycle only when the names are equal. A report with no cycle binds to no cycle. The last turn of a bridge log is the cycle that the run delivered last. A command line that names no model passes the check of the default model. The difference of the home folder names a change of the settings. The difference of the home folder names a missing entry. The verdict of the run fails when a step failed. The verdict of the run fails when a step could not run. The verdict of the run gives zero when every step passed. The descendants of a process include every depth below it. The descendants of a process leave the process itself out. |
| `reattach-native-stop.test.ts` | A failed re-attachment closes the pane of the native worker, and the open rows of the run become unknown. A failed re-attachment frees the execution of the group. A stop that the pane list does not confirm leaves the worker running with a pending stop and a monitor, and the next poll ends the worker as failed. |
| `restored-run.test.ts` | The re-attachment marks the usage of the run with the time of the restart. A restored run with a measured turn has a partial usage, and the note says that the counts start at the restart of OMP. A run that never restarted keeps a measured usage. A restored run without a measured turn stays unknown. A restored run with a turn without usage keeps both reasons. |
| `restored-run-text.test.ts` | The turn label says that a restart cut the count. The snapshot notice shows only for a restored run without a snapshot. The delivery of a restored native run says since the restart. The status of a live restored run names the missing snapshot. The status of a run that never restarted shows no restart text. The status of a finished restored run still says since the restart. |
| `recover-task.test.ts` | A finished run without a sent delivery is selected. A cancelled run stays out. A run without a mark is selected. The replay sends only the result that this session owns and never delivered. A delivery that throws does not stop the replay of the next run. The first recovery marks the time and replays no run that ended before it. |
| `restart-delivery.test.ts` | A new main session delivers the result of a worker that lost its pane. A worker that finished before the first recovery is not delivered again. |
| `uncertain-delivery.test.ts` | The restart sends the result of an uncertain delivery again, once. The restart wakes the session for an uncertain event once. |
| `group-release.test.ts` | A run that ends with its pane closed frees its group, and a new resume takes it. A run that ends with its pane alive keeps its group. A failed launch of a resume frees the group. The recovery frees a group whose holder ended, and it keeps a group whose holder is active, has no job, or still has a live pane. |
| `group-holder.test.ts` | The holder of an ended run frees its group when its pane is gone. The holder of an ended run keeps its group while its pane is open, and the refusal names the pane. The holder of an ended run keeps its group when the pane list cannot be read. An active holder and a holder that this process does not know keep their group. A resume takes the group of a source run whose pane was closed by hand. A resume refuses while the pane of the holder is open. The cleanup of a task whose holder ended with its pane gone goes on. The cleanup refuses and names the pane while the pane of the holder is open. |
| `group-recovery-panes.test.ts` | The startup recovery frees the group of a holder whose pane is gone, and it marks the pane of the run as closed. The recovery keeps the group of a holder whose pane is open, and it keeps the group when the pane list cannot be read. The recovery frees the group of a holder whose pane is closed without a pane list. The recovery reads the pane list one time for two groups. The recovery reads no pane list when no ended holder has an open pane. The recovery keeps the group of an active holder and of a holder that this process does not know. The decision names one result for every state of the pane. |
| `resume-pane.test.ts` | A resume refuses a source run whose pane is still open. A resume refuses a source run when the pane list cannot be read. A resume goes on when the pane of the source run is gone. A resume of a source run without a pane reads no pane list. A resume refuses a completed source run whose pane is still open. A native resume refuses a source run whose pane is still open, and it starts no bridge. |
| `group-lookup.test.ts` | A run finds its group through its session directory. A run without a group has no group. |
| `resume-group.test.ts` | A resume of a resumed run takes the group of the first run. A native resume of a resumed run takes the group of the first run. A resume of a source run without a group refuses, and it changes no group. |
| `cleanup-group.test.ts` | The cleanup of a resumed run refuses while another run holds the group, and the transcript stays. The cleanup of a run without a group deletes the transcript. |
| `cleanup-native.test.ts` | The cleanup of a native run refuses while an event waits for the owner, and the transcript stays. The cleanup deletes the transcript after the owner handled the event. The cleanup of a running native run refuses. The cleanup keeps the worktree while the pane of the native run is open. |
| `prune.test.ts` | A dry run changes nothing and lists the worker that a real run removes. A worker whose commits were rebased into the target loses its worktree and its branch. A worker with a commit that the target does not hold keeps its worktree and its branch. A worker with an uncommitted file keeps its worktree and its branch. A worker whose worktree is gone from the disk is kept, and the reason names the worktree. A worker with a stash keeps its worktree and its branch. A worker that is younger than `olderThanDays` is kept. A worker that holds a pending event is kept, and the other workers go. A worker without a default branch and without `into` is kept, and the message names `into`. A worker goes when the branch that `into` names holds its work. A subagent cannot prune. |
| `prune-report.test.ts` | The report names the workers that need a decision and counts the workers that it skips. The report names a worker with uncommitted changes and the count of the changes. The report has no line that counts the skipped workers when no worker is skipped. A dry run and a real run name the same workers, and a real run removes the worktree. |
| `authority.test.ts` | A task without an ownership row and a session without an identity pass both rules. The owner of an active task passes both rules. The owner of a releasing task and the owner of a released task fail the control rule. Another session fails both rules while the task is active or releasing. Another session passes the cleanup rule while the task is released. The control rule of a released task names the takeover tool. The details of a refusal name the worker, the owner and the phase. |
| `authority-tools.test.ts` | The cancel of a worker of another session is refused, and the pane stays. The steer of a worker of another session is refused, and the pane receives nothing. The cleanup of a worker of another session is refused, and the transcript stays. The resume of a worker of another session is refused, and the request counts no launch. A session without an identity cancels a worker. A worker without an ownership row is cancelled. A release that starts during a cancel waits for the cancel. The cancel of a task that this session is releasing or released is refused. |
| `authority-record.test.ts` | The ack of a session that does not own the task is refused, and the table of the handling holds no row. The resolve of a session that does not own the task is refused, and the table of the resolutions holds no row. The ack checks the worker of the event, not the worker of the parameter. The owner of a task records an ack and a resolve with the generation. An event without a worker is acknowledged. A session without an identity acknowledges an event. A task without an ownership row acknowledges an event. The delivery of a session that does not own the task sends no message, writes no attempt, and warns once. The delivery of the owner sends the message and writes one sent attempt. |
| `ack-native.test.ts` | The owner acknowledges the event of a native run, and the event leaves the pending events. A second acknowledgement of the same event has no second effect. A different disposition of a handled event is refused. A session that does not own the native task cannot acknowledge its event. An unknown event id is refused. The status tool stops listing the event after the acknowledgement. |
| `install-skills.test.ts` | A first install writes each skill file and its checksum. An install over an unchanged file updates it. An install over a changed file keeps it, writes `.new` and prints both names. An install without a checksum file keeps a different file. Line ending differences do not mark a file as changed. An uninstall removes a junction without deleting target files. An uninstall of a real folder removes unchanged files and keeps changed or extra files. |

The integration tests run a real `omp` worker in a real Herdr pane. They
take about a minute each.

## The Windows trial

`npm run trial` runs four real tasks with real workers: a survey, a fix that a
test proves, a timeout and a cancel. It writes the report to
`docs/trials/windows-trial.md` and exits with 1 when a check fails.

The trial keeps its state, its fixture and its worktrees under `.trial/` in
the project. The directory is in `.gitignore`, and the trial never deletes it.
The transcripts are the evidence of the run.

The report is a public document, so it holds no path of the machine that ran
the trial. A path under the project becomes a relative path, and every other
path becomes a placeholder such as `<trial state>`. The name of the user
account never appears in the report.

## The writing standard

Every document that an agent reads uses Simplified Technical English.
The `npm run ste100` command scores each one and fails below 80. The command
starts the checker of the ste100 skill, so the standard is a measured result
and not a claim. The skill is the only checker of this repository. See
`docs/adr/0011-the-ste100-skill-is-the-only-checker.md`. The glossary in
`GLOSSARY.md` and the decisions in `docs/adr/` carry the same standard. The
orchestrator and the workers read them both.

## The directories that OMP scans

OMP loads every module of `tools/`, `commands/`, `rules/`, `prompts/`,
`agents/` and `hooks/` inside a plugin package as a custom tool. It imports
the module and runs it when the plugin loads.

The scripts of this repository live in `tooling/` and `scripts/`. The test
`no script sits in a directory that OMP scans as a tool` holds that rule. See
`docs/adr/0008-scripts-live-outside-the-omp-tool-directories.md`.

## The worker eval

`tooling/eval/` measures how well a model solves a task at a given thinking level. It runs real workers through the extension and checks the result with a test, not with the report of the worker.

```text
node tooling/eval/cli.ts plan --dataset tooling/eval/datasets \
  --models "omniroute/minimax/MiniMax-M3.1-Flash,omniroute/ds/deepseek-v4-flash" \
  --efforts "low,medium,high" --out .eval/eval-1
node tooling/eval/cli.ts run --run .eval/eval-1
node tooling/eval/cli.ts report --run .eval/eval-1
node tooling/eval/cli.ts recommend --run .eval/eval-1 --task-type bugfix
```

The dataset holds 30 tasks across `bugfix`, `implementation`, `refactoring` and `testing`. Each task has a fixture, a verifier and a `solution/` tree. The verifier restores the protected test paths first, so a worker cannot delete a test and pass.

An experiment records three independent axes: the execution outcome, the acceptance verdict and the usage state. A `completed` worker can still give `FAIL`. A blocked run is not a failure.

The full matrix ran once: 360 runs, 4 models, 3 efforts, 30 tasks. 358 runs passed. The dataset is too easy to separate the models, so the ranking follows the median time. Do not run the matrix again on this dataset to choose a model. A harder dataset comes first. The summary is `docs/trials/worker-eval-eval-full-2.md`.

`.eval/` holds the plan, the manifest, the records and the report. `report` writes a summary to `docs/trials/`. Commit the summary, not the JSON.

The companion skill `skills/worker-eval/SKILL.md` carries the operating rules: one experiment at a time, a throwaway Herdr session, pinned model ids, and the three-valid-run limit of `recommend`. The design is `docs/plans/worker-eval-v0.1.md`.
# Repository layout

This file holds the layout of the repository.

```text
omp-wezterm-worker/
├── .github/
│   └── workflows/
│       └── check.yml            the CI workflow for lint, typecheck and unit tests
├── extensions/
│   ├── wezterm-worker.ts        the entry: wires the runtime, the events and the tools
│   ├── lib/                     the worker lifecycle, with no tool schema
│   │   ├── config.ts            the config file and the defaults
│   │   ├── backend.ts           the CLI that runs a worker
│   │   ├── agy-session.ts       the session of an Antigravity CLI worker
│   │   ├── agy-mod.ts           the files of the session of an Antigravity CLI worker
│   │   ├── agy-cycle.ts         the instruction cycle of an Antigravity CLI worker
│   │   ├── agy-report.ts        the report of an Antigravity CLI worker and its cycle
│   │   ├── agy-run-state.ts     the state of an Antigravity CLI run
│   │   ├── agy-ledger.ts        the execution ledger of an Antigravity CLI run
│   │   ├── agy-startup.ts       the startup block of an Antigravity CLI worker
│   │   ├── agy-permission.ts    the permission box of an Antigravity CLI worker
│   │   ├── agy-permission-event.ts the notice of the permission box of an Antigravity CLI worker
│   │   ├── agy-permission-watch.ts the watch of the permission box of an Antigravity CLI worker
│   │   ├── permission-answer.ts pure decisions for answering a permission box
│   │   ├── agy-usage.ts         the usage of an Antigravity CLI worker
│   │   ├── agy-rate-limit.ts    the rate limit decision and resolution of an Antigravity CLI worker
│   │   ├── agy-monitor.ts       watching an Antigravity CLI worker
│   │   ├── agy-conversation.ts  the conversation id of an Antigravity CLI run
│   │   ├── agy-delivery.ts      the delivery proof of an Antigravity CLI worker
│   │   ├── agy-lifecycle.ts     the end of an Antigravity CLI run
│   │   ├── steer-agy.ts         steering an Antigravity CLI worker
│   │   ├── reattach-agy.ts      the re-attachment of an Antigravity CLI worker
│   │   ├── resume-agy.ts        resuming an Antigravity CLI worker
│   │   ├── native-run.ts        the state of a run that talks to a native backend
│   │   ├── tool-definition.ts   the tools that the runtime registers
│   │   ├── spawn-agy.ts         starting an Antigravity CLI worker
│   │   ├── spawn-parameters.ts  the parameters that a backend refuses
│   │   ├── thinking.ts          the thinking level that OMP runs a worker at
│   │   ├── job.ts               the worker record and its run state
│   │   ├── runs.ts              the worker runs in the database
│   │   ├── transcript.ts        reading a worker's transcript
│   │   ├── transcript-cache.ts  single-pass transcript parser and stat-keyed cache
│   │   ├── calls.ts             the tool calls of a transcript, paired by id
│   │   ├── background-jobs.ts   the background jobs that a transcript names
│   │   ├── start-evidence.ts    the turn and the command that opened a row
│   │   ├── cycle.ts             the instruction cycle of a worker
│   │   ├── report-model.ts      the report that a worker sends
│   │   ├── report-store.ts      the reports of a session directory
│   │   ├── channel-model.ts     the note that travels over the worker channel
│   │   ├── channel-store.ts     the channel files of a session directory
│   │   ├── channel-select.ts    the selection of the notes of a channel
│   │   ├── channel-delivery.ts  the worker notes of a delivery
│   │   ├── channel-bridge.ts    the channel that the bridge serves to a worker
│   │   ├── facts-model.ts       the fact that the main session stores
│   │   ├── facts-store.ts       the file of the promoted facts
│   │   ├── handoff-note.ts      the pure renderer of a handoff note
│   │   ├── handoff-source.ts    the read-only data reader for a handoff note
│   │   ├── report-binding.ts    the binding of a report to its instruction cycle
│   │   ├── report-decision.ts   the decision that the reports produce
│   │   ├── blocked-completion.ts waking the owner on a blocked completion and reading deadline results
│   │   ├── report-reminder.ts   the reminder for a cycle without a report
│   │   ├── usage.ts             the measured token usage of a worker
│   │   ├── usage-report.ts      the usage report of a worker and the missing fields
│   │   ├── usage-restore.ts     the totals of a persisted job, checked field by field
│   │   ├── runtime.ts           the shared state and the services (the test seam)
│   │   ├── process.ts           running a child process
│   │   ├── host.ts              the shape of the OMP extension API
│   │   ├── pane.ts              the panes of a worker: state, read, steer and close
│   │   ├── pane-herdr.ts        the Herdr panes
│   │   ├── pane-wezterm.ts      the WezTerm panes
│   │   ├── wezterm-instance.ts  WezTerm GUI instance scoping and pure process decisions
│   │   ├── pane-runtime.ts      the selection of the pane runtime
│   │   ├── pane-session.ts      the guard of a pane session
│   │   ├── pane-id.ts           the pane id at the boundary of the CLI
│   │   ├── pane-launch.ts       opening a pane and starting a worker in it
│   │   ├── agent-start.ts       the start of a worker program and its retry
│   │   ├── pane-launch-wezterm.ts opening a WezTerm pane for a worker
│   │   ├── launch-delivery.ts   the proof that a worker took its task
│   │   ├── omp-delivery-hook.ts self-contained OMP delivery hook and marker check
│   │   ├── launch-screen.ts     the last screen of a launch that found no proof
│   │   ├── transcript-messages.ts the user messages that a transcript records
│   │   ├── worktree.ts          the isolated git worktree
│   │   ├── cleanup-action.ts    the cleanup of one worker, with every gate
│   │   ├── prune.ts             the decision of the prune
│   │   ├── prune-report.ts      the report of the prune
│   │   ├── retention.ts         the retention decision and database reads for old session directories
│   │   ├── spawn.ts             starting and resuming a worker
│   │   ├── spawn-backend.ts     routing a validated spawn to the chosen backend
│   │   ├── spawn-claude.ts      starting a Claude Code worker
│   │   ├── resume-claude.ts     resuming a Claude Code worker
│   │   ├── resume-guard.ts      the pane check of the source run of a resume
│   │   ├── claude-session.ts    the Claude Code session of a worker
│   │   ├── claude-bridge.ts     the loopback bridge of a native worker
│   │   ├── claude-run-state.ts  the native state of a Claude Code run
│   │   ├── claude-call-settlement.ts turn-boundary settlement for declined Claude Code calls
│   │   ├── claude-permission.ts pure parser and key mapping for a Claude Code Bash permission box
│   │   ├── claude-api-error.ts the API error in the transcript of a Claude session
│   │   ├── claude-rate-limit.ts the rate limit event of a Claude Code run
│   │   ├── native-ledger.ts     the execution ledger of a native run
│   │   ├── native-events.ts     the events of a native run
│   │   ├── native-report.ts     the report of a native run
│   │   ├── native-usage.ts      the measured usage of a native run
│   │   ├── native-usage-report.ts the usage report of a native run
│   │   ├── restored-run.ts      the words of a restored native run
│   │   ├── bridge-handover.ts   the handover of a bridge to a new owner
│   │   ├── reattach-native.ts   the re-attachment of a native worker after a restart
│   │   ├── release-state.ts     the state of a run that a release gives away
│   │   ├── steer-native.ts      steering a worker that runs a native backend
│   │   ├── limits.ts            the launch limits and the nested-worker rule
│   │   ├── launch-reservations.ts slot reservations in the database during a launch
│   │   ├── monitor.ts           watching a worker and the deadline rules
│   │   ├── monitor-authority.ts the authority of a monitor to end a worker
│   │   ├── monitor-actions.ts   the counted actions of a monitor
│   │   ├── monitor-pane.ts      the pane check of a monitor
│   │   ├── supervision.ts       the supervision line of the status tool
│   │   ├── startup-block.ts     the startup block of a native run
│   │   ├── startup-trust.ts     folder trust rules and startup dialog answering for native runs
│   │   ├── dialog-stall.ts      dialog stall detection on Herdr for OMP and Claude Code
│   │   ├── lifecycle.ts         finishing and cancelling a worker
│   │   ├── reported-failure.ts  settling the result event of a failed launch
│   │   ├── run-end.ts           the transactional end of a run with rollback on lock
│   │   ├── write-retry.ts       retrying named database writes after a lock error
│   │   ├── steer.ts             steering a running worker
│   │   ├── deliver.ts           delivering a result to the main session
│   │   ├── db.ts                the lifecycle database
│   │   ├── migrate.ts           the one-time migration of the old registry
│   │   ├── ownership.ts         the ownership of a task, its release and its takeover
│   │   ├── owner.ts             the acquisition of a task by this session
│   │   ├── subagent.ts          the agent of a session, main or sub
│   │   ├── session-lease.ts     the probe of the lease of a session
│   │   ├── session-release.ts   the release of the tasks of a closing session
│   │   ├── session-recovery.ts  resilient session recovery and retry on database lock
│   │   ├── session-end.ts       bounded shutdown persistence, release and cleanup
│   │   ├── authority.ts         the authority rules of the control and cleanup tools
│   │   ├── write-authority.ts   the authority check of a write for a task
│   │   ├── vacant-task.ts       the claim of a task whose run ended
│   │   ├── attach.ts            the supervision of a worker that this session owns
│   │   ├── attempts.ts          the launch attempts and the capacity
│   │   ├── groups.ts            the resources that two runs share
│   │   ├── group-recovery.ts    the recovery of the resource groups
│   │   ├── group-holder.ts      the holder of a resource group that ended
│   │   ├── executions.ts        the execution ledger of a run
│   │   ├── ledger-sync.ts       the sync between the transcript and the ledger
│   │   ├── events.ts            the worker events and their handling
│   │   ├── event-wake.ts        the wake of the main session for an actionable event
│   │   ├── wake-text.ts         condition-specific wake text for actionable events
│   │   ├── approval-wake.ts     delay and metadata rules for Claude permission requests
│   │   ├── status-list.ts       the list of workers that the status tool shows
│   │   ├── status-edits.ts      the line of the status tool that counts the file changes
│   │   ├── resolution.ts        the owner resolution of an unknown outcome
│   │   ├── delivery.ts          the delivery attempts of a pending event
│   │   ├── stop-intent.ts       the stop intents of a run
│   │   ├── stop-reconcile.ts    the reconciliation of the pending stop intents
│   │   ├── recovery.ts          the recovery of the stored records
│   │   ├── recover-task.ts      the replay of a result that a restart lost
│   │   ├── correlation.ts       finding a live worker by its command line
│   │   ├── process-table.ts     reading the process table and the start time of a process
│   │   ├── role.ts              the role of a process, main or worker
│   │   ├── bootstrap-prompt.ts  the reporting contract of a worker
│   │   ├── comms-check.ts       the communication check of the exchanged text
│   │   ├── task-shape.ts        the sections that a task text needs
│   │   ├── worker-context.ts    the run context of a worker
│   │   ├── worker-policy.ts     the shared shell policy rules and matcher
│   │   ├── policy-omp.ts        the self-contained OMP policy hook adapter
│   │   └── worker-bootstrap.ts  the tools of a worker process
│   ├── agy-mod/                 the session scope of an Antigravity CLI worker
│   │   ├── hooks/
│   │   │   └── hook.cjs         the hook of a session of the Antigravity CLI
│   │   └── mcp/
│   │       ├── server.cjs       the MCP server of a session of the Antigravity CLI
│   │       └── tools.cjs        the tools of the MCP server of a session
│   ├── claude-mod/              the session-scoped mod of a Claude Code worker
│   │   ├── .claude-plugin/
│   │   │   └── plugin.json      the manifest of the mod
│   │   └── hooks/
│   │       ├── register.js      the wiring of the hooks of the worker
│   │       ├── owner.js         the owner of the run and its bridge
│   │       ├── commands.js      the poll of the steering instructions
│   │       ├── events.js        the handlers of the events of a session
│   │       ├── channel.js       the note channel of the worker
│   │       ├── report.js        the report tool of the worker
│   │       └── background.js    the background tasks of the worker
│   └── worker-tools/            one module for each tool
│       ├── kit.ts               the shared reply and the worker lookup
│       ├── spawn.ts, status.ts, steer.ts, peek.ts
│       ├── result.ts, resume.ts, cancel.ts, cleanup.ts
│       ├── prune.ts             the prune of the old workers
│       ├── report.ts, ack.ts, release.ts, resolve.ts
│       ├── answer-permission.ts answering an open shell-command permission box of an agy or claude worker on Herdr
│       ├── takeover.ts          the takeover of a task of another session
│       ├── note-to-main.ts      the note of a worker for the main session
│       ├── notes-from-main.ts   the notes of the main session for a worker
│       ├── note-to-worker.ts    the note of the main session for a worker
│       ├── notes-from-worker.ts the notes of a worker for the main session
│       ├── facts.ts             the facts of the main session
│       └── roster.ts            the /wezterm-workers command
├── scripts/
│   ├── _paths.sh                shared Windows-path helpers
│   ├── _skills.sh               shared skill install and uninstall helpers
│   ├── install.sh               link the plugin + write the config + install the skill
│   ├── uninstall.sh             unlink + remove the config, state and skill
│   ├── move-session.sh          relocate an OMP session into a project
│   ├── move-session.ts          the move helper extension it loads
│   ├── handoff.ts               the CLI script that writes a handoff note
│   ├── retention.ts             the CLI script that lists or removes old session directories
│   └── mixed-mutation.ts         the mutation check of the tests of the mixed backends
├── skills/
│   └── wezterm-omp-pane-ops/
│       ├── SKILL.md             operating knowledge for the model
│       └── task-template.md     the template of a task text
├── tooling/
│   ├── ste100-docs.ts           the document check of the skill
│   ├── trial.ts                 the Windows trial runner
│   ├── trial-report.ts          the text of the trial report
│   ├── trial-paths.ts           the paths that the report hides
│   ├── trial-scenarios.ts       the four scenarios of the trial
│   ├── trial-scenario.ts        the helpers of the scenarios
│   ├── trial-tasks.ts           the task texts of the trial
│   ├── trial-fixture.ts         the repository that the trial workers use
│   ├── backend-proof.ts         the compatibility probe of the native backends
│   ├── backend-proof/           the modules of the probe
│   │   ├── agy.ts               the pure parts of the proof of Antigravity CLI
│   │   ├── agy-home.ts          the home folder of Antigravity CLI and its hashes
│   │   ├── agy-fixture.ts       the fixture and the hooks of the proof
│   │   ├── agy-run.ts           the runner of the thirteen scenarios
│   │   ├── agy-session.ts       the panes and the programs of the proof
│   │   ├── agy-scenarios.ts     the scenarios that run the print mode
│   │   ├── agy-scenarios-pane.ts the scenarios that run the TUI in a pane
│   │   ├── agy-scenarios-print.ts the scenarios that need no pane
│   │   ├── agy-scenarios-startup.ts the scenario of the startup block
│   │   ├── agy-cleanup.ts       the cleanup of the fixture of the proof
│   │   └── CORRECTION-dialog.md the correction of the exploration
│   ├── claude-smoke.ts          the smoke test of the Claude Code backend
│   ├── claude-smoke-env.ts      the environment of the smoke test of Claude Code
│   ├── claude-smoke-home.ts     the home folder of Claude Code and its sessions
│   ├── claude-smoke-ledger.ts   the state of a worker of the smoke test
│   ├── claude-smoke-machine.ts  the panes and the processes of the machine
│   ├── claude-smoke-pane.ts     the startup questions of a session of Claude Code
│   ├── claude-smoke-processes.ts the processes of the smoke test of Claude Code
│   ├── claude-smoke-shared.ts   the state that the steps of the smoke test share
│   ├── claude-smoke-steps.ts    the decisions of the smoke test of Claude Code
│   ├── claude-smoke-steps-one.ts the spawn, the report and the usage
│   ├── claude-smoke-steps-refusal.ts the refusals and the default model
│   ├── claude-smoke-steps-two.ts the resume and the steering instruction
│   ├── claude-smoke-steps-three.ts the cancel and the history of Claude Code
│   ├── agy-smoke.ts            the smoke test of the Antigravity CLI backend
│   ├── agy-smoke-rules.ts      the rules that protect the machine of the user
│   ├── agy-smoke-rules-run.ts  the rules that read the evidence of a run
│   ├── agy-smoke-home.ts       the home folder of the Antigravity CLI
│   ├── agy-smoke-machine.ts    the panes and the processes of the machine
│   ├── agy-smoke-runtime.ts    the waits for a pane and for a status
│   ├── agy-smoke-shared.ts     the state that the steps of the smoke test share
│   ├── agy-smoke-steps.ts      the names of the checks and the tasks
│   ├── agy-smoke-steps-herdr.ts the steps that start a worker on Herdr
│   ├── agy-smoke-steps-herdr-life.ts the steps that reuse a worker on Herdr
│   ├── agy-smoke-steps-wezterm.ts the steps that run on WezTerm
│   ├── agy-trust-proof.ts     the proof of the trust of a worktree of the Antigravity CLI
│   └── eval/                     the worker eval: the dataset, the plan and the records
│       ├── cli.ts                the arguments, the dispatch and the exit codes
│       ├── types.ts              the dataset, the plan and the record types
│       ├── dataset.ts            the scan, the validation and the checksum of the dataset
│       ├── planner.ts            the matrix, the run count and the pilot selection
│       ├── verifier.ts           the command, the exit code and the deadline
│       ├── acceptance.ts         the acceptance verdict and the protected path restore
│       ├── artifact.ts           the JSON write, the JSON read and the resume
│       ├── environment.ts        the version of node and of the programs of the machine
│       ├── runner.ts             one experiment through the test host
│       ├── runner-host.ts        the seam that reads the results of the worker tools
│       ├── run-command.ts        the command that runs the plan of a run
│       ├── report.ts             the cells of the records of a run
│       ├── recommend.ts          the eligibility and the ranking of the cells
│       ├── format.ts             the table and the summary of a run
│       ├── report-command.ts     the commands report and recommend
│       └── datasets/             the tasks of the benchmark
├── tests/
│   ├── harness.ts               a test host for the extension
│   ├── stub-model.ts            local stub OpenAI-completions model server for tests
│   ├── stub-worker.ts           shared Herdr env wrapper and stub rules for OMP integration tests
│   ├── worker-processes.ts      the check for a worker process that still runs
│   ├── temp-root.ts             the temp root, the default-database guard and the fake Herdr environment
│   ├── temp-root.test.ts        the temp root, the default-database guard and the fake Herdr environment
│   ├── claude-trust-helpers.ts  the answer to the trust dialog of Claude Code
│   ├── fixtures/                the real texts that the tests read
│   ├── transcript.test.ts       reading a transcript
│   ├── transcript-cache.test.ts single-pass transcript cache and eviction
│   ├── config.test.ts           the config file
│   ├── registry.test.ts         the registry file
│   ├── run-authority.test.ts    the authority of a write of a run
│   ├── stop.test.ts             a stop that waits for the pane to close
│   ├── stop-reconcile.test.ts   the reconciliation of the pending stop intents
│   ├── stop-intent-gate.test.ts the gate of a pending stop intent
│   ├── limits.test.ts           the launch limits
│   ├── launch-reservation.test.ts database slot reservations and failed launch attempt states
│   ├── active-count.test.ts     counting active workers from the database and the pane list
│   ├── usage.test.ts            the measured token usage
│   ├── monitor.test.ts          the timeout, the idle limit and the result rule
│   ├── monitor-authority.test.ts the authority of a monitor to end a worker
│   ├── monitor-actions.test.ts  the counted actions of a monitor
│   ├── monitor-pane-gone.test.ts the pane check of a monitor
│   ├── supervision.test.ts      the supervision line of the status tool
│   ├── architecture.test.ts     the size, import and runtime rules
│   ├── ste100-docs.test.ts      the document check of the skill
│   ├── comms-check.test.ts      the communication check of the skill
│   ├── comms-refusal.test.ts    the backtick rule in a communication check refusal
│   ├── task-shape.test.ts       the sections that a task text needs
│   ├── trial-report.test.ts     the text of the Windows trial report
│   ├── trial-paths.test.ts      the paths that the report hides
│   ├── registration.test.ts     the tools that the extension registers
│   ├── permission-answer.test.ts answering a permission box and refusing steer while open
│   ├── claude-permission.test.ts pure parser and key mapping for Claude Code Bash permission boxes
│   ├── claude-permission-answer.test.ts answering a Claude Code Bash permission box and steer refusal text
│   ├── worker-channel.test.ts   the channel tools of the main session and the worker
│   ├── worker-channel-delivery.test.ts the notes in the delivery and in the status
│   ├── worker-channel-helpers.ts the helpers of the tests of the channel
│   ├── facts-store.test.ts     the file of the promoted facts and the read of a key list
│   ├── facts-tools.test.ts     the facts tool of the main session
│   ├── error-drain.test.ts      the report of the errors at the end of a session
│   ├── backend.test.ts          the backend of a run and the report binding
│   ├── legacy-codex-run.test.ts a run of the removed backend and its refusals
│   ├── codex-config.test.ts     a config file of the removed backend
│   ├── claude-run-state.test.ts the native state of a Claude Code run
│   ├── claude-declined-call.test.ts settling a declined tool call of a Claude Code worker
│   ├── claude-mod-declined-call.test.ts declined call settlement in the Claude Code mod
│   ├── spawn-backend.test.ts    the refusals of a spawn with a native backend
│   ├── native-usage.test.ts     the measured usage of a native run
│   ├── correlation.test.ts      finding a native worker in the process table
│   ├── pending-events.test.ts   the events that wait for the owner
│   ├── unresolved-launch.test.ts the event of an unresolved launch and its resolution
│   ├── unresolved-launch-helpers.ts the helpers of the tests of an unresolved launch
│   ├── bridge-handover.test.ts  the handover of a bridge to a new owner
│   ├── process-probe.test.ts    the probe of the start time of a process
│   ├── ledger-sync.test.ts      the execution ledger of a run
│   ├── native-ledger.test.ts    the execution ledger of a native run
│   ├── native-snapshot.test.ts  the run snapshot of a native worker
│   ├── native-background.test.ts the background tasks of a native run
│   ├── claude-mod-background.test.ts the background tasks of the Claude Code mod
│   ├── claude-mod-snapshot.test.ts the run snapshot of the Claude Code mod
│   ├── monitor-native.test.ts   the monitor of a native worker and its outstanding rows
│   ├── startup-block.test.ts    the startup block of a native worker
│   ├── startup-block-monitor.test.ts the startup block in the monitor and in the status
│   ├── startup-trust.test.ts    folder trust rules and startup dialog row choice
│   ├── startup-auto-answer.test.ts automatic startup dialog answering on launch, resume and monitor
│   ├── claude-api-error.test.ts the API error in the transcript of a Claude session
│   ├── claude-rate-limit.test.ts the rate limit event of a native worker
│   ├── agy-rate-limit.test.ts   the rate limit hook, decision and monitor rules of an Antigravity CLI worker
│   ├── claude-rate-limit-text.test.ts the text of the rate limit event
│   ├── claude-mod-rate-limit.test.ts the path of the transcript in the Claude Code mod
│   ├── wait-result.test.ts      the settlement of a background job that a wait result names
│   ├── background-job-settlement.test.ts the settlement of a background job in every shape
│   ├── report-poll.test.ts      the report poll and the outstanding executions
│   ├── report-reminder.test.ts  the reminder for a cycle without a report
│   ├── reminder-cycle.test.ts   one reminder per owner instruction across reminder cycles
│   ├── report-reminder-helpers.ts the helpers of the tests of the reminder
│   ├── needs-input-event.test.ts the needs_input event and its payload
│   ├── idle-after-working.test.ts the idle_after_working event after a closed cycle settles
│   ├── open-call-stall.test.ts  the open_call_stall condition and stall settlement
│   ├── claude-stall-events.test.ts the stall and needs_input events of a Claude Code worker
│   ├── claude-stall-recovery.test.ts the recovery stall clock and missing_report persistence of a Claude Code worker
│   ├── agy-stall-events.test.ts the stall and needs_input events of an Antigravity CLI worker
│   ├── status-blocker.test.ts   the completion blocker in the status tool
│   ├── status-list.test.ts      the list of workers that the status tool shows
│   ├── resume-comms.test.ts     the communication check of the resume tool
│   ├── takeover.test.ts         the takeover of a task of another session
│   ├── takeover-process.test.ts the process record of the new owner of a task
│   ├── takeover-helpers.ts      the helpers of the takeover tests
│   ├── reattach-native.test.ts  the re-attachment of a native worker after a restart
│   ├── reattach-native-stop.test.ts the stop of a native worker whose re-attachment fails
│   ├── reattach-native-helpers.ts the helpers of the re-attachment tests
│   ├── restored-run.test.ts    the usage of a native run that a restart restored
│   ├── restored-run-text.test.ts the texts of a restored native run
│   ├── recover-task.test.ts    the replay of a result that a restart lost
│   ├── uncertain-delivery.test.ts the replay of a delivery that did not settle
│   ├── restart-delivery.test.ts the delivery of a worker that lost its pane
│   ├── group-release.test.ts    the release of a resource group
│   ├── group-holder.test.ts     the holder of a resource group that ended
│   ├── group-holder-helpers.ts  the helpers of the group holder tests
│   ├── group-recovery-panes.test.ts the recovery of a group whose pane is gone
│   ├── group-lookup.test.ts     the group of a run through its session directory
│   ├── resume-pane.test.ts      the pane of the source run of a resume
│   ├── resume-group.test.ts     the group of a resume and of a resumed run
│   ├── cleanup-group.test.ts    the cleanup of a resumed run
│   ├── cleanup-native.test.ts   the cleanup of a native run
│   ├── cleanup-transcript.test.ts the transcript of a cleanup
│   ├── worktree-origin-gone.test.ts cleanup and prune when the start folder of a worktree is gone
│   ├── prune.test.ts           the prune of the old workers
│   ├── prune-report.test.ts    the report of the prune
│   ├── prune-helpers.ts        the helpers of the tests of the prune
│   ├── prune-default-branch.test.ts the target branch of the prune
│   ├── native-run-helpers.ts    the helpers of the tests of a native run
│   ├── authority.test.ts       the authority rules of the control and cleanup tools
│   ├── authority-tools.test.ts the authority check of the four control tools
│   ├── authority-record.test.ts the authority check of the record tools and of the delivery
│   ├── ack-native.test.ts       the acknowledgement of an event of a native run
│   ├── mixed-capacity.test.ts  the shared pool of the active workers of three backends
│   ├── mixed-request.test.ts   the count of the launches of one request
│   ├── mixed-queue.test.ts     the instruction queue of each native worker
│   ├── mixed-approval.test.ts  the approval of each native worker
│   ├── mixed-events.test.ts    the events of three backends and their acknowledgement
│   ├── mixed-recovery.test.ts  the recovery of three backends after a restart
│   ├── mixed-stop-intent.test.ts the stop intent of a native worker
│   ├── mixed-resume.test.ts    the resume of a Claude Code worker
│   ├── mixed-resource.test.ts  the resource exclusion of workers of three backends
│   ├── mixed-cancel.test.ts    the cancel of a worker of one backend
│   ├── mixed-cleanup.test.ts   the cleanup of a run with a pending event
│   ├── mixed-helpers.ts        the helpers of the tests of the mixed backends
│   ├── mixed-machine.ts        the fake machine of the tests of the mixed backends
│   ├── launch-delivery.test.ts the proof that a worker took its task
│   ├── omp-delivery-hook.test.ts generated OMP delivery hook and marker verification
│   ├── launch-delivery-proof.test.ts the launch that proves the delivery
│   ├── launch-screen.test.ts   the last screen of a failed launch
│   ├── agent-start.test.ts    the retry of the start of a worker program
│   ├── claude-launch-readiness.test.ts the launch that waits for a session
│   ├── delivery-helpers.ts     the helpers of the tests of the delivery proof
│   ├── resume-proof.test.ts    the proof of a resume
│   ├── resume-delivery.test.ts the launch of a resume
│   ├── resume-delivery-helpers.ts the fake of Herdr for a resume
│   ├── worker.integration.test.ts    a real worker in a real pane
│   ├── nested.integration.test.ts    the launch limits with a real worker
│   ├── worktree.integration.test.ts  the worktree of a real worker
│   ├── native-worktree.integration.test.ts  the worktree of a real native worker
│   ├── mixed-backends.integration.test.ts  an OMP worker and a Claude worker in one session
│   ├── mixed-backends-helpers.ts       the helpers of the test that mixes the backends
│   ├── eval-dataset.test.ts      the checksum and the validation of the dataset
│   ├── eval-runner.test.ts       the runner of one experiment through a fake host
│   ├── eval-planner.test.ts      the matrix, the pilot and the refusals
│   ├── wake-mark.test.ts         the status mark for a pending event with no sent wake
│   ├── wake-text.test.ts         condition-specific wake text for actionable events
│   ├── approval-wake.test.ts     delayed permission requests, payload details and dialog suppression
│   ├── execution-loss-wake.test.ts the wake for execution_loss and the replay mark
│   ├── claude-dialog-stall.test.ts the dialog_stall event for a Claude Code question box
│   ├── dialog-stall.test.ts        the blocked-state dialog_stall rule for OMP and Claude Code
│   ├── worker-policy.test.ts       the shared shell policy matcher rules
│   ├── policy-omp.test.ts          the generated OMP policy hook and argv flag
│   ├── db-lock-helpers.ts          shared helpers for database lock tests
│   ├── db-lock-monitors.test.ts    database lock handling for short locks and all three monitors
│   ├── db-lock-lifecycle.test.ts   database lock handling for cancel, gone pane, pause and launch
│   ├── db-lock-delivery.test.ts    database lock handling for delivery retry and shutdown flush
│   ├── db-lock-defects.test.ts     bounded lock waits during pause/retry and shutdown delivery safety
│   ├── event-wake-lock.test.ts     database lock handling for event wakes and retry safety
│   ├── idle-poll-writes.test.ts    zero-write idle polls across OMP, Claude Code and Antigravity CLI
│   ├── idle-poll-writes-rules.test.ts lock-held idle polls, approval retries, race guards and settleByJobId
│   ├── startup-lock-open.test.ts   database open and extension load under a write lock
│   ├── startup-lock-recovery.test.ts session start recovery and retry under a write lock
│   ├── startup-lock-reattach.test.ts native re-attachment, event wake and shutdown timer stop under a lock
│   ├── startup-lock-switch-shutdown.test.ts session switch, single-transaction release and bounded shutdown
│   ├── startup-lock-defects.test.ts regression tests for switch overlap, switch-back release, shutdown isolation and second load
│   ├── blocked-completion.test.ts the completion_blocked event across all three monitors
│   ├── deadline-result.test.ts   preserving a reported result at the deadline across all three backends
│   ├── reported-failure.test.ts  settling failed launches so recovery sends no second message
│   ├── expected-stop-loss.test.ts expected stops and unstarted runs create no execution_loss event
│   ├── install-skills.test.ts    safe skill install and uninstall
│   ├── retention.test.ts         session directory retention planning and removal
│   └── handoff.test.ts             the handoff note generator, read-only source and CLI script
│   ├── handoff.test.ts             the handoff note generator, read-only source and CLI script
│   └── wezterm-instance.test.ts    WezTerm instance scoping, socket routing and process checks
├── docs/
│   ├── usage.md                 the parameters of a spawn and the tasks of a worker
│   ├── lifecycle.md             the life of a worker and its cancellation
│   ├── concurrency.md           the rules that keep the workers of one session safe
│   ├── configuration.md         the configuration and the check of the text
│   ├── channel-and-facts.md     the channel of the main session and its facts
│   ├── repository-layout.md     the layout of the repository
│   ├── development.md           the commands of the repository and the benchmark
│   ├── backends.md              the rules of the Antigravity CLI backend
│   ├── handoff.md               the handoff note for a successor session
│   ├── successor-rules.md       the read-only rules for a successor session
│   ├── adr/                     the decisions and their reasons
│   ├── trials/                  the record of the Windows trials
│   ├── plans/                   the proposed implementation plans
│   ├── evidence/                what the probes and the research runs observed
│   └── backend-proof-evidence.md  what the compatibility probe observed
├── config/
│   └── wezterm-worker.example.json
├── AGENTS.md                    the rules for work in this repository
├── GLOSSARY.md                  the terms of this domain
├── biome.json                   the lint and format rules
├── package.json                 the scripts and the omp/pi manifest
└── README.md
```
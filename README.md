# omp-wezterm-worker

Spawn an **OMP worker session inside a Herdr or WezTerm pane or tab** that runs
on its own. The user sees it live while the main agent keeps working. The main
session receives the final result of the worker automatically.

Verified against **omp 18.12.3** on **Windows native** (no WSL), Herdr
**0.9.5**. The extension runs only inside a Herdr or a WezTerm session. The
Claude Code backend starts on both runtimes. See
[ADR 0027](docs/adr/0027-two-pane-runtimes.md) and [ADR 0025](docs/adr/0025-herdr-replaces-wezterm-as-the-pane-runtime.md).

## What this is (and what it is not)

Three distinct mechanisms. They are not interchangeable:

| Mechanism | What it is | Pane? | Result delivery | Where to see it |
|---|---|---|---|---|
| Native subagent (`task` tool) | In-process child OMP session | No | OMP-managed async job injection | Agent Hub (`Alt+A`), pinned Subagents block |
| **Pane worker (this plugin)** | A **separate `omp` process** in a Herdr or WezTerm pane, own model/tools/session file | **Yes** | `pi.sendUserMessage` back into the main session | The pane itself, live |
| Pane transcript view | `herdr pane read` or `wezterm cli get-text` - rendered screen text only | - | Not a result source | Read-only text dump |

This plugin creates a **real, interactive OMP TUI** in the pane. It is not a
transcript replay and not a fake TUI. The user can click into the pane and speak
to the worker directly.

## Install

You need: omp, Herdr (`herdr` on PATH), Git Bash (or any Windows bash). Start OMP inside a Herdr pane.

```bash
git clone <this-repo> D:/repos/omp-wezterm-worker
cd D:/repos/omp-wezterm-worker
"C:/Program Files/Git/bin/bash.exe" scripts/install.sh
```

The script links the repo into the OMP plugin registry (`omp plugin link`),
writes a default config to `~/.omp/agent/wezterm-worker.json`, and installs the
companion skill to `~/.omp/agent/skills/wezterm-omp-pane-ops/SKILL.md`. Start a
new OMP session and the tools are live.

The skill makes the main session an orchestrator. While the skill is loaded, the main
session gives each change to a worker. It does the work itself only when the user
confirms it for the current task.

> **Run the scripts from Git Bash, not WSL.** Under WSL, `omp` on PATH is the
> Linux build and the script would modify the wrong OMP installation. The
> scripts detect this and refuse to run.

Options:

| Flag | Effect |
|---|---|
| `scripts/install.sh --no-config` | Link only; do not write a config file. |
| `scripts/uninstall.sh --keep-state` | Keep the runtime state directory. |
| `scripts/uninstall.sh --keep-config` | Keep the config file. |

Environment overrides: `OMP_BIN`, `OMP_AGENT_DIR`.

## Uninstall

```bash
"C:/Program Files/Git/bin/bash.exe" scripts/uninstall.sh
```

The script removes the plugin link, the config file, the runtime state directory
and the installed skill. The script does not touch any core OMP file.

## Moving an OMP session into a project

`scripts/move-session.sh` relocates an existing OMP transcript so it belongs to
a different project directory:

```bash
"C:/Program Files/Git/bin/bash.exe" scripts/move-session.sh <session-file-or-id> <target-dir>
```

A running omp process must not own the session. You cannot move a live session
from outside. The interactive `/move` command needs a confirmation picker that a
script cannot drive.

So the script resumes the transcript in a short-lived omp process. Then the
script moves it there with the documented `SessionManager.moveTo(cwd)` path. The
transcript, its artifacts and its session id stay the same. Only the owning
project changes.

The interactive alternative, if you are in the TUI: type `/move <dir>` and
confirm the picker.

## The backends

A spawn names the CLI that runs the worker. The extension never falls back to
another backend.

| Backend | Program | Label in the messages | Runtimes | Smoke |
|---|---|---|---|---|
| `omp` | `omp` | OMP | Herdr and WezTerm | `npm run trial` |
| `claude` | `claude` | Claude Code | Herdr and WezTerm | `npm run smoke:claude` |
| `agy` | `agy` | Antigravity CLI | Herdr and WezTerm | `npm run smoke:agy` |

The document [backends.md](docs/backends.md) names the rules of the third
backend. The worker of that backend runs in the Antigravity CLI.

The limits of the third backend are these:

| Limit | Behavior |
|---|---|
| The usage | The program reports no token count. The status of such a worker shows the word `unknown` for every usage field. |
| The permission event | The first release raises no permission event. The person answers the prompt of the program in the pane. The program asks for the permission to create a file of the user. A worker that writes such a file waits for the person. |
| The permission box | The monitor of this backend reads the pane of the worker at the poll interval. A pane that holds the box of a shell command makes the state of the worker `waits for a permission`. The status names that state and the command of the box. The extension raises one notice for each box. The extension sends a key only when the orchestrator calls `wezterm_worker_answer_permission`. The tool covers Herdr only. |
| The ask rule | The spawn accepts the parameter `askBeforeCommands`. The settings of that worker then hold the rule `permissions.ask: ["command(*)"]`, so the program shows a box for every shell command. Without it the program in the mode `auto` shows no box. The parameter conflicts with `bypassPermissions`. See [ADR 0048](docs/adr/0048-the-parameter-askbeforecommands-gives-an-agy-worker-the-permission-box.md). |
| The permission bypass | The spawn accepts the parameter `bypassPermissions`. A worker with that parameter runs with the flag `--dangerously-skip-permissions`, so it runs every tool call without a box. The worker must be isolated. The rules of the user with the value `deny` or the value `ask` still apply. See [ADR 0047](docs/adr/0047-an-agy-worker-can-bypass-permissions.md). |
| The file of the user | A worker of this backend writes no file of the user without the permission of the person. A task that writes a file waits for the answer of the program. |
| The rate-limit event | The first release raises no rate-limit event. |
| The trust dialog | The extension trusts any allowed working folder in `trustedWorkspaces` for that session, so a worker in a normal repository or worktree waits at no dialog. It refuses the home folder, each parent of the home folder and each drive root. When a startup dialog still blocks and cannot be answered, the worker keeps its pane and raises `startup_blocked` for the person. See [ADR 0058](docs/adr/0058-the-extension-answers-the-startup-dialogs-of-a-native-worker.md). |

## Tools

| Tool | Purpose |
|---|---|
| `wezterm_spawn_worker` | Start a worker. Returns worker id, pane id, tab id, cwd, transcript path. Does not wait. |
| `wezterm_worker_status` | List workers, or inspect one by id. Shows lifecycle state, elapsed time, idle time, the tool running right now, turn count, the count of the file changes of an OMP worker, steering count, the tokens used, and a pending stop. A list without an id shows every active worker, every worker with an event that waits for you, and the 10 newest workers that ended. The older workers stay hidden, and the reply names their count. |
| `wezterm_worker_ack` | Record that you handled a worker event. A delivery does not prove that you handled it. |
| `wezterm_worker_answer_permission` | Answer an open shell-command permission box of an Antigravity CLI (`agy`) or Claude Code (`claude`) worker on Herdr. The tool reads the pane again before it sends a key. For `agy`, `allow_once` sends `enter` and `deny` sends `4`. For `claude`, `allow_once` sends the digit of exact row `Yes` and `deny` sends the digit of exact row `No`. |
| `wezterm_worker_steer` | Send a new instruction into a **running** worker. It arrives as a follow-up user message and the worker keeps going. |
| `wezterm_worker_peek` | Show the last visible lines of a worker's pane. A debug aid for a worker that looks stuck. |
| `wezterm_worker_result` | Read a finished worker's final assistant text. |
| `wezterm_worker_resume` | Reopen a **finished** worker in a new pane, continuing its transcript, optionally with a follow-up instruction. The follow-up instruction is scored in Simplified Technical English, like the instruction of a steer. A low score refuses the resume before it reaches a pane. |
| `wezterm_worker_cancel` | Cancel a worker and close **only** the pane that worker created. The cancel counts only after the pane list shows the pane gone. A worker whose stop is not confirmed stays `running`, and the tool accepts it again. For an older worker without a pane runtime, pass `evidenceNote` as an owner attestation to end it as `cancelled` without closing a pane. |
| `wezterm_worker_cleanup` | Release a finished worker's transcript directory and its isolated worktree. A worktree with uncommitted changes is kept unless `force` is set. The transcript directory goes only when no worktree of that worker remains. |
| `wezterm_worker_prune` | Remove the worktree and the branch of the old workers whose work the target branch already holds. The default is a dry run, so the tool changes nothing until you pass `dryRun: false`. A worker with uncommitted changes, with an untracked file, with a stash, or with a commit that the target branch does not hold keeps its worktree and its branch. A worker whose worktree is gone from the disk is also kept, and the reason names the worktree. The report names only the workers that need a decision, and it counts the workers that it skips. The tool never forces. |
| `wezterm_worker_release` | Stop the supervision of a worker and give the authority away. The worker keeps running. |
| `wezterm_worker_takeover` | Take the supervision of a worker that another session owned. The previous owner must have released the task, or its process must be confirmed gone. A live owner keeps the task. A session can take back a task that it released itself. The takeover does not replay pending events. |
| `wezterm_worker_resolve` | Settle an unknown worker outcome. It records what you confirmed. It does not create a worker completion report. The resolutions `abandoned` and `incomplete` free an unresolved launch attempt. The resolution `recorded_result` is refused for an unresolved launch. |
| `wezterm_worker_note_to_worker` | Write a short note to a worker. The note changes no state of the task, and it never steers the worker. The worker reads the note at the start of its next instruction cycle. A worker that does not run reads the note after a resume. |
| `wezterm_worker_notes_from_worker` | Read the notes that a worker wrote for the main session. The read is stateless. Pass the number of the last note that you read, or 0 for the first read. |
| `wezterm_worker_facts` | Manage the facts of the main session. The action `list` shows the promoted facts. The action `set` writes a fact that you name. The action `retract` withdraws a promoted fact. |

`/wezterm-workers` prints the roster in the TUI.

The tools `wezterm_worker_steer`, `wezterm_worker_cancel`,
`wezterm_worker_cleanup`, `wezterm_worker_prune`, `wezterm_worker_resume`,
`wezterm_worker_ack`, `wezterm_worker_resolve`, `wezterm_worker_note_to_worker`
and `wezterm_worker_notes_from_worker` check the authority of the task before
they act. The delivery of a result checks it too. A session that does not hold
the authority gets one refusal that names the session that holds it. The
refusal says `Worker <id> belongs to session <S> (phase <P>). This session only
reads it.` A session without an identity and a task without an ownership row
keep the old behaviour. The automatic path of a monitor checks the authority
too. A task whose run ended and whose owner process is gone is vacant. The
tools `wezterm_worker_ack`, `wezterm_worker_resolve`,
`wezterm_worker_cleanup` and `wezterm_worker_resume` claim such a task. See
`docs/adr/0034-a-vacant-task-is-claimed-on-demand.md`.

The worker reports its own task state through `wezterm_worker_report`. That
tool is worker-only. The main session never gets it.

## Session switches

The host confirms a switch after `/new`, `fork` without an entry id, or
`resume` to another session. It uses `session_branch` for `branch` and `fork`
with an entry id. Both events release the tasks of the old session, bind the
new session id, and attach tasks that the new session already owns. See
[ADR 0022](docs/adr/0022-a-session-switch-releases-the-tasks-of-the-old-session.md).

## How it works

1. `herdr pane split` (or `herdr tab create`) opens the pane. `herdr agent start`
   then runs `omp --no-title --cwd <cwd> --session-dir <job dir> [--model M] [--tools T] [--thinking L] [--advisor]`.
   Every value is a **separate argv element**. The extension never mixes the
   task into a shell command. So a quote cannot break the command, and nobody
   can put extra text into it. The task is not an argv element: Herdr refuses an
   argument with a line break, and a real task has line breaks. The extension
   sends the task with `herdr agent prompt` after the worker is ready.
   Herdr refuses to start a program in a pane whose shell is not ready. That
   refusal has the code `agent_pane_busy`, and Herdr sends no byte to the pane
   then. The launch waits for that shell and tries again. See
   [ADR 0056](docs/adr/0056-a-launch-retries-a-start-that-a-busy-pane-refuses.md).
2. A launch waits for a program that accepts an instruction before it sends
   the task. When a Claude Code or Antigravity CLI session blocks on an allowed
   workspace trust or add-directory dialog, the extension answers it within a
   fixed limit, waits for the composer and sends the task. It never selects a
   home-folder trust row, and it never answers MCP prompts or permission boxes.
   See [ADR 0040](docs/adr/0040-a-launch-waits-for-a-program-that-accepts-an-instruction.md)
   and [ADR 0058](docs/adr/0058-the-extension-answers-the-startup-dialogs-of-a-native-worker.md).
3. The launch then proves that the worker took the task. The proof of a spawn
   is a session file that the send created, or a transcript that grew past the
   size that it had before the send. The proof of a resume is the text of its
   message, because a resume shares the transcript of its source run. The
   launch polls the proof every 1000 ms, at
   most 30 times. When the proof stays absent, the launch sends one
   `herdr pane send-keys <pane> enter`. That Enter key submits the pasted
   block that the OMP TUI renders for a long multi-line task. It is not a
   second instruction, so the task text is never sent twice. When the proof
   stays absent after the Enter, the launch fails, it closes the pane that it
   opened, and it never reports a running worker. See
   [ADR 0030](docs/adr/0030-a-launch-proves-that-the-worker-took-its-task.md).
4. The worker runs the real OMP TUI. It gets its own model, tools and session
   file. It does **not** inherit the main conversation (OMP child sessions never
   inherit history).
5. The extension polls the worker's session JSONL for a final assistant text
   block with no outstanding tool call.
6. On completion the extension sends the result with `pi.sendUserMessage`
   (`triggerTurn: true`). So the main agent starts a turn and works on the
   result without the user reading a file. See `docs/adr/0004-deliver-with-send-user-message.md`.

The worker's **session file is the source of truth** for the result. The
extension never reads the pane screen text to get a result.

## Known limitations

- You can steer a worker **while it runs** (`wezterm_worker_steer`). The tool
  `wezterm_worker_resume` continues a worker that finished already. It
  reopens the worker in a new pane from its transcript.
- The worker records are per-process in memory and stored in `lifecycle.db`. A
  worker spawned in one OMP process is visible in another through the database.
  But a **result** goes only to the process that spawned it.
- `omp --cwd` inside the home directory auto-switches to a temp directory, so a
  worker needs a real repository path.
- `isolated: true` needs a git repository. On Windows, `git worktree add` can
  fall back to a plain checkout when block cloning is unavailable.
- The extension never deletes a worktree or its branch. Worktrees collect
  under `stateDir/worktrees/` until `wezterm_worker_cleanup` runs on them.
  The repository also collects their branch names until you delete them by hand.
- The extension module loads at OMP startup. OMP does not load a new module
  with `/reload-plugins`. Restart OMP.

## The companion skill

`scripts/install.sh` installs `skills/wezterm-omp-pane-ops/SKILL.md` to
`~/.omp/agent/skills/wezterm-omp-pane-ops/SKILL.md`.

It carries the operating knowledge this README cannot state. It explains how to
send text to a Herdr pane (`herdr agent prompt` sends the text and the Enter
key together) and why a task with a line break cannot be an argv element. It
explains how to relocate a session transcript.

It also gives the Windows shell traps. One trap says that `bash` on PATH is
WSL. Another trap gives the shapes of paths. Another trap shows how you link a
plugin with a relative path. The skill is model-invoked, so an agent reaches for
it on its own when a task involves a pane or a session move.

## Documents

The reference material of this repository lives in the files under `docs/`.

| Document | What it holds |
|---|---|
| [usage.md](docs/usage.md) | The parameters of a spawn and the tasks of a worker. |
| [lifecycle.md](docs/lifecycle.md) | The life of a worker, its failures and its cancellation. |
| [concurrency.md](docs/concurrency.md) | The rules that keep the workers of one session safe. |
| [configuration.md](docs/configuration.md) | The configuration of the extension and the check of the text. |
| [channel-and-facts.md](docs/channel-and-facts.md) | The channel of the main session and the facts of that session. |
| [repository-layout.md](docs/repository-layout.md) | The layout of the repository. |
| [development.md](docs/development.md) | The commands of the repository and the benchmark of the models. |
| [backends.md](docs/backends.md) | The rules of the Antigravity CLI backend. |
| [handoff.md](docs/handoff.md) | The handoff note for a read-only successor session. |

## License

MIT — see [LICENSE](LICENSE).
# The extension answers the startup dialogs of a native worker

Status: accepted design. This decision replaces the parts of ADR 0010, ADR 0038,
ADR 0039 and ADR 0040 that give startup dialogs to the person.

## Context

A native worker runs a real session of Claude Code or of the Antigravity CLI in
a pane. Before the first turn, either program can show a workspace trust
dialog. Claude Code can also show an add-directory dialog for the `--add-dir`
session folder.

Earlier decisions (ADR 0010, ADR 0038 and ADR 0039) gave these dialogs to the
person for Claude Code and for non-isolated Antigravity CLI runs. That rule
caused two problems:

- Every spawn in a new repository waited for a person at startup.
- When a person pressed Enter on the Antigravity CLI trust dialog after
  `herdr agent start` returned `agent_not_ready`, the extension never sent the
  task. The worker stayed idle until its deadline.

The owner chose the new rules for startup dialogs of native workers.

## The decision

### The folder rule

The extension trusts any `cwd` that a spawn or a resume names, with three
refusals:

- the home folder of the user
- each parent of the home folder
- each drive root or file system root

The check resolves real paths before comparison. It refuses a junction, a
symbolic link or a `..` path that leads to the home folder or to a parent of
the home folder. It ignores letter case on Windows. On any file system error,
it refuses trust.

### Antigravity CLI (`agy`)

The extension prefers the key `trustedWorkspaces` in the session settings file
to a key press. When the working folder passes the folder rule, the extension
writes that folder into `trustedWorkspaces` in the file for `--settings`. This
rule applies to both isolated and non-isolated spawns and to resumes. The trust
lasts one session only, and `~/.gemini/antigravity-cli/settings.json` stays
unchanged.

A live check on Antigravity CLI 1.6.1 showed that `agy` does not ask about the
`--add-dir` session folder when `trustedWorkspaces` holds the working folder.

When `herdr agent start` still returns `agent_not_ready` on a trusted folder,
the extension reads the pane. It answers a recognized trust dialog up to a
fixed limit of 12 key presses. It then waits for the composer and sends the
task.

### Claude Code

`claude --help` (Claude Code 2.1.354) provides no interactive flag to skip the
workspace trust dialog. Thus the extension reads the pane and sends keys to
answer a recognized folder-trust dialog or add-directory dialog.

When the extension accepts the trust dialog, Claude Code writes that folder
trust permanently into the file of the user (`~/.claude.json`). Unlike
Antigravity CLI, this trust stays in the file of the user after the session
ends.

Both launch and resume wait for the composer. They answer recognized dialogs
within a fixed limit of 12 key presses. They then send the task or follow-up
instruction.

### Dialogs that the extension refuses to answer

The extension answers only a recognized workspace trust dialog or add-directory
dialog when the folder rule passes. It sends no key in all other cases:

- a trust row that names the home folder, such as
  `Yes, I trust this repository and my home folder`
- a trust dialog whose repository holds the home folder
- a dialog that enables an MCP server
- a permission box for a command or a file
- an unknown dialog or a pane without a cursor mark

### When the extension cannot answer

The extension keeps the pane open and keeps the job running when it cannot
answer a dialog. That holds when the folder rule refuses `cwd`, when the dialog
fails the rules, or when the key limit runs out. The monitor then creates one
`startup_blocked` event.

The payload of `startup_blocked` includes the backend of the run. Thus the
status tool names `Antigravity CLI` for an `agy` worker and `Claude Code` for a
Claude worker.

If a person later answers the dialog in the pane, the monitor finds the ready
composer. Both the Claude monitor and the Antigravity CLI monitor then send the
pending task prompt once.

## Consequences

- A native worker in a normal repository or worktree starts without manual
  startup input.
- Antigravity CLI keeps `~/.gemini/antigravity-cli/settings.json` untouched.
- Claude Code writes accepted folder trust entries permanently into
  `~/.claude.json`.
- Refused folders, home-folder trust rows, MCP prompts and permission boxes
  still stop at `startup_blocked` for a person.
- The OMP backend stays unchanged.

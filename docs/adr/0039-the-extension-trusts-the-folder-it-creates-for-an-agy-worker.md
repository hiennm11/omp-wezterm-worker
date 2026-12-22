# The extension trusts the folder it creates for an agy worker

Status: partly superseded by ADR 0058. ADR 0058 extends `trustedWorkspaces` to any allowed `cwd` on spawn and resume and lets the extension answer allowed startup dialogs.

## Context

A worker of the Antigravity CLI starts the real program in a pane. The
program asks the person for the trust of the workspace before the first
turn. The dialog holds the text "Do you trust the contents of this
project?". The dialog blocks the session, and the command `herdr agent
start` answers with the error `agent_not_ready`.

ADR 0038 decided that the extension passes no `trustedWorkspaces` and that
the extension never answers the trust dialog. The first release left the
person with the dialog of every worker in a new folder.

The proof of issue 253 shows that the flag `--settings` with the key
`trustedWorkspaces` skips the dialog for one session. The file of the
settings stays inside the session directory of the worker. The trust store
of the user stays the same.

The correction in comment 7269702408 records that the exploration answered
the dialog for the person and changed the file of the trust of the user.
Three folders of the exploration stayed in that file.

The owner asked for the decision. This ADR replaces the rule of ADR 0038
that the extension does not pass `trustedWorkspaces`.

## The decision

### The folder that the extension trusts

The extension trusts exactly one folder for a worker. That folder is the
working folder of the worker. The working folder is the path of the
worktree when the spawn is isolated, and the `cwd` of the spawn when it is
not.

The extension trusts a folder that it created itself. A worktree of an
isolated spawn holds a checkout of a repository, and the extension created
that worktree. A spawn that is not isolated runs in the folder that the
caller named. The caller chose that folder, but the extension has no
signal that the person trusts it, so the extension must not widen the trust
of the person. A spawn that is not isolated therefore gets no
`trustedWorkspaces`.

The risk of this rule is that a worker in a folder of the caller still
waits at the trust dialog of the program. The person answers that dialog in
the pane. The rule keeps the trust of the person under the control of the
person.

Evidence: the scenario `scope` in comment 7269429484 and the findings of
the exploration in comment 7269736564. The trust of a folder does not cover
a folder below it, and the trust store of the user never holds the name of
a project of a Git repository.

### The file of the settings of the session

The file of the settings of the session holds the key `trustedWorkspaces`
with one entry. That entry is the working folder of the worker. The file
holds no home folder, no parent folder and no glob.

The extension writes the file after it knows the path of the worktree. The
first write of the file holds no trusted folder, because the path of the
worktree does not exist at that moment. The write after `createWorktree`
holds the path of the worktree. A failed worktree leaves the file with no
trusted folder, so a failed run trusts nothing.

Evidence: the run of the proof in `tooling/agy-trust-proof.ts` and its
output. The file of the settings held the path of the worktree, and the
pane held no trust dialog.

### The path of the folder

The path in the file takes the form of the trust store of the user. The
trust store of the user holds backslashes, so the path of the worktree
takes backslashes too. The program accepts that form, and it accepts the
form with forward slashes as well.

Evidence: the run of the proof with the form `windows` and the run with the
form `slash`. Both runs reached the composer of the program without a trust
dialog. The extension uses the form with backslashes, because the trust
store of the user uses it.

### The trust lasts one session

The trust applies to one session through the flag `--settings`. The file
of the settings stays inside the session directory of the worker. The
extension never writes under `~/.gemini/`. The trust store of the user
never changes.

The test `tests/agy-trust.test.ts` proves that the hash of the file
`~/.gemini/antigravity-cli/settings.json` stays the same and that the list
of its trusted workspaces stays the same.

Evidence: the proof of issue 253 recorded the same hash before and after
every run of the proof. The run of the proof in `tooling/agy-trust-proof.ts`
recorded the hash `e9be9f57b3a0a7958043279f3dd5206dcda97c83a2a42e4ad2c3ef9ce9f58906`
before the run and after the run, and the list of the trusted workspaces
stayed `["C:\\Users\\Admin"]`.

### The resume keeps the rule

A resume uses the worktree path of its source run. The resumed session
trusts the same folder as the session of the source run. A resume of a run
that had no worktree trusts nothing.

Evidence: the test `tests/agy-trust.test.ts` reads the file of the settings
of the resumed session and names the worktree of the source run.

### The extension answers nothing

The extension never answers the trust dialog. The flag skips the dialog for
the session of the worker, and the extension answers nothing. The rule of
ADR 0038 that the dialog is never answered by the extension stays true.

Evidence: the run of the proof in `tooling/agy-trust-proof.ts` sent no key
into any pane. The control run of that proof shows the dialog, and the run
with the flag shows no dialog.

## What is lost

A worker in a folder that the extension did not create still waits at the
trust dialog of the program. The person answers that dialog in the pane.

The trust of a folder of the caller is never given by the extension, so a
worker that runs in the checkout of the user needs the answer of the person
once per session.

The extension cannot read the pane, so it cannot tell the person that the
dialog waits. The status of the run names the startup block, as ADR 0038
decides.

## Tradeoffs

The trust of one folder is a small power. The flag gives the program of the
worker the right to read and to write in that folder for that session. The
folder is a checkout of a repository that the extension created, so the
power stays inside the work of the worker.

The extension writes the file of the settings twice for an isolated spawn.
The first write holds no trusted folder, and the second write holds the
path of the worktree. A write that fails before the launch refuses the
run, and a failed worktree leaves no trusted folder.

The rule covers only the workers of the Antigravity CLI. A Claude Code
worker keeps its own trust dialog, because ADR 0010 gives that dialog to
the person.

## Not decided

### The trust of a folder of the caller

A spawn that is not isolated runs in the folder that the caller named. This
ADR gives that folder no trust. The owner has not decided whether a signal
of the caller may give that folder the same trust as a worktree.

The work stops when a worker in a folder of the caller must run without the
answer of the person at the dialog. The owner decides then.

### The trust of a worktree of a Claude Code worker

The trust of a worktree of the Antigravity CLI comes from the flag
`--settings` of the program. The Claude Code CLI has no such flag in this
release. This ADR says nothing about that backend.

### The trust of a folder that a hook of the session adds

The launch passes the folder of the session with the flag `--add-dir`. That
folder holds the hooks and the MCP server of the session. The program asks
for the trust of that folder too. This ADR trusts only the working folder
of the worker.

The proof of issue 253 covers the flag `--add-dir` and the trust of the
workspace. A live check on Antigravity CLI 1.6.1 for ADR 0058 showed that the
program does not ask about the `--add-dir` session folder when
`trustedWorkspaces` holds the working folder.

# Block git reset --hard in an OMP worker

Status: accepted on 2026-12-21.

## Context

A worker ran `git reset --hard origin/master` because the task text did not
forbid it. Task text is only prose. Prose does not stop a destructive tool
call.

OMP loads a hook file through the flag `--hook <path>`. A hook registers a
`tool_call` handler and returns `{ block: true, reason }` to stop a call
before OMP runs it. The extension previously passed no `--hook` flag in
`extensions/lib/omp-argv.ts`.

## The decision

The extension adds one shared rule module in
`extensions/lib/worker-policy.ts` and one thin OMP adapter in
`extensions/lib/policy-omp.ts`.

The shared module holds the rule list and the pure command matcher
`matchShellPolicy`. The rule list stays simple so future rules plug into the
same array.

The OMP adapter writes a self-contained hook file
`.wezterm-worker-policy-hook.mjs` into the session directory of an OMP worker
at spawn and at resume. The hook file holds no imports from the extension, so
a broken path cannot block every tool call of the worker. The function
`ompArgv` passes `--hook <path>` to OMP when that file exists.

If the hook throws an internal error, the `tool_call` handler catches the
error and returns `undefined`. The hook lets the call run rather than block
every tool call of a worker by accident.

## The one rule

This change adds only one rule: `no-git-reset-hard`.

The rule blocks `git reset --hard` across simple shell command segments. It
handles chained commands (`&&`, `||`, `;`, `|`, `&`, newlines), leading
environment assignments, and git global flags before `reset` (such as `-C`,
`-c`, and `--git-dir`). The block reason tells the worker to stop and report
to the owner.

The matcher skips shell words (`if`, `then`, `elif`, `else`, `while`, `until`,
`do`, `{`, and `!`) only at the start of a simple command. It skips common
command wrappers before the binary, together with their flags and arguments:
`env`, `timeout`, `xargs`, `command`, `sudo`, `nohup`, `time`, and `nice`
(with `-n`). It also inspects the command string after `-c` (including
combined short flags such as `-lc`) of `sh`, `bash`, `zsh`, and `dash`.

The matcher inspects command substitutions inside backticks (unquoted or in
double quotes) and inside `$(...)` (unquoted or in double quotes). It does not
inspect text inside single quotes.

The matcher limits recursive inspection of `-c` strings and command
substitutions to a depth of 4. Above depth 4, the rule stops and does not
block.

The rule does not block `git reset --soft`, `git reset --mixed`,
`git reset HEAD <file>`, `git status`, `git reset -- --hard`, or quoted text
such as `echo "git reset --hard"` and `git log --grep="reset --hard"`. It
passes single-quoted substitutions such as ``echo '`git reset --hard`'`` and
`echo '$(git reset --hard)'`, and non-leading keywords such as
`echo then git reset --hard`. It also passes safe wrapped commands such as
`sh -c 'git status'`, `bash -c "echo git reset --hard"`,
`env FOO=1 git status`, `timeout 5 git log`, and
`xargs echo git reset --hard`.

## Backends without a rule

Only the OMP backend (`omp`) gets a policy adapter in this change.

The Claude Code backend (`claude`) and the Antigravity CLI backend (`agy`)
stay without a policy rule. Future work can add a thin adapter for each
backend on top of `extensions/lib/worker-policy.ts`.

## Limits

The rule stops accidents. It does not stop a model that tries to evade it.

The OMP hook inspects only the `bash` tool of OMP (`event.toolName === "bash"`)
and reads only `event.input.command`. Every other tool call passes without a
check.

Static shell command parsing misses indirect commands. Known misses include a
flag stored in a shell variable (`FLAG=--hard && git reset $FLAG`), an `eval`
command (`eval "git reset --hard"`), `cmd /c` (`cmd /c "git reset --hard"`),
`powershell -Command` (`powershell -Command "git reset --hard"`), and nested
`-c` calls or command substitutions deeper than depth 4.

## Consequences

Every spawned or resumed OMP worker loads the policy hook from its own session
directory. The main session and other backends do not load it.

Tests in `tests/worker-policy.test.ts` check the pure matcher, including known
misses. Tests in `tests/policy-omp.test.ts` load the real generated hook file,
verify parity with `matchShellPolicy`, check non-bash tools and internal
errors, and check `--hook` in `ompArgv`.

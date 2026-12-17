# Configuration

This file holds the configuration of the extension and the check of the text.

`~/.omp/agent/wezterm-worker.json`:

```json
{
	"ompBin": "omp",
	"agyBin": "agy",
	"herdrBin": "herdr",
	"placement": "tab",
	"stateDir": "C:/Users/<you>/.omp/agent/wezterm-workers",
	"defaultCwd": "C:/Users/<you>",
	"model": null,
	"tools": null,
	"thinking": null,
	"pollMs": 2000,
	"timeoutMs": 1800000,
	"idleTimeoutMs": 0,
	"isolated": false,
	"closePaneOnFinish": true,
	"maxActiveWorkers": 3,
	"maxLaunchesPerRequest": 3,
	"commsStandard": {
		"mode": "warn",
		"minScore": 80
	},
	"ste100Skill": "~/.claude/skills/ste100"
}
```

Environment overrides:

- `OMP_WORKER_OMP_BIN`: the `omp` program that a worker runs.
- `OMP_WORKER_HERDR_BIN`: the `herdr` program that opens the pane.
- `OMP_WORKER_WEZTERM_BIN`: the `wezterm` program that opens the pane.
- `OMP_WORKER_STATE_DIR`: the folder that holds the registry and the
  transcripts.
- `OMP_WORKER_CONFIG_FILE`: the path of the config file. The default is
  `~/.omp/agent/wezterm-worker.json`. The variable applies only when the
  caller names no file. The test host names a path inside its state
  directory, so a test does not depend on the config file of the user.

The keys of the config file:

- `runtime` — the program that opens the pane of a worker. The values are
  `herdr`, `wezterm` and `auto`. The default is `auto`. The value `auto`
  reads the environment: the variable `HERDR_ENV` with the value `1` names
  Herdr, and a non-empty variable `WEZTERM_PANE` names WezTerm. A worker
  keeps the runtime that started it, so a tool that acts on that worker
  later uses the same runtime.
- `model` — the model that every worker uses. `null` uses the default of OMP.
- `tools` — the tool list that every worker gets. `null` uses the default of
  OMP.
- `thinking` — the thinking level that OMP runs every worker at. `null` uses
  the default level of OMP. The values are `off`, `minimal`, `low`, `medium`,
  `high`, `xhigh`, `max` and `auto`. The parameter of a spawn wins over this
  value.
- `timeoutMs` — total deadline for a worker, in ms. `0` disables it.
- `idleTimeoutMs` — fail a worker that produced no transcript activity for
  this long, in ms. `0` disables it (the default).
- `pollMs` — how often the extension checks the worker transcript.
- `closePaneOnFinish` — close the worker's pane when it finishes. `true` by
  default, so a finished worker does not leave a pane behind. Set `false` to
  keep the pane open so the user can read the worker's screen.
- `maxActiveWorkers` - refuse a spawn or a resume while this many workers are
  active across every tab and every session that uses the same state directory.
  The default is `3`, and `0` disables the limit and skips the database and
  pane checks. The count reads the lifecycle database and the pane list, drops
  a worker whose pane is gone, and keeps a worker when the pane list is
  unreadable. The rule does not count the main session, and a worker whose stop
  the extension did not confirm counts as active. The refusal names the ids of
  the counted workers (ADR 0054).
- `maxLaunchesPerRequest` — refuse a launch after this many launches since the
  last user prompt. The default is `3`. `0` disables the limit.
- `commsStandard` — the settings of the communication check. The section
  "The communication check" explains them.
- `ste100Skill` — the folder of the ste100 skill. The default is
  `~/.claude/skills/ste100`. The section "The communication check" explains
  the setting.
- A worker cannot launch a worker. The code refuses the call and the error
  names the rule. See `docs/adr/0007-limits-and-usage-enforced-in-code.md`.

## The communication check

The communication check scores the text that the main session and the workers
exchange. The score comes from the same Simplified Technical English checker
that scores the documents of this repository. A low score means that a reader
can read the text in more than one way.

The check reads four texts: the `task` of a spawn, the `message` of a steer, the
`message` of a resume and the `result` of a report.

The setting `commsStandard` holds the mode and the minimum score:

| Field | Values | Meaning |
|---|---|---|
| `mode` | `off`, `warn`, `enforce` | What the check does with a low score. |
| `minScore` | 0 to 100 | The score that a text must reach. A value outside the range is refused. The default of 80 is used, and the extension reports the refusal. |

| Mode | A task, a steering message or a follow-up instruction | A result |
|---|---|---|
| `off` | The check does not run. The text is sent. | The check does not run. The text is saved. |
| `warn` (default) | The text is sent, and the reply carries a warning. | The text is saved, and the reply carries a warning. |
| `enforce` | The text is refused, and the refusal names the findings. | The text is saved, and the reply carries a warning. |

The reply of every checked tool carries the score and the findings in
`details.commsCheck`. The check skips a text that is mostly Vietnamese, because
the checker cannot score it. The check skips a text when more than 5 percent of
its letters carry a Vietnamese diacritic. The check also skips a text with
fewer than three words.

The check scores a Vietnamese text that holds no diacritic as English, because
the check has no other signal.

The check starts the checker of the ste100 skill in a child process. The
skill is the only checker of this repository. The check writes the text into
a file of a temporary directory, and it removes the directory after the
check. The checker uses the word list of the skill. This repository has no word list.

The setting `ste100Skill` names the folder of the skill. The default is
`~/.claude/skills/ste100`. A path that starts with `~` expands to the home
folder of the user. A machine without the skill has no checker. The check then
gives the verdict `skipped`, and the reply names the skill and its folder.
The enforce mode never refuses a text when the checker does not run.

## The shape of a task

The spawn also checks the shape of the `task` text. A task needs a Markdown heading
named `Target` and a Markdown heading named `Acceptance`. The check ignores case and
heading level. A word inside a sentence does not count. The check does not judge the
content of the sections. The template is `task-template.md` in the skill folder. The reply of a refusal names `~/.agents/skills/wezterm-omp-pane-ops/task-template.md`.

The shape check follows `commsStandard.mode`. The mode `off` skips it. The mode `warn`
adds the missing sections to the reply. The mode `enforce` refuses the spawn with
`details.refused` set to `taskShape`. The steer, the resume and the report do not run
the shape check.
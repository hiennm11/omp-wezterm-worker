# Delivery signal of an OMP worker

This document records the hook events of OMP `19.9.0` during a worker launch on Windows with Herdr `0.9.5`. The probe belongs to issue 240.

## Environment and fixture

The probe used a throwaway Herdr server with isolated `APPDATA`, `LOCALAPPDATA`, `XDG_STATE_HOME`, and `HERDR_SOCKET_PATH` folders.
`herdr pane list` returned zero panes before the probe created a workspace.
The probe ran an isolated `PI_CODING_AGENT_DIR` with `startup.setupWizard: false`, `setupVersion: 1`, and a local stub HTTP server (`stub/stub-model`).

## Two `--hook` flags

The probe started `omp` with two `--hook` flags (`hook-a.mjs` and `hook-b.mjs`).
Both hooks loaded and ran on `session_start`, `input`, `before_agent_start`, and `agent_start`.
OMP `19.9.0` accepts multiple `--hook` flags.

## Composer-only text versus submit

The probe sent `composer-only-probe` with `herdr pane send-text` and no Enter key.
The pane showed `composer-only-probe` in the composer.
No hook event fired after `session_start`, and the session directory held zero `.jsonl` files.

The probe then sent `enter` at `t = 1798613923420` while the stub server held the first answer for 5 seconds.
These hook events fired before the first answer arrived, while the session directory still held zero `.jsonl` files:

| Order | Offset | Hook event | Key fields | Text or prompt |
|---|---|---|---|---|
| 1 | +54 ms | `input` | `type`, `text`, `images`, `source` | `text: "composer-only-probe"`, `source: "interactive"` |
| 2 | +61 ms | `before_agent_start` | `type`, `reason`, `prompt`, `images`, `systemPrompt` | `prompt: "composer-only-probe"` |
| 3 | +81 ms | `agent_start` | `type` | none |
| 4 | +104 ms | `turn_start` | `type`, `turnIndex`, `timestamp` | none |
| 5 | +116 ms | `message_start` | `type`, `message` | `message.role: "user"` |
| 6 | +120 ms | `message_end` | `type`, `message` | `message.role: "user"` |

At +132 ms, OMP sent `POST /v1/messages?beta=true` to the stub server and showed `Working…` in the pane.
The session directory still held zero `.jsonl` files.

## Signal choice

The delivery hook listens on `before_agent_start`.
That event fires +61 ms after submit, carries the exact `prompt` string, and never fires while text sits in the composer.
The hook replaces `\r\n` with `\n`, removes outer spaces, and appends the SHA-256 hex digest to `.wezterm-worker-delivery-marker.txt`.

## Slow first answer probe (75 seconds)

The probe ran `wezterm_spawn_worker` through `createHost` against the local stub server with a 75-second wait before the first answer.

- Short task before the change (`elapsed = 71304 ms`, `isError = true`):
  `Worker failed to start: The task was not delivered to the worker in pane w1:p2. The last screen of the pane is in the file ...\launch-screen.txt.`
- Short task after the change (`elapsed = 8451 ms`, `isError = false`):
  `Worker wz-my9swbxy-1 started in pane w1:p2.`

## Long multi-line task probes (68 lines, 75-second wait)

The probe sent a 68-line task with quotation marks, backticks, `$(...)`, tabs, empty lines, and Vietnamese text against the 75-second `openai-completions` stub server.

- LF task (5030 characters, before CRLF change): marker equaled `33e0a2afc00b5eb6d9144c339bbfed90a89d8e5cf673bf76a2eec0cd63933fbd` in `7743 ms` (`Worker wz-my9tajyr-1 started in pane w1:p2`).
- CRLF task (5097 characters, before CRLF change): failed after `67104 ms` (`The task was not delivered to the worker in pane w1:p3`). The extension hashed CRLF (`beb6be81...`), while OMP sent LF to `before_agent_start` (`33e0a2af...`). Quotation marks, backticks, `$(...)`, tabs, empty lines, and Vietnamese text stayed unchanged.
- LF task (after `\r\n` to `\n` change): succeeded in `7961 ms` (`Worker wz-my9tegcl-1 started in pane w1:p2`).
- CRLF task (after `\r\n` to `\n` change): succeeded in `7535 ms` (`Worker wz-my9temek-2 started in pane w1:p3`).

## Real resume probe (75-second wait)

A seed OMP worker (`wz-my9td1bs-1`) ran one fast turn against the stub server, wrote a `.jsonl` transcript holding `STUB_ANSWER_OK`, and closed cleanly.
The stub wait then moved to 75 seconds, and `wezterm_worker_resume` ran with a follow-up message.
The resume succeeded in `7598 ms` (`Worker wz-my9td1bs-1 resumed as wz-my9tda31-2 in pane w1:p3`) because OMP appends the user message to an existing session file before the model answers.
The proof of a resume (`resumeEvidence`) stays unchanged.

## Steer hook probe in three states

The probe sent one steer with `herdr agent prompt` to a real OMP `19.9.0` worker against the local stub server in three states.
For each state, the probe recorded every hook event that held the steer text and checked whether the model received that steer later.

| State | `input` event | `before_agent_start` event | `message_start` / `message_end` | Model received steer |
|---|---|---|---|---|
| Before first answer (6 s wait) | +367 ms (`source: "interactive"`) | +4823 ms (after first answer) | +4846 ms / +4860 ms | yes |
| During running `bash` tool (6 s) | +372 ms (`source: "interactive"`) | +388 ms | +401 ms / +407 ms | yes |
| Idle worker | +385 ms (`source: "interactive"`) | +389 ms | +408 ms / +415 ms | yes |

The `input` event fires within 400 ms in all three states, holds the steer text, and does not fire when text sits in the composer without Enter.
The model receives the steer text in all three states.

The delivery hook now appends `input:<sha256>` on `input` and `<sha256>` on `before_agent_start`.
`steerWorker` takes the marker line count before the send and accepts a new `input:<sha256>` or `<sha256>` line as proof, alongside the transcript proof.
`deliveryMarkerMatches` accepts only plain `<sha256>` lines, so an `input` event never proves a spawn.

## Stub steer integration test runs

The test `a running worker can be steered, peeked at and cancelled` in `tests/live-worker.integration.test.ts` now runs real OMP against `tests/stub-model.ts` in an isolated `PI_CODING_AGENT_DIR`.
The stub holds the first model answer until `wezterm_worker_steer` confirms the steer.

- On commit `7598cee` code: failed in `42351 ms` (`The steer was not confirmed: ... The delivery is unconfirmed.`).
- On the updated code (5 runs in a row on a throwaway Herdr server): all 5 passed in `14324 ms`, `12809 ms`, `12396 ms`, `12626 ms`, and `12548 ms`.

## Extension loading with isolated `PI_CODING_AGENT_DIR`

`PI_CODING_AGENT_DIR` changes only the agent config directory (`omp config path`), where `models.yml` and `config.yml` sit.
OMP loads npm plugins from `C:\Users\Admin\.omp\plugins` (`C:\Users\Admin\.omp\plugins\node_modules\omp-wezterm-worker`, linked to `D:\repos\omp-wezterm-worker\extensions\wezterm-worker.ts`).
Thus an OMP worker with an isolated `PI_CODING_AGENT_DIR` still loads `omp-wezterm-worker` and registers `wezterm_worker_report` without `wezterm_spawn_worker`.
In `tests/nested.integration.test.ts`, the stub inspects the `tools` list of the model request and asserts that `wezterm_worker_report` is present.

## Stub integration suite runs (3 runs each on throwaway Herdr)

Each changed integration test file ran 3 times in a row on a throwaway Herdr server with 0 initial panes.
Every OMP worker transcript recorded only `stub-model`, while Claude Code and Antigravity CLI workers ran on their real programs.

| Test file | Run 1 | Run 2 | Run 3 | Result |
|---|---|---|---|---|
| `tests/result.integration.test.ts` | 14421 ms | 14497 ms | 14257 ms | 3/3 pass |
| `tests/worker.integration.test.ts` | 24584 ms | 24603 ms | 24744 ms | 3/3 pass |
| `tests/worktree.integration.test.ts` | 13947 ms | 14092 ms | 13932 ms | 3/3 pass |
| `tests/nested.integration.test.ts` | 38824 ms | 80968 ms | 42208 ms | 3/3 pass |
| `tests/live-worker.integration.test.ts` | 54359 ms | 57319 ms | 62298 ms | 3/3 pass |
| `tests/restart-adoption.integration.test.ts` | 23136 ms | 28033 ms | 30961 ms | 3/3 pass |
| `tests/mixed-backends.integration.test.ts` | 146339 ms | 143865 ms | 177293 ms | 3/3 pass |

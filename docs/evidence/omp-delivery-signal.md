# Delivery signal of an OMP worker

This document records the hook events of OMP `19.9.0` during a worker launch on Windows with Herdr `0.9.5`. The probe belongs to issue 240.

## Environment and fixture

The probe used a throwaway Herdr server with isolated `APPDATA`, `LOCALAPPDATA`, `XDG_STATE_HOME`, and `HERDR_SOCKET_PATH` folders.
`herdr pane list` returned zero panes before the probe created a workspace.
The probe ran an isolated `PI_CODING_AGENT_DIR` with `startup.setupWizard: false`, `setupVersion: 1`, and a local `anthropic-messages` stub HTTP server (`stub/stub-model`).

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
The hook appends the SHA-256 hex digest of the trimmed prompt to `.wezterm-worker-delivery-marker.txt`.

## Delayed first answer probe (75 seconds)

The probe ran `wezterm_spawn_worker` through `createHost` against the local stub server with a 75-second delay before the first answer.

- Before the change (`elapsed = 71304 ms`, `isError = true`):
  `Worker failed to start: The task was not delivered to the worker in pane w1:p2. The last screen of the pane is in the file ...\launch-screen.txt.`
- After the change (`elapsed = 8451 ms`, `isError = false`):
  `Worker wz-my9swbxy-1 started in pane w1:p2.`

## Resume note

The stub server did not produce a saved session file in the 5-second window, so a live resumed session was not probed.
The proof of a resume (`resumeEvidence`) stays unchanged.

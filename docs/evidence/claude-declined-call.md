# Hook events of a declined call in Claude Code

This document records the hook events of a Claude Code worker when a person declines a tool box. The probe belongs to issue 359.

## Environment and fixture

The probe ran on Windows with Claude Code `2.1.358`, Herdr `0.9.5`, and model `haiku`.
It used a throwaway Herdr server with isolated `APPDATA`, `LOCALAPPDATA`, `XDG_STATE_HOME`, and `HERDR_SOCKET_PATH` folders.
`herdr pane list` returned zero panes before the probe created a workspace.

The fixture repository held a `PreToolUse` hook for `Bash` in `.claude/settings.json`.
The hook script returned `permissionDecision: "ask"` with the reason `probe ask for Bash`.

## Scenario 1: Declining a Bash permission box

The worker ran `echo probe` with `Bash`.
The pane showed the permission box with row `1. Yes` and row `2. No`.
The probe sent key `2` to the pane.

Before the fix, the mod received these non-UI hook events in order after key `2`:

| Order | Hook event | Key fields | `agentId` |
|---|---|---|---|
| 1 | `session.state` | `status: "busy"` | `null` |
| 2 | `session.append` | `door: "tool-result"`, `origin: { kind: "tool", tool: "Bash" }`, `message.role: "user"`, `tool_result` with `tool_use_id: "toolu_01PdDpMB68pTzJvuS1pTdT6v"`, `is_error: true` | `null` |
| 3 | `session.append` | `door: "note"`, `origin: { kind: "engine" }`, `message.role: "user"`, text block `[Request interrupted by user for tool use]` | `null` |
| 4 | `turn.complete` | `turnId: "19cde158-df1d-4294-969f-4b5e3ce0376f"`, `reason: "answer"`, `isAborted: false`, `usage` present | `null` |
| 5 | `session.append` | `door: "queue"`, `origin: { kind: "engine" }`, `message.role: "user"` | `null` |
| 6 | `session.state` | `status: "idle"` | `null` |
| 7 | `session.measure` | `context`, `rateLimits`, `cost`, `promptCache`, `changed` | `null` |

The bridge received no `tool.call.settled` and no `tool.call.failed`.
Neither `classic.PostToolUseFailure`, `classic.PermissionDenied`, nor `session.stop` fired.
The owner kept `toolu_01PdDpMB68pTzJvuS1pTdT6v` in `openCalls` and `openApprovals`.
`wezterm_worker_steer` refused with:

```text
Could not send to worker wz-my9my26j-1: The worker has an open permission request. Answer it in the pane first.
```

The transcript held a `declined-call` record for the `Bash` call, followed by the error `tool_result` row and the interrupt note.

## Scenario 2: Dismissing an AskUserQuestion box

A second worker called `AskUserQuestion` with the question `Proceed?`.
The probe sent key `esc` to the pane.

Before the fix, the mod received the same hook event sequence in order after `esc`:

| Order | Hook event | Key fields | `agentId` |
|---|---|---|---|
| 1 | `session.state` | `status: "busy"` | `null` |
| 2 | `session.append` | `door: "tool-result"`, `origin: { kind: "tool", tool: "AskUserQuestion" }`, `message.role: "user"`, `tool_result` with `tool_use_id: "toolu_013HBTarkSV4VFSWukAicU2J"`, `is_error: true` | `null` |
| 3 | `session.append` | `door: "note"`, `origin: { kind: "engine" }`, `message.role: "user"`, text block `[Request interrupted by user for tool use]` | `null` |
| 4 | `turn.complete` | `turnId: "8b498e75-264e-4797-8b07-73a922927b24"`, `reason: "answer"`, `isAborted: false`, `usage` present | `null` |
| 5 | `session.append` | `door: "queue"`, `origin: { kind: "engine" }`, `message.role: "user"` | `null` |
| 6 | `session.state` | `status: "idle"` | `null` |
| 7 | `session.measure` | `context`, `rateLimits`, `cost`, `promptCache`, `changed` | `null` |

The bridge received no `tool.call.settled` and no `tool.call.failed`.
The owner kept `toolu_013HBTarkSV4VFSWukAicU2J` in `openCalls` and `openApprovals`.
`wezterm_worker_steer` refused with the same open-permission message.
The transcript held no `declined-call` record for `AskUserQuestion`, only the error `tool_result` row with `toolDenialKind: "user-rejected"` and `toolDenialBeforeRun: true`.

## Why the settlement observation did not arrive

A diagnostic probe logged `state.openCalls` and `state.pendingApprovals` inside `session.append` when `door` was `"tool-result"`.
Both maps were already empty when `session.append` ran, even though no `tool.call.settled` or `tool.call.failed` reached the bridge.

`[INFERENCE]` When a person declines a tool box, Claude Code resolves or rejects `next(e)` in `tool.call` after aborting that hook context. The `tool.call` handler deletes the call from `openCalls` and `pendingApprovals`, and its subsequent `$.http.fetch` inside `observe` throws on the aborted context and is caught silently.

## Verification after the fix

After the fix, the mod emitted `tool.call.settled` with `denied: true` and `isError: true` from `session.append` for both scenarios:

- Worker 1 (`Bash` declined with `2`): emitted `tool.call.settled` for `toolu_01KACmyVX54XTGvqmfVWcNGc`. `openCalls` and `openApprovals` were empty. `wezterm_worker_steer` succeeded with `Queued for worker wz-my9ncuxr-1 in pane w1:p2`.
- Worker 2 (`AskUserQuestion` dismissed with `esc`): emitted `tool.call.settled` for `toolu_01Aphg4E7eZnoLj1nd1Ph2BQ`. `openCalls` and `openApprovals` were empty. `wezterm_worker_steer` succeeded with `Queued for worker wz-my9ndewx-2 in pane w1:p3`.

## Limits of this probe

- The probe ran on Claude Code `2.1.358` on Windows. Another build can emit different hook fields.
- The probe tested main-loop calls (`agentId: null`). Subagent `agentId` isolation was verified in unit tests, not in a live subagent pane.
- The probe did not test a session where another plugin skipped `session.append`. That backstop path was verified in unit tests.

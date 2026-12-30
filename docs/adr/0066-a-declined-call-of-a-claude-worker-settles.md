# A declined call of a Claude worker settles

Status: accepted.

## Context

When a person declines a `Bash` permission box or dismisses an `AskUserQuestion` box in Claude Code, the bridge receives no `tool.call.settled` and no `tool.call.failed`.
See `docs/evidence/claude-declined-call.md`.

Without a settlement, the owner keeps the call in `openCalls`, in `openApprovals`, and in the `executions` ledger.
`steerNative` then refuses every follow-up instruction, and `claudeCompletionBlocker` blocks completion of the run.

## Decision

1. **Settle declined calls from `session.append` as the primary signal.**
   - In `extensions/claude-mod/hooks/events.js`, the `session.append` handler reads rows where `e.door === "tool-result"`.
   - For each `tool_result` block with `is_error === true` and a non-empty `tool_use_id`, the mod removes that call from `openCalls`, `pendingApprovals`, and `callAgents`.
   - The mod then posts `tool.call.settled` with that `callId` and `isError: true`. It adds `denied: true` only when the event proves the denial.
   - The signal names the exact `callId`, so it settles only that call.
   - The owner clears `openCalls` and `openApprovals`, adds `callId` to `resolvedApprovals`, and settles the `tool` row in `executions`.

2. **Add an agent-scoped turn-boundary backstop.**
   - Another plugin can skip the `session.append` hook of the mod.
   - Both the mod (`extensions/claude-mod/hooks/owner.js` and `events.js`) and the owner (`extensions/lib/claude-call-settlement.ts`, `claude-run-state.ts`, and `native-ledger.ts`) track `agentId` for each open call and open approval.
   - When `turn.complete` arrives or a new `turn.start` arrives for an agent, the mod clears open calls and pending approvals of that `agentId`.
   - On the same events, the owner clears open calls and open approvals of that `agentId`.
   - The owner adds each cleared approval to `resolvedApprovals` and settles open `tool` rows of that `agentId` in `executions`.
   - A duplicate `turn.start` with the same `turnId` does not trigger the backstop.

3. **Keep running subagents and background tasks open.**
   - The backstop compares the `agentId` of each call against the `agentId` of the turn (`null` on the main loop).
   - When the main turn ends, an open approval or open call of a running subagent stays open.
   - In `extensions/lib/native-ledger.ts`, both `tool.call.settled` and the turn-boundary backstop settle only rows with `kind === "tool"`.
   - A row with `kind === "background"` stays open until its own `background.settled` or `background.stopped` observation arrives.

## Limits

- If another plugin skips `session.append` and the turn never ends, a declined call stays open until the turn ends or a new turn starts.
- An approved tool that returns an error sends `tool.call.settled` with `isError: true` and no `denied` field from `session.append`, then again from `tool.call`. Both the owner state and the ledger treat duplicate settlements as idempotent.
- `state.snapshot` sends `callAgents` for every open call and pending approval. If an older snapshot names no agent for a call, the agent stays unknown and the turn-boundary backstop does not settle that call.

## Consequences

- Declining a permission box or dismissing `AskUserQuestion` no longer locks out `wezterm_worker_steer`.
- `claudeCompletionBlocker` returns `null` after a declined call, and the `permission_request` event resolves through `resolvedApprovals`.
- Open approvals of the current turn still refuse steers.
- Open approvals of a running subagent stay open when the main turn ends.

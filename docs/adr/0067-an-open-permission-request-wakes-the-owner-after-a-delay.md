# An open permission request wakes the owner after a delay

Status: accepted.

## Context

In 47 measured permission requests from Claude Code workers, 24 closed within 30 seconds.
Each open request created a `permission_request` event at once and started a turn in the main session.
Many wakes arrived after the request closed.

In the same runs, all 12 `dialog_stall` events came during an open permission request.
One dialog produced two wakes for the owner.

The wake text also added the same three action lines for every condition.
For `permission_request`, `permission_box`, and `dialog_stall`, the wake told the owner to call `wezterm_worker_steer`.
The steer tool refuses while a permission request is open, and `wezterm_worker_ack` only records the handling.

## Decision

1. **Wait 30 seconds before `permission_request`.**
   - Keep the start time and detail of each open approval in the Claude run state.
   - Set the start time once for each call, and keep that start time across a run snapshot.
   - Remove the start time and detail when the approval leaves `openApprovals`.
   - Use a constant of 30 000 milliseconds (`APPROVAL_WAKE_DELAY_MS`), not a config key.
   - Decide whether to create the event with a pure function of the start time and the clock.
   - Create `permission_request` only when the request stays open for 30 seconds or more.

2. **Block `dialog_stall` while a Claude permission request is open.**
   - `checkDialogStall` returns early when `state.openApprovals.size > 0`.
   - A dialog without an open permission request still creates `dialog_stall`.

3. **Include the tool detail in the event payload.**
   - The Claude mod sends the first question of an `AskUserQuestion` call with at most 500 characters.
   - The `permission_request` payload holds the tool name and the command or the question.
   - Cut each command or question to 500 characters and mark cut text with `...`.

4. **Write condition-specific action lines in `formatWake`.**
   - Move `formatWake` and its helpers into `extensions/lib/wake-text.ts`.
   - For `AskUserQuestion`, tell the owner: `A person must answer in pane <id>. Do not steer.`
   - For a `Bash` request on Herdr, tell the owner to read the box with `wezterm_worker_peek` first because a hook can change the command.
   - Name `wezterm_worker_answer_permission` or a person in `pane <id>` for that `Bash` request.
   - For another tool or for WezTerm, tell the owner that only a person can answer in the pane.
   - For `permission_box` of an Antigravity CLI worker, name `wezterm_worker_answer_permission` and omit `wezterm_worker_steer`.
   - For `dialog_stall`, tell the owner that a person must answer in the pane and omit `wezterm_worker_steer`.
   - Every wake for an open request states that `wezterm_worker_ack` records the handling and does not answer the box.
   - Conditions with no special rule keep the default action lines.

## Consequences

- Short permission requests that close within 30 seconds create no event and no wake.
- An open permission request creates at most one event and makes no second `dialog_stall`.
- The owner sees the tool name, the command or question, the pane id, and valid action lines without `wezterm_worker_steer`.
- Old events without the new payload fields still give valid wake text.

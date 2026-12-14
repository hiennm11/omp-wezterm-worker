# The states of Herdr at a dialog

This document records what Herdr reports as the state of a worker that waits
at a dialog. The run belongs to the design of the rule that monitors a
blocked worker.

The run used a throwaway Herdr session named `dialog-cap`. The socket of the
session was
`C:\Users\Admin\AppData\Roaming\herdr\sessions\dialog-cap\herdr.sock`. No
command of the run touched the session of the user.

The run never answered a dialog. The run never sent a key or a text into a
pane that showed a dialog.

## The method

The run created a workspace with `herdr --session dialog-cap workspace create`
and started one agent per pane with `herdr --session dialog-cap agent start
<name> --kind <kind> --pane <pane id>`. The run sent the prompt with
`herdr --session dialog-cap agent prompt <name> "<one line>"`.

The run read the state with `herdr --session dialog-cap agent get <name>`. The
run read the text of the pane with `herdr --session dialog-cap pane read <pane
id> --source recent-unwrapped --lines 40`. The run read the reason with
`herdr --session dialog-cap agent explain <name> --format json`.

The name of the question tool of OMP is `ask`. The command `omp --help` lists
it under the heading "Built-in Tools".

The run closed every pane that it created with `herdr --session dialog-cap pane
close <pane id>`.

## The cases

| Case | Backend | The states in order, with the seconds | blocked appears |
| --- | --- | --- | --- |
| 0, baseline | OMP | idle 0s, working 1s, working 2s, working 3s, working 4s, idle 5s, idle 6s, idle 7s, idle 8s, idle 9s, idle 10s, idle 11s, idle 12s, idle 13s, idle 14s, idle 15s, idle 16s, idle 17s, idle 18s, idle 19s, idle 20s, idle 21s, idle 22s, idle 23s, idle 24s | no |
| A, question box of OMP | OMP | idle 0s, working 3s, working 5s, blocked 7s, blocked 9s, blocked 11s, blocked 13s, blocked 15s, blocked 17s | yes |
| D, free text of OMP | OMP | idle 0s, idle 3s, working 5s, blocked 7s, blocked 9s, blocked 11s, blocked 13s, blocked 15s, blocked 18s | yes |
| B, trust dialog of Claude Code | Claude Code | blocked 0s, blocked 2s, blocked 4s, blocked 6s, blocked 8s, blocked 11s | yes |
| C, question box of Claude Code | Claude Code | idle 0s, blocked 2s, blocked 4s, blocked 7s, blocked 9s, blocked 11s, blocked 13s | yes |

The seconds of the table are the seconds since the start of the sampling loop
of the case. The loop of case 0 read the state every second. The loop of the
other cases read the state every two to three seconds.

## The pane text of the cases

### Case 0, baseline

The pane showed the reply and the status line of OMP. The command
`herdr --session dialog-cap pane read w1:p1 --source recent-unwrapped --lines
40` produced the text.

```
 Reply with the word OK.


 OK

 10.0s · 18K tok · <$0.01 this turn

 2026-12-14 14:37:39  Δ 10.0s  ⤵ 18K  ⤴ 3  💾 640  ⏱ 8.5s  ⚡ 0.4/s

 π > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────────┃────────────────1M─
╰─
```

### Case A, question box of OMP

The pane showed the box of the question tool of OMP. The command
`herdr --session dialog-cap pane read w1:p1 --source recent-unwrapped --lines
40` produced the text.

```
╭─ Ask ───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ Color                                                                                                               │
│ ❯ ◉ Red                                                                                                             │
│   ○ Blue                                                                                                            │
│   ○ Other: type your own                                                                                            │
│                                                                                                                     │
│   Submit                                                                                                            │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯

  ⎋ Asking color choice
 ❓ 15s > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────┃───────────────1M─
╰─
```

### Case D, free text of OMP

The pane showed the box of the question tool of OMP. The box holds a text
field and no alternative. The command `herdr --session dialog-cap pane read
w2:p2 --source recent-unwrapped --lines 40` produced the text.

```
╭─ Ask ───────────────────────────────────────────────────────────────────────────────────────────────────────────────╮
│ What is your first name?                                                                                            │
│ ❯ First name *                                                                                                      │
│   │                                                                                                                 │
│                                                                                                                     │
│   Submit                                                                                                            │
╰─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────╯

  ⎋ Asking for first name
 ❓ 14s > ⟳ ◔ MiniMax M3.1 Flash > 🗑 dialog-cap-scratch > $0.00 ▶─2%────────────────────────────────┃───────────────1M─
╰─
```

### Case B, trust dialog of Claude Code

The pane showed the trust dialog of Claude Code. The command
`herdr --session dialog-cap pane read w2:pB --source recent-unwrapped --lines
40` produced the text.

```
───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
 Accessing workspace:

 C:\Users\Admin\AppData\Local\Temp\dialog-cap-scratch\trustdir6

 Quick safety check: Is this a project you created or one you trust? (Like your own code, a well-known open source
 project, or work from your team). If not, take a moment to review what's in this folder first.

 Claude Code'll be able to read, edit, and execute files here.

 Trusting this folder loads .mcp.json here or above (MCP servers).
 Security guide

 This folder is part of the repository at:
 C:/
 This repository holds your home folder. Saying yes trusts every folder in it, including anything added later, but not
 other repositories. This repository's settings can run commands.

 ❯ No, exit
   Yes, I trust this folder and its repository

 enter to confirm · esc to cancel
```

### Case C, question box of Claude Code

The pane showed the box of the question tool of Claude Code. The command
`herdr --session dialog-cap pane read w2:p6 --source recent-unwrapped --lines
40` produced the text.

```
───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
  Ask · Color

  Which do you choose: red or blue?
  ❯ 1. Red
       Choose red
    2. Blue
       Choose blue
    3. Type something else

  ↑/↓ to navigate · enter to select · esc to cancel
```

## The reason in the reply of explain

The reply of `herdr --session dialog-cap agent explain <name> --format json`
holds the field `matched_rule`. The field names the rule that gives the state
and the region of the screen that the rule read. The reply of case B and the
reply of case C name the rule `live_blocked_form`. The field
`visible_blocker` holds the value `true` in both replies.

```
{"agent":"claude","cached_remote_version":"2026.10.11.1","evaluated_rules":[{"evidence":{"all_count":0,"any_count":0,"contains":[],"line_regex":[],"not_count":0,"regex":["^[\\x{2800}-\\x{28FF}\\x{25D0}-\\x{25D3}] "],"region_bytes":6,"region_preview":"claude"},"id":"osc_title_working","matched":false,"priority":1100,"region":"osc_title","state":"working"}],"fallback_reason":null,"local_override_shadowing_remote":false,"manifest_source":"remote:C:\\Users\\Admin\\AppData\\Local\\herdr\\agent-detection\\remote\\claude.toml","manifest_version":"2026.10.11.1","matched_rule":{"id":"live_blocked_form","priority":980,"region":"after_last_horizontal_rule","state":"blocked"},"remote_update_error":null,"remote_update_status":"current","screen_detection_skipped":false,"skip_state_update":false,"skipped_update_reason":null,"state":"blocked","visible_blocker":true,"visible_idle":false,"visible_working":false,"warning":null}
```

The reply of the cases of OMP holds no rule. The field `matched_rule` holds the
value `null`. The field `screen_detection_skip_reason` holds the value
`full_lifecycle_hook_authority` and the field `screen_detection_skipped` holds
the value `true`. The reply of case A and the reply of case D hold the state
`blocked`.

```
{"agent":"omp","cached_remote_version":null,"evaluated_rules":[],"fallback_reason":null,"local_override_shadowing_remote":false,"manifest_source":null,"manifest_version":null,"matched_rule":null,"remote_update_error":null,"remote_update_status":null,"screen_detection_skip_reason":"full_lifecycle_hook_authority","screen_detection_skipped":true,"skip_state_update":false,"skipped_update_reason":null,"state":"blocked","visible_blocker":false,"visible_idle":false,"visible_working":false,"warning":null}
```

The reply of case 0 holds the state `idle`.

```
{"agent":"omp","cached_remote_version":null,"evaluated_rules":[],"fallback_reason":null,"local_override_shadowing_remote":false,"manifest_source":null,"manifest_version":null,"matched_rule":null,"remote_update_error":null,"remote_update_status":null,"screen_detection_skip_reason":"full_lifecycle_hook_authority","screen_detection_skipped":true,"skip_state_update":false,"skipped_update_reason":null,"state":"idle","visible_blocker":false,"visible_idle":false,"visible_working":false,"warning":null}
```

[INFERENCE] The state `blocked` of OMP comes from the lifecycle hook of the
agent. The field `screen_detection_skip_reason` holds the value
`full_lifecycle_hook_authority`. No command output of the run proves this
relation.

## Not measured

- The agy backend on WezTerm. The task named this case as a case to skip.
- The trust dialog of Claude Code with the default configuration of the user.
  The run started Claude Code in an empty folder of the temporary directory
  of the machine. The pane showed the prompt of the user and the state
  `idle`. The run started Claude Code again with the argument
  `--permission-mode default`. The pane showed a box that names four MCP
  servers and the state `idle`. The run started Claude Code again with the
  argument `--strict-mcp-config`. The pane showed the prompt of the user and
  the state `idle`. The trust dialog showed only after the run gave the agent
  a new folder for the configuration of Claude Code. The case B row of the
  table holds the run with the new folder of the configuration.

[INFERENCE] The trust dialog of Claude Code did not show at first because the
file `~/.claude.json` holds the field `hasTrustDialogAccepted` for the
directories of the user. No command output of the run proves this relation.

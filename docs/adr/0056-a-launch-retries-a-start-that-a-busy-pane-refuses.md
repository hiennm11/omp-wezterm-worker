# A launch retries a start that a busy pane refuses

Status: accepted on 2026-12-17.

## Context

The command `herdr agent start` refuses to start a program in a pane whose
shell is not ready. The refusal has the code `agent_pane_busy` and the
message `agent target pane ... is not an available shell`. The exit code is 1.

A pane that just opened holds its shell a moment later. The shell of a new
pane runs its first prompt after the pane exists, and the extension starts
the worker at once. So the first start of a worker can meet a pane that is
not ready yet.

The launch in `extensions/lib/pane-launch.ts` called the command once. It
never tried again. The launch failed, and it closed the pane that it had
opened.

The failure broke `tests/mixed-backends.integration.test.ts` in about 3 of 8
runs on this machine. The failure was in the launch, not in the worker. The
worker never started.

## The evidence that a retry is safe

Herdr refuses a busy pane before it sends any byte to that pane. The refusal
starts no program. The source of Herdr shows the order of the checks in
`src/app/agents.rs`:

- The check of the agent name comes first.
- The check of the kind comes next.
- The check of the arguments comes next.
- The check of the target pane comes next.
- The check of the pane state comes next. The pane is busy when the terminal
  holds an agent, when the terminal holds a managed agent, or when the
  terminal holds no available shell. Each check returns `TargetBusy`.
- Only after every check passes does Herdr write to the terminal. The write
  sends the command of the agent to the shell of the pane.

So the code `agent_pane_busy` means that Herdr started no program. A retry
after that code starts the first program. A retry cannot create a second
worker.

A retry of another code is not safe. The code `agent_not_ready` means that
the program started and that the detection did not report it as ready. A
retry of that code would start a second program.

## The decision

The launch retries a start that Herdr refused with the code `agent_pane_busy`.

The wait between two starts is 250 ms. The total wait is 10 seconds, so the
launch makes at most 40 starts. The bound ends the wait. The launch then
returns the text of the first refusal, unchanged.

The launch retries no other code. Another refusal ends the launch at once,
because that refusal names a real problem.

The bound is a parameter of the runtime. The runtime holds it in the field
`agentStartBound`, next to the field `deliveryBound`. A test sets the field
and waits for no real second.

## Consequences

A launch that meets a pane that is not ready waits for the shell of that
pane. The worker starts, and the launch reports it as running.

A launch of a pane that holds no shell at all waits 10 seconds and fails with
the text of the refusal. The pane closes, because a launch that fails closes
the pane that it opened.

## Consequences for the tests

The test `tests/agent-start.test.ts` uses the real path of the launch with a
fake of Herdr. It covers three cases: a busy pane that becomes ready, a
refusal of another kind, and a busy pane that stays busy.

The fake of Herdr in `tests/herdr-fake.ts` answers the start of the agent at
once. The test of the retry uses its own fake, because the fake of the CLI
must model the shell of a pane, and the test needs the count of the starts.

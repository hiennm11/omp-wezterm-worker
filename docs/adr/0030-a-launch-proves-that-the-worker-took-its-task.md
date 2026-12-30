# A launch proves that the worker took its task

Status: accepted. The owner chose this design on 2026-11-11. The amendment of 2026-11-27 keeps the decision and changes the proof of a resume. The amendment of 2026-12-25 keeps the decision and keeps the last screen of a failed launch. The amendment of 2026-12-30 adds a delivery hook signal for OMP spawns.

## Context

Issue 180 reported a spawn that returned "started" while the task stayed in
the composer of the pane. The task was 7 KB and 166 lines. The worker
produced no turn for 3 minutes. A person pressed Enter in the pane, and the
worker started at once.

The cause sits in the Herdr launch. `launchProgram` sends the task with
`herdr agent prompt` right after `herdr agent start` returns. There is no
wait for the OMP TUI to accept the input.

The OMP TUI renders a long multi-line text as a pasted block. The trailing
Enter of the agent prompt does not submit that block. The worker never
starts, and the tool has no evidence for its success message.

The WezTerm launch keeps its behaviour. It puts the task in the argv, so the
program takes it as one instruction. It needs no Enter key.

## The decision

A launch proves that the worker took its task before it reports a running
worker.

### The evidence

The evidence of a spawn is one of two facts. The launch checks them in this
order:

- a session file in the session directory of the worker that the send
  created
- a transcript that grew past the size that it had before the send

The size before the send is the baseline. A resume shares its session
directory with the run that it resumes, so the old transcript proves nothing
about the delivery of the new task. The evidence of a resume is the text of
its message. The amendment of 2026-11-27 states that rule.

### The wait

The launch polls the evidence every 1000 ms, at most 30 times. The poll
interval and the attempt count are a parameter of the runtime, so a test
needs no pane and no long wait.

### The Enter

When the evidence stays absent, the launch sends one key press: `herdr pane
send-keys <pane> enter`. The launch never sends the task text again. The
Enter submits the pasted block of the composer, so it is not a second
instruction. A second copy of the text would become a second instruction.

The launch then polls the evidence again with the same bound. When the
evidence is still absent, the launch fails. It closes the pane that this
launch opened and it sets the pane id of the job to null. A pane of the user
stays untouched.

### The pure check

The check of the evidence is a pure function of the session directory and of
the clock. It sits in `extensions/lib/launch-delivery.ts`. A test calls it
directly, with no pane and no process.

## Consequences

A launch without the evidence fails. The tool never reports a running worker
that never received its task. The reply of a failed launch names the reason.

A spawn of a worker whose OMP process is slow now takes longer than before.
The launch waits up to 30 s for the evidence. It sends one Enter key after
that wait. The wait ends as soon as the evidence appears.

The Claude Code backend on Herdr also sends its task with the agent prompt,
and it proves the delivery with the submit that its mod reports to the
bridge. See ADR 0033. On WezTerm the task stays in the argv of the program.

## Consequences for the tests

The fake of the Herdr CLI models the delivery. It writes a transcript into
the session directory of the worker. It writes it when the agent prompt
arrives, when the Enter key arrives, or never. The tests of the launch read
the key presses and the prompts of the fake. They see that the launch sends
the task exactly one time.

The fake of a resume appends to the transcript of the source run. It appends
only the entry of the memory plugin, or it records the message as a user
message. The tests of a resume see the two results of issue 249.

The limit of the wait is a parameter of the runtime. A test sets a short
value, so the tests of the launch do not sleep for 60 seconds.

## Amendment of 2026-11-27

Issue 249 reported a resume of an OMP worker that never delivered its
message.

The evidence of the issue shows the defect. The `draft.txt` file of the
resumed run holds the exact resume message, so OMP wrote the text when the
pane closed. The text was never submitted. The transcript holds the resume
message zero times as a user message. The `deliveryEvidence` function
compares file sizes only, so the `memory-bootstrap` entry that the
`memory-port` plugin writes at `session_start` counted as the proof. The
launch reported success while the message stayed in the composer.

The cause of the composer that did not submit the text is unproven. The log
of Herdr holds no readiness state, so the log cannot show it.

The amendment changes the proof of a resume. The proof of a resume is the
text of the message. The proof is true only when the transcript records a
user message whose trimmed text equals the trimmed resume message, and the
baseline did not hold that message. The comparison of the messages is the
one that `steerWorker` uses, so the comparison lives in a shared module of
`extensions/lib/`.

The proof of a spawn is unchanged. A spawn keeps the size proof, because a
spawn creates its own session directory.

The wait, the one Enter and the failure path stay as they are. The launch
never sends the text again. A resume whose proof stays absent after the
Enter fails, and the launch closes the pane that it opened.

## Amendment of 2026-12-25

Issue 240 reported a launch that failed without a trace of its cause. The
launch closes the pane when the proof of the delivery stays absent. The screen
of the pane goes with it.

The launch now reads the last 200 lines of the pane before it closes the pane.
It does so on Herdr and on WezTerm. It writes the text to the file
`launch-screen.txt` in the session directory of the worker. The error of the
launch names that file.

The screen is in a file and not in the error text. The Claude Code backend and
the Antigravity CLI backend search the error text for the marks of a startup
block. Those marks are `agent_not_ready` and `does not accept an instruction
yet`. A screen can hold such a text. A screen in the error would then turn a
failed delivery into a startup block, and the pane would stay open. A screen of
200 lines also makes the reply of the tool hard to read.

A failed read, an empty screen or a failed write does not change the result of
the launch. The launch closes the pane and returns its error without the name
of a file. The wait, the one Enter and the number of prompts stay as they are.

## Amendment of 2026-12-30

Issue 240 showed healthy OMP `19.9.0` workers closed by the launch after about 60 seconds.
OMP creates a new session file only when the first model answer arrives, so a slow first answer leaves `sessionEvidence` with no file.

The launch now writes a self-contained ESM hook `.wezterm-worker-delivery-hook.mjs` into the session directory of each OMP spawn and passes it with a second `--hook` flag.
See `docs/evidence/omp-delivery-signal.md`.

When OMP fires `before_agent_start`, the hook replaces `\r\n` with `\n`, trims the prompt, and appends the SHA-256 hex digest to `.wezterm-worker-delivery-marker.txt`.
The extension uses the same `\r\n` to `\n` normalization because OMP turns CRLF line breaks into LF before `before_agent_start`.
The marker holds only the hash, never the task text.
Appending one hash per line keeps the task hash even if a subagent runs in the same process.
The hook catches every error and returns `undefined`, so a hook fault never stops a prompt or a tool call.

`sessionEvidence` accepts a fresh matching hash in that marker file as proof of delivery.
The transcript size proof stays as a second proof.
The wait, the one Enter, the failure path, and the resume proof stay unchanged.

### Steer confirmation amendment (2026-12-30)

Because a launch now returns before OMP creates a transcript, a steer sent before the first model answer cannot rely on the transcript alone.
The delivery hook also listens on `input` and appends `input:<sha256>` after `\r\n` to `\n` normalization and outer-space removal.
`steerWorker` takes the marker line count before the send and confirms the steer when a new `input:<sha256>` or `<sha256>` line appears, or when the transcript records the message.
The single send stays unchanged.
`deliveryMarkerMatches` accepts only plain `<sha256>` lines, so `input` never proves a spawn.
A worker started without the hook still confirms steers through the transcript.

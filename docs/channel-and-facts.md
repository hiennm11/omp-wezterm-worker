# The worker channel

This file holds the channel of the main session and the facts of that session.

The main session and one worker share a worker channel. A channel note is a
short piece of free text, and it changes no state of the task. A note never
steers a worker, and the extension never wakes the main session for a note.

Each side writes its own file in the session directory of the worker, next to
the report file. The main session writes
`.wezterm-worker-channel-main.jsonl`, and the worker writes
`.wezterm-worker-channel-worker.jsonl`. A resume of the task shares the
session directory, so the channel survives a resume. The cleanup of a worker
removes the session directory, so it removes the channel too.

The worker writes a note with `wezterm_worker_note_to_main`. It reads the
notes of the main session with `wezterm_worker_notes_from_main`. The worker
reads the channel at the start of each instruction cycle and before it
reports `completed`.

The main session writes a note with `wezterm_worker_note_to_worker`. It reads
the notes of the worker with `wezterm_worker_notes_from_worker`. A read is
stateless. The caller passes the number of the last note that it read, and the
reply names the highest number of the channel. A note holds 4000 characters at
most, and an empty note is refused.

The delivery of a finished worker carries the 10 newest worker notes. One
line names the older notes and the tool that reads them. The status tool shows
one count line per worker, for example `notes: 3 from worker, 1 to worker`. It
shows no note text.

A Claude Code worker has a channel. Its mod reads the channel through the
bridge of the run, and it writes a note through the same bridge. A note of
the main session reaches that worker as its next prompt, with the label
`Note from the main session:`. The note reaches the worker one time, and the
mod records the id of the note, so a restart never submits it again. A note
that arrives while a permission request is open waits. The turn of a note is
not an instruction cycle, so the note changes no state of the task. The main
session uses the same four tools for every backend. See ADR 0024.

## The store of the facts

The main session controls a store of facts. A fact has a key, a text, a
writer, a time and a state. The text holds 4000 characters at most. A new
fact with an existing key replaces the older fact, and the replaced line
stays in the file.

The worker proposes a fact with `wezterm_worker_propose_fact`. The proposal
waits in the file `.wezterm-worker-facts-proposed.jsonl` of the session
directory of the worker. Only the worker writes that file. A proposed fact
changes nothing for another worker.

The main session manages the store with `wezterm_worker_facts`. The action
`list` shows the promoted facts. The action `set` writes a fact that the main
session names itself. The action `promote` copies a proposed fact of one
worker. The action `retract` withdraws a promoted fact. The promoted facts
live in the file `facts/<session id>.jsonl` of the state directory. Only the
main session writes that file, and the extension never removes it. A session
without an identity refuses to write.

A retraction is a new line in the same file. The line of the fact stays, and
a reader ignores a retracted key. A worker that already started keeps its
snapshot. The reply of a retraction names this limit.

A Claude Code worker proposes a fact through the bridge of its run. Its mod
never reads a fact file. The mod asks the bridge, and the bridge writes the
file. See ADR 0037.

## The snapshot of the facts

The spawn parameter `facts` gives a worker the promoted facts of the main
session. The parameter holds a list of fact keys. The spawn reads the keys
once and writes their texts into the file
`.wezterm-worker-facts-snapshot.md` of the session directory of the worker.
The bootstrap prompt of the worker holds the snapshot, so both backends give
the worker the same facts.

The spawn refuses the whole call before any pane opens when the session has
no identity, when a key does not exist, when a key is retracted, or when the
texts hold more than 16000 characters. The reply names the key or the size.
The spawn never skips a key and never cuts a text.

The snapshot never changes. A fact that the main session retracts later does
not reach a worker that already started. A resume finds the snapshot file in
the session directory of its source run, so a resume keeps it. A spawn
without the parameter behaves as before. See ADR 0037.
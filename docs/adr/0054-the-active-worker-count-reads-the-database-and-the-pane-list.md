# The active worker count reads the database and the pane list

Each OMP tab runs in its own process and keeps its own map of runs in memory.
A process loads the active runs of the database one time at start and does not
refresh them. A stale copy of a finished worker in another tab then blocks new
launches. A released run whose pane is gone also stays in the count after a
restart.

The extension counts active workers from the database and the pane list at each
launch:

- `loadActiveRuns` reads only rows with the status `running` or `queued` from
  the database. It applies the same pane and backend filters as `loadRuns` and
  never scans finished history.
- `countActiveWorkers` is a pure function of the local runs, the database rows,
  and the pane states. It takes the union by worker id.
- A local finished status is final and never counts. A local active run without
  a pane id counts as a launch in progress. A local active run with a database
  row takes the status of the database column. A local active run without a row
  counts. A database active run from another tab counts.
- After that, the extension checks the pane state of each counted run that has
  a pane id. A pane state of `gone` removes the run from the count. The states
  `present` and `unknown` keep it, so an unreadable pane list never frees a
  slot.
- When `maxActiveWorkers` is `0`, `admitLaunch` does not read the database and
  does not read the pane list.
- A refusal for `maxActiveWorkers` names the ids of the counted workers.

The result is that `maxActiveWorkers` now covers every tab and every session
that uses the same state directory. One tab cannot pass the limit by ignoring
the live workers of another tab.

ADR 0064 (`docs/adr/0064-a-launch-reserves-its-slot-in-the-database.md`) adds
database slot reservations so parallel launches cannot take the same free slot.

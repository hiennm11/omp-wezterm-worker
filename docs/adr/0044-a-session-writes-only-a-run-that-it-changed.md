# A session writes only a run that it changed

Status: accepted. The owner approved this design on 2026-12-06.

## Context

A session can overwrite a finished run in `lifecycle.db` with its stale in-memory copy. A manual repair of the database does not last after a later write from the owner session.

Measured on 2026-12-06:

- The owner changed four runs from `failed` to `completed` in `lifecycle.db`.
- A later write from the owner session (`01a22cdd`, process 65660) put `failed` and the old `error` back.
- That process loaded the four runs as `failed` at start (`extensions/wezterm-worker.ts`).

Cause in the code:

- The extension loads every finished run into `rt.jobs` at startup.
- `rt.persist()` calls `persistRuns` (`extensions/lib/runs.ts`). That call previously wrote every run in `rt.jobs`, even runs that this session never changed.
- The `ON CONFLICT ... WHERE NOT (...)` clause in `extensions/lib/runs.ts` blocks only the revival of a finished run into `queued` or `running`. It does not block a stale `failed` copy from overwriting a newer `completed` row.
- `controlRefusal` blocks another session. The owner session passes that check and writes its stale copy.

## The decision

This ADR extends the finished-run rule in `extensions/lib/runs.ts`.

A session must write a run row only when it changed that run since its last load or write.

- A finished run that this session never changed stays as the database holds it.
- A change of this session to a finished run still reaches the database, for example `paneClosed`, `worktreeDirty`, worktree cleanup, or a late `result`.
- A running run writes its progress whenever this session changes its fields and calls `persist()`.
- The schema of the database, the tool names, and the tool schemas do not change.

### Implementation

Each `WorkerRuntime` keeps a `WeakMap<Job, string>` of serialized run payloads (`RunSnapshots`).

- `loadRuns` keeps `JSON.stringify(job)` for every run that it loads from the database.
- `persistRuns` creates `JSON.stringify(job)` for each run. It calls the pure function `isRunDirty` to compare that text with the last saved text.
- `persistRuns` skips each unchanged run before it opens a write transaction.
- After the transaction commits, `persistRuns` updates the saved text for every run that wrote a row.
- When `openDb` opens another database file or `closeDb` closes the handle, the runtime resets the snapshot map.

This design keeps shared state inside `WorkerRuntime` and adds no module-level variable. It also catches changes inside nested objects without manual dirty flags in every caller.

## Consequences

An external repair of a finished run in `lifecycle.db` lasts through later `persist()` calls from an active owner session that did not touch that run. Unchanged runs also avoid extra SQLite writes.

### Risk of a late write

This rule finds changes per run inside one session. It does not merge columns with an external database edit.

Suppose an external repair edits a finished run while the owner session still holds its stale copy. The owner session can later change a field on that run, such as `paneClosed`, `worktreeDirty`, or worktree removal. That late write writes the whole in-memory row and can put the earlier status or error back.

The rule postpones that stale overwrite until a local change happens on the same run. It does not prevent a conflict when two writers edit the same finished row. Also, an external tool can remove a row while this session still holds the matching snapshot. This session does not write that row again unless it changes the run.

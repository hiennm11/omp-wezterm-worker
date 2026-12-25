# Transcript poll cost

This record measures one poll of both monitor timers before and after issue 340.

## Method

A synthetic JSONL transcript was written in a temporary folder. The script did not read a real transcript.

- File size: 10 500 291 bytes (10.5 MB)
- Line count: 22 540 lines (1 session header and 7 513 user, assistant and toolResult triples)
- Runtime: `createRuntime` with a temporary `stateDir` and a stubbed `TimerHost` that captures `tick` and `reportTick` from `monitorJob`
- Warm-up: 1 poll of both timers before timing to populate SQLite rows and the cache
- Unchanged measurement: 5 consecutive calls to `tick(); reportTick();` with no file change
- Changed measurement: 5 consecutive runs that append 1 assistant JSONL line before calling `tick(); reportTick();`

## Results

| Scenario | Before median (ms) | After median (ms) | Change |
|---|---:|---:|---:|
| Unchanged file (5 runs) | 306.33 | 69.66 | -77.3% |
| Changed file (5 runs) | 330.17 | 203.85 | -38.3% |

### Raw runs (ms)

- Before unchanged: `450.35`, `306.33`, `294.61`, `301.93`, `306.58`
- Before changed: `335.40`, `330.17`, `342.46`, `316.12`, `307.59`
- After unchanged: `87.92`, `100.97`, `60.72`, `69.66`, `67.30`
- After changed: `233.56`, `212.65`, `202.20`, `203.85`, `193.98`

## Interpretation

- On an unchanged file, both timers hit the `(size, mtimeMs)` cache and skip the file read and JSON parse. The remaining ~70 ms comes from `syncExecutions` checking the 7 513 execution rows in SQLite.
- On a changed file, the first timer reads and parses the transcript once into both `SessionSummary` and `CallLedger`. The second timer hits the cache and skips the second read and parse.

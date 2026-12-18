# Discoverable Tool Spike (Issue 319)

This spike measures the prompt size change when six rare owner tools use `loadMode: "discoverable"`.

## Environment

- OMP version: `omp/19.8.1`
- Branch files changed:
  - `extensions/worker-tools/peek.ts`
  - `extensions/worker-tools/release.ts`
  - `extensions/worker-tools/takeover.ts`
  - `extensions/worker-tools/resolve.ts`
  - `extensions/worker-tools/prune.ts`
  - `extensions/worker-tools/cleanup.ts`
- Unchanged control tool: `wezterm_worker_cancel` stays `loadMode: "essential"` in `extensions/worker-tools/cancel.ts` (line 35).

## Method

We created a temporary config directory inside the worktree and set `PI_CONFIG_DIR` to its relative path from the home directory. That config directory held `agent/settings.json` with `extensions` pointing to this worktree's `extensions/wezterm-worker.ts`. This isolated the test from the installed user plugin.

For each state (before and after), we ran two OMP commands:

1. `omp render-system --no-project --no-skills --no-rules` to capture the system prompt.
2. `omp render-system --no-project --no-skills --no-rules --tool-prompts` to capture all top-level tool descriptions and JSON schemas.

We joined both outputs to measure the total prompt text that every turn sends. We counted bytes with PowerShell and counted tokens with `omp toks`.

## Measurements

### System prompt only (`omp render-system`)

| Metric | Before (`essential`) | After (`discoverable`) | Change |
| --- | ---: | ---: | ---: |
| Bytes | 18,044 | 19,282 | +1,238 |
| Chars | 17,972 | 19,188 | +1,216 |
| Lines | 190 | 196 | +6 |
| `o200k_base` tokens | 4,355 | 4,621 | +266 |
| `claude-v3` tokens | 4,953 | 5,228 | +275 |
| `claude-v47` tokens | 6,760 | 7,133 | +373 |

The system prompt gets 6 more lines because the host adds one summary line for each discoverable tool under `# Tool Commands`.

### Top-level tool prompts only (`omp render-system --tool-prompts`)

| Metric | Before (`essential`) | After (`discoverable`) | Change |
| --- | ---: | ---: | ---: |
| Bytes | 46,138 | 41,590 | -4,548 |
| Chars | 46,068 | 41,520 | -4,548 |
| Lines | 1,079 | 943 | -136 |
| `o200k_base` tokens | 12,026 | 10,968 | -1,058 |
| `claude-v3` tokens | 13,686 | 12,477 | -1,209 |
| `claude-v47` tokens | 17,246 | 15,740 | -1,506 |

### Combined total (system prompt plus tool prompts)

| Metric | Before (`essential`) | After (`discoverable`) | Net saving |
| --- | ---: | ---: | ---: |
| Bytes | 64,185 | 60,875 | -3,310 (-5.2%) |
| Chars | 64,043 | 60,711 | -3,332 (-5.2%) |
| Lines | 1,271 | 1,141 | -130 (-10.2%) |
| `o200k_base` tokens | 16,382 | 15,590 | -792 (-4.8%) |
| `claude-v3` tokens | 18,640 | 17,706 | -934 (-5.0%) |
| `claude-v47` tokens | 24,007 | 22,874 | -1,133 (-4.7%) |

## Does the host mount `pi.registerTool` tools as bash commands?

Yes. OMP `19.8.1` mounts a tool that an extension registers with `pi.registerTool` and `loadMode: "discoverable"` as a bash command.

Evidence:

1. Before the change, `omp render-system --tool-prompts` listed all 17 `wezterm_*` tools as top-level tools. None of them appeared under `# Tool Commands`.
2. After the change, `omp render-system --tool-prompts` listed 11 `wezterm_*` tools. The six discoverable tools disappeared from the top-level tool prompts, while `wezterm_worker_cancel` remained top-level.
3. After the change, `omp render-system` listed all six tools under `# Tool Commands` -> `## More commands (help on demand)`:
   - `wezterm_worker_cleanup`
   - `wezterm_worker_peek`
   - `wezterm_worker_prune`
   - `wezterm_worker_release`
   - `wezterm_worker_resolve`
   - `wezterm_worker_takeover`
4. The `# Tool Commands` header states that those commands run inside `bash` as `<tool-name> <positional> [--flag value]` and support `<tool-name> --help`.
5. This matches `omp://custom-tools.md` (lines 171-175).

## Registration test result

Command: `node --test --test-concurrency=1 --import ./tests/temp-root.ts tests/registration.test.ts` (with `OMP_WORKER_SESSION_DIR` and `PI_SESSION_FILE` unset).

Result: **PASS** (2 of 2 tests passed, 0 failed).

More checks on the worktree:

- `npm run lint`: PASS (522 files checked, no issues).
- `npm run typecheck`: PASS.
- `tests/architecture.test.ts`: PASS (8 of 8 tests passed).

## Measurements not made

- Live model invocation of `wezterm_worker_cancel` and a discoverable tool through `bash` in an interactive OMP session: not made. This spike did not start a live LLM session.

## Decision

The owner closed issue 319. No tool changes its loading mode.

- The change cuts 792 tokens of 16382 on each turn. This is 4.8 percent.
- The system prompt gets 266 more tokens, because the host lists each discoverable tool under `# Tool Commands`.
- The result cut of issue 317 removes more tokens in one finished worker.
- The risk is not measured. The orchestrator must find `wezterm_worker_release`, `wezterm_worker_takeover`, and `wezterm_worker_resolve` through `bash` while it handles a fault. No test started a live model session for this case.
- A smaller change of `wezterm_worker_peek` and `wezterm_worker_cleanup` saves less. It also adds an exception that the owner must remember. The owner did not choose it.
- Issue 318 removes the proposal path. It is the next step to reduce the tool load.

# The worker no longer proposes facts

Status: proposed design for issue 318. The owner approves this plan before phase two starts.

## The problem

ADR 0037 added two halves to the store of facts.
The first half lets a worker propose a fact to the main session.
The second half lets the main session store facts and pass them to a worker at spawn.

The worker-to-main half has no user.
It adds three worker tools across three backends, a loopback bridge route, prompt text, tests, and documentation.
Every new backend or tool change must carry that unused path.

## Measured evidence

Issue 318 measured the state directory on 2026-12-18:

- 181 session directories existed.
- 0 files named `.wezterm-worker-facts-proposed.jsonl` existed.
- 0 snapshot files existed.
- No `facts/` directory existed.

## The decision

Remove the worker-to-main fact proposal path.
Keep the main-to-worker half of the store.

What the extension removes:

- The tool `wezterm_worker_propose_fact` from the OMP worker, the Claude Code mod, and the Antigravity MCP server.
- The action `promote` and the parameter `workerId` from `wezterm_worker_facts`.
- The proposal bridge module `extensions/lib/facts-bridge.ts` and the route `POST /facts/propose` in `extensions/lib/claude-bridge.ts`.
- The proposal helpers (`PROPOSED_FACTS_FILE`, `proposedFactsFile`, `appendProposedFact`, `readProposedFacts`) from `extensions/lib/facts-store.ts` and the state `proposed` from `extensions/lib/facts-model.ts`.
- The proposal instructions from `extensions/lib/bootstrap-prompt.ts` and the tool name from `extensions/lib/preset.ts`.

What stays:

- The spawn parameter `facts` and the snapshot file `.wezterm-worker-facts-snapshot.md`.
- The size limits of 4000 characters per fact and 16000 characters per snapshot.
- The tool `wezterm_worker_facts` with the actions `list`, `set`, and `retract`.
- Section 7 ("Promoted facts") of the handoff note. The nine sections of the handoff note do not change.

Migration and cutover:

- Do not migrate old `.wezterm-worker-facts-proposed.jsonl` files. The normal session cleanup removes them.
- Use a clean cutover with no shim, no alias, and no dead code.

Related ADRs:

- This ADR supersedes the worker-to-main proposal path of ADR 0037.
- This ADR supersedes the worker fact-tool references of ADR 0038 (lines 71, 229, 388, 395, 435-441, and 645-659).
- ADR 0009 (line 117) uses the word "promote" for legacy completion records, not for facts. It needs no change.
- ADR 0053 (lines 9 and 14) names only promoted facts in the handoff note. It needs no change.

## The consequences

- The OMP worker tool count drops from four to three: `wezterm_worker_report`, `wezterm_worker_note_to_main`, and `wezterm_worker_notes_from_main`.
- The Claude Code mod and the Antigravity MCP server each drop one tool and one bridge route.
- The main session keeps one path to share facts across workers through `wezterm_worker_facts` (`set`, `list`, `retract`) and the spawn parameter `facts`.
- A worker that needs to send a finding to the main session uses its report or `wezterm_worker_note_to_main`.
- Any caller that passes `action: "promote"` to `wezterm_worker_facts` receives an error naming the three valid actions.
- The `state` value `"promoted"` stays in `facts/<session id>.jsonl` and in section 7 of the handoff note. A literal search for `promote` still matches `"promoted"` unless the search targets the proposal path.

## Implementation plan

Phase two runs after the owner approves this ADR.

### Files by group

Code:

- Delete `extensions/worker-tools/propose-fact.ts`.
- Delete `extensions/claude-mod/hooks/facts.js`.
- Delete `extensions/lib/facts-bridge.ts`.
- Edit `extensions/wezterm-worker.ts` (remove `registerProposeFactTool`).
- Edit `extensions/worker-tools/facts.ts` (remove action `promote`, `promoteFact`, `workerId`, and unused imports).
- Edit `extensions/lib/facts-model.ts` (remove `"proposed"` from `FactState` and update comments).
- Edit `extensions/lib/facts-store.ts` (remove proposed-fact constants and functions).
- Edit `extensions/lib/bootstrap-prompt.ts` (remove proposal lines from both reporting contracts).
- Edit `extensions/lib/preset.ts` (remove `wezterm_worker_propose_fact` from the worker tool list).
- Edit `extensions/lib/claude-bridge.ts` (remove `facts-bridge.ts` import and `POST /facts/propose`).
- Edit `extensions/claude-mod/hooks/events.js` (remove `proposeFact` import and call).
- Edit `extensions/claude-mod/hooks/register.js` (remove `facts.js` imports and `registerFactTools`).
- Edit `extensions/agy-mod/mcp/server.cjs` (remove `runProposeFact` and its call branch).
- Edit `extensions/agy-mod/mcp/tools.cjs` (remove the `wezterm_worker_propose_fact` definition).

Tests:

- Delete `tests/claude-fact-tool.test.ts`.
- Edit `tests/agy-contract.test.ts` (remove `wezterm_worker_propose_fact`).
- Edit `tests/agy-smoke-rules.test.ts` (remove `wezterm_worker_propose_fact` checks).
- Edit `tests/agy-worker.test.ts` (remove proposal and `promote` test).
- Edit `tests/claude-note-channel.test.ts` (remove `PROPOSE_FACT` registration check).
- Edit `tests/facts-store.test.ts` (remove proposed-fact tests).
- Edit `tests/facts-tools.test.ts` (remove proposal and `promote` tests, and test refusal of `promote`).
- Edit `tests/preset-spawn.test.ts` (expect 3 worker tools in `--tools`).
- Edit `tests/preset.test.ts` (expect 3 worker tools).
- Edit `tests/worker-channel.test.ts` (remove `wezterm_worker_propose_fact` check).
- Review `tests/facts-snapshot-helpers.ts`, `tests/facts-snapshot.test.ts`, and `tests/handoff.test.ts`. These files test only the kept snapshot and handoff paths. Rename the local `promote` test helper in `facts-snapshot-helpers.ts` only if the search gate requires it.

Tooling:

- Edit `tooling/agy-smoke-rules-run.ts` (remove `FACT_TOOL`).
- Edit `tooling/agy-smoke-steps.ts` (remove proposal instructions from smoke prompts).
- Edit `tooling/agy-smoke-steps-herdr.ts` (remove `readProposedFacts` check).
- Edit `tooling/agy-smoke-steps-herdr-life.ts` (remove `readProposedFacts` check).
- Edit `tooling/ste100-docs.ts` (add `docs/adr/0055-the-worker-no-longer-proposes-facts.md` to `CHECKED_DOCUMENTS`).

Documents:

- Edit `docs/channel-and-facts.md` (remove proposal tool, file, and `promote` action).
- Edit `docs/backends.md` (update the facts row to remove `wezterm_worker_propose_fact`).
- Edit `docs/repository-layout.md` (remove deleted code and test modules).
- Edit `GLOSSARY.md` (remove `wezterm_worker_propose_fact` and the `Proposed fact` entry).
- Edit `README.md` (remove `promote` from the `wezterm_worker_facts` row).
- Edit `skills/wezterm-omp-pane-ops/SKILL.md` (remove proposal tool, file, and `promote` action).

### Order of steps

1. Write red tests first. Update `tests/facts-tools.test.ts` to assert that `wezterm_worker_facts` refuses `action: "promote"`. Update `tests/preset.test.ts` and `tests/worker-channel.test.ts` for the 3-tool worker set.
2. Remove the core proposal code in `extensions/lib/facts-model.ts`, `extensions/lib/facts-store.ts`, `extensions/lib/facts-bridge.ts`, and `extensions/lib/claude-bridge.ts`.
3. Remove the worker tools and wiring in `extensions/worker-tools/propose-fact.ts`, `extensions/worker-tools/facts.ts`, `extensions/wezterm-worker.ts`, `extensions/lib/bootstrap-prompt.ts`, and `extensions/lib/preset.ts`.
4. Remove the backend mod tools in `extensions/claude-mod/hooks/` and `extensions/agy-mod/mcp/`.
5. Update and delete the test files and the smoke tooling in `tooling/agy-smoke-*.ts`.
6. Update the live documentation and add ADR 0055 to `tooling/ste100-docs.ts`.
7. Run the verification checks: `npm run check`, `npm run ste100`, `tests/architecture.test.ts`, the Claude Code and Antigravity smoke tests, and the search check for remaining proposal references.

# Upstream Tracking (`pingdotgg/t3code`)

This repo tracks which coding-agent connector files were copied or adapted from [pingdotgg/t3code](https://github.com/pingdotgg/t3code) (MIT License) and the exact commit/date of every sync, so new upstream improvements can be reviewed and ported cleanly without overwriting our custom work.

## Current Baseline

- **Upstream repo:** `pingdotgg/t3code` (`main`)
- **Upstream commit:** `d0ef07d09efadd4358f82a844812b07f729472ab`
- **Upstream commit date:** `2026-12-13T13:39:54Z`
- **Copied on:** `2026-12-13`

## Sync History

| Sync Date | Upstream Commit | Commit Date | What Was Synced |
| --- | --- | --- | --- |
| `2026-12-13` | `d0ef07d09ef` | `2026-12-13` | Initial copy of `effect-codex-app-server` and `effect-acp`, verbatim reference snapshot under `upstream/t3code/`, and initial custom/adapted `@agent-connectors/{core,claude,codex,acp}` wrapper packages. |

## Inventory by Mode

| Local Path | Mode | Last Synced | Upstream Source |
| --- | --- | --- | --- |
| `packages/effect-codex-app-server` | `verbatim` | `2026-12-13` | `packages/effect-codex-app-server` |
| `packages/effect-acp` | `verbatim` | `2026-12-13` | `packages/effect-acp` |
| `upstream/t3code/**` | `reference` | `2026-12-13` | `apps/server/src/orchestration-v2/Adapters/*`, `apps/server/src/provider/*`, `packages/provider-core/src/server/ProviderAdapter.ts` |
| `packages/core` | `custom` | `2026-12-13` | Custom framework-free contract |
| `packages/claude` | `adapted` | `2026-12-13` | Adapted from `ClaudeAdapterV2.ts` patterns + `@anthropic-ai/claude-agent-sdk` |
| `packages/codex` | `adapted` | `2026-12-13` | Adapted from `CodexAdapterV2.ts` / `codexLaunchArgs.ts` + `effect-codex-app-server` |
| `packages/acp` | `adapted` | `2026-12-13` | Adapted from `AntigravityAdapterV2.ts` + `effect-acp` |

## Checking for New Upstream Changes Later

Run these commands anytime (requires `gh` CLI signed in):

```bash
# Show recorded baseline and per-package copy dates
pnpm upstream:status

# List every new upstream commit and changed tracked file since the recorded commit
pnpm upstream:check

# Check only commits from the last 7 days (or any date like 2026-12-20)
pnpm upstream:check -- --since 7d

# View the exact unified patch for tracked files (optionally filter by path substring)
pnpm upstream:diff
pnpm upstream:diff -- ClaudeAdapterV2
pnpm upstream:diff -- effect-codex-app-server
```

When you port upstream updates:
1. Update the copied/adapted files in `packages/` and (if applicable) `upstream/t3code/`.
2. Update `upstream.commit`, `upstream.commitDate`, `upstream.copiedAt`, and the relevant entry's `copiedAt` / `upstreamCommit` in `upstream.json`.
3. Add a new row to the Sync History table above with the date and summary.

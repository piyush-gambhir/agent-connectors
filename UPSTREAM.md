# Upstream Reference Bookmark (`pingdotgg/t3code`)

This repo contains clean, independent connectors with zero runtime dependency on `pingdotgg/t3code` or Effect-TS.

`upstream.json` and `scripts/upstream.mjs` act as a lightweight dated bookmark against [pingdotgg/t3code](https://github.com/pingdotgg/t3code) (MIT License) so that weeks or months later you can check what new protocol flags, bug fixes, or adapter improvements landed upstream and selectively adopt only what helps our connectors.

## Last Reviewed Baseline

- **Upstream repo:** `pingdotgg/t3code` (`main`)
- **Upstream commit:** `d0ef07d09efadd4358f82a844812b07f729472ab`
- **Upstream commit date:** `2026-12-13T13:39:54Z`
- **Last reviewed on:** `2026-12-13`

## Review History

| Review Date | Upstream Commit | Commit Date | Notes |
| --- | --- | --- | --- |
| `2026-12-13` | `d0ef07d09ef` | `2026-12-13` | Initial baseline review of Claude, Codex, and ACP protocols; built independent `@agent-connectors/{core,claude,codex,acp}` packages with zero T3/Effect dependencies. |

## Checking What Changed Upstream Later

Run these commands anytime (requires `gh` CLI signed in; fetches directly from GitHub without cloning T3 Code):

```bash
# Show recorded baseline and per-package review dates
pnpm upstream:status

# List every upstream commit and changed connector file since last review
pnpm upstream:check

# Check only connector commits from the last 7 or 30 days
pnpm upstream:check -- --since 7d
pnpm upstream:check -- --since 30d

# View the exact unified patch for tracked connector files (optional filter)
pnpm upstream:diff
pnpm upstream:diff -- CodexAdapterV2
pnpm upstream:diff -- ClaudeAdapterV2
```

After adopting any upstream improvements:
1. Update `upstream.commit`, `upstream.commitDate`, `upstream.copiedAt`, and the reviewed entry dates in `upstream.json`.
2. Add a new row to the Review History table above.

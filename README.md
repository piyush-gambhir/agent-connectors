# agent-connectors

Clean, independent TypeScript connectors for local coding agents (Claude Code, OpenAI Codex, and ACP-compatible agents), built for Hexphase and other personal projects.

Zero framework lock-in: no NestJS, Next.js, Postgres, Effect-TS, or T3 Code runtime dependencies.

## Packages

- **`@agent-connectors/core`** (`packages/core`): Zero-dependency `AgentConnector` / `AgentSession` interface, normalized streaming events (`text.delta`, `thinking.delta`, `tool.started`, `tool.updated`, `tool.completed`, `approval.requested`, `usage.updated`, `turn.started`, `turn.completed`, `error`), `EventHub`, and local CLI binary probing.
- **`@agent-connectors/claude`** (`packages/claude`): Connector for local Claude Code via `@anthropic-ai/claude-agent-sdk` (uses your local `claude` login by default, with optional `ANTHROPIC_API_KEY` env override).
- **`@agent-connectors/codex`** (`packages/codex`): Connector for local OpenAI Codex via `codex app-server` JSON-RPC over stdio (supports `thread/start`, `thread/resume`, `turn/start`, `turn/steer`, `turn/interrupt`, approval roundtrips, and optional `OPENAI_API_KEY` env override).
- **`@agent-connectors/acp`** (`packages/acp`): Connector for any Agent Client Protocol (ACP) CLI agent over stdio JSON-RPC (Antigravity, Cursor, Kiro, OpenCode, etc.).

## Quick Start

```bash
pnpm install
pnpm check
```

Example usage:

```ts
import { createClaudeConnector } from "@agent-connectors/claude";
import { createCodexConnector } from "@agent-connectors/codex";

const codex = createCodexConnector();
const session = await codex.startSession({
  cwd: "/path/to/repo",
  model: "gpt-5.3-codex",
  effort: "high",
  approvalPolicy: "on-request",
});

const unsubscribe = session.subscribe((event) => {
  if (event.type === "text.delta") process.stdout.write(event.text);
  if (event.type === "approval.requested") {
    void session.respondApproval(event.requestId, { decision: "approve" });
  }
});

await session.sendTurn({ prompt: "Summarize the failing tests in this repo." });
unsubscribe();
await session.close();
```

## Optional Upstream Reference Check

See [UPSTREAM.md](./UPSTREAM.md) and [upstream.json](./upstream.json) to check what changed in `pingdotgg/t3code`'s connector files since the last review date (`pnpm upstream:check`, `pnpm upstream:diff`).

## Website workspace

The product site lives in [`apps/web`](apps/web). From the repository root, run
`make web-dev` for a local preview on port 3000 (Python 3 and npm), or
`make web-check` to check the scripts and links and build the static site in
`apps/web/.output` with Node.js. The website has no runtime dependencies.

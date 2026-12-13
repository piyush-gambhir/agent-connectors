# agent-connectors

Reusable TypeScript connectors for local coding agents (Claude Code, OpenAI Codex, and ACP-compatible agents), built for Hexphase and other personal projects.

Protocol clients (`effect-codex-app-server` and `effect-acp`) and dated reference adapters are copied from [pingdotgg/t3code](https://github.com/pingdotgg/t3code) under the MIT License, wrapped behind a clean, framework-free TypeScript API (`@agent-connectors/core`) with zero NestJS, Next.js, or database dependencies.

## Packages

- **`@agent-connectors/core`** (`packages/core`): Unified `AgentConnector` / `AgentSession` interface, normalized streaming events (`text.delta`, `thinking.delta`, `tool.started`, `tool.updated`, `tool.completed`, `approval.requested`, `usage.updated`, `turn.started`, `turn.completed`, `error`), approval flow, and local CLI binary probing.
- **`@agent-connectors/claude`** (`packages/claude`): Connector for local Claude Code via `@anthropic-ai/claude-agent-sdk` (uses your local `claude` login by default, with optional `ANTHROPIC_API_KEY` override).
- **`@agent-connectors/codex`** (`packages/codex`): Connector for local OpenAI Codex via `codex app-server` JSON-RPC over stdio (uses your local `codex` login by default, with optional `OPENAI_API_KEY` override).
- **`@agent-connectors/acp`** (`packages/acp`): Connector for any Agent Client Protocol (ACP) CLI agent over stdio JSON-RPC (Antigravity, Cursor, Kiro, OpenCode, etc.), backed by `effect-acp`.
- **`effect-codex-app-server`** (`packages/effect-codex-app-server`): Verbatim MIT copy of T3 Code's typed Codex app-server protocol client and schemas.
- **`effect-acp`** (`packages/effect-acp`): Verbatim MIT copy of T3 Code's typed ACP protocol client and schemas.

## Quick Start

```bash
pnpm install
pnpm check
```

Example usage from Hexphase or another Node/TypeScript project:

```ts
import { createClaudeConnector } from "@agent-connectors/claude";
import { createCodexConnector } from "@agent-connectors/codex";

const codex = createCodexConnector();
const session = await codex.startSession({
  cwd: "/path/to/repo",
  model: "gpt-5.3-codex",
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

## Upstream Tracking

See [UPSTREAM.md](./UPSTREAM.md) and [upstream.json](./upstream.json) for exact copy dates, upstream commits, and how to inspect new changes in `pingdotgg/t3code` (`pnpm upstream:check` and `pnpm upstream:diff`).

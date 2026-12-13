import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@agent-connectors/core";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { createClaudeConnector, mapClaudePermissionMode } from "./index.ts";

describe("@agent-connectors/claude", () => {
  it("maps core approval policies to Claude permission modes", () => {
    assert.equal(mapClaudePermissionMode("on-request"), "default");
    assert.equal(mapClaudePermissionMode("auto-edit"), "acceptEdits");
    assert.equal(mapClaudePermissionMode("never"), "bypassPermissions");
    assert.equal(mapClaudePermissionMode("read-only"), "plan");
  });

  it("streams normalized text, tool, approval, and completion events", async () => {
    let sawApprovalResult: unknown;

    const connector = createClaudeConnector({
      queryFn: ({ options }) => ({
        async *[Symbol.asyncIterator]() {
          const canUseTool = options?.canUseTool;
          assert.ok(canUseTool, "expected canUseTool callback");
          sawApprovalResult = await canUseTool(
            "Bash",
            { command: "echo hi" },
            {
              signal: options.abortController?.signal ?? new AbortController().signal,
              requestId: "req-1",
              toolUseID: "tool-1",
              decisionReason: "Run shell command",
            },
          );

          yield {
            type: "stream_event",
            session_id: "claude-sess-123",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: "Hello " },
            },
          } as unknown as SDKMessage;

          yield {
            type: "assistant",
            session_id: "claude-sess-123",
            message: {
              content: [{ type: "tool_use", id: "tool-1", name: "Bash", input: { command: "echo hi" } }],
              usage: { input_tokens: 100, output_tokens: 20 },
            },
          } as unknown as SDKMessage;

          yield {
            type: "user",
            session_id: "claude-sess-123",
            message: {
              content: [{ type: "tool_result", tool_use_id: "tool-1", content: "hi", is_error: false }],
            },
          } as unknown as SDKMessage;

          yield {
            type: "result",
            subtype: "success",
            is_error: false,
            session_id: "claude-sess-123",
            result: "Hello world",
            total_cost_usd: 0.002,
            usage: { input_tokens: 100, output_tokens: 25 },
          } as unknown as SDKMessage;
        },
      }),
    });

    const session = await connector.startSession({ cwd: "/tmp", model: "claude-sonnet-4-6" });
    const events: AgentEvent[] = [];
    session.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        void session.respondApproval(ev.requestId, { decision: "approve" });
      }
    });

    await session.sendTurn({ prompt: "Say hello" });
    assert.equal(session.id, "claude-sess-123");
    assert.deepEqual(sawApprovalResult, {
      behavior: "allow",
      updatedInput: { command: "echo hi" },
    });

    const types = events.map((e) => e.type);
    assert.ok(types.includes("turn.started"));
    assert.ok(types.includes("approval.requested"));
    assert.ok(types.includes("text.delta"));
    assert.ok(types.includes("tool.started"));
    assert.ok(types.includes("tool.completed"));
    assert.ok(types.includes("usage.updated"));
    assert.ok(types.includes("turn.completed"));

    const completion = events.find((e) => e.type === "turn.completed");
    assert.equal(completion?.status, "completed");
    assert.equal(completion?.resultText, "Hello world");

    await session.close();
  });
});

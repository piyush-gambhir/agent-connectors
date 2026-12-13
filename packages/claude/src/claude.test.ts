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

  it("streams normalized text, tool, approval, AskUserQuestion, and completion events", async () => {
    let sawApprovalResult: unknown;
    let sawQuestionResult: unknown;

    const connector = createClaudeConnector({
      queryFn: ({ options }) => ({
        async *[Symbol.asyncIterator]() {
          const canUseTool = options?.canUseTool;
          assert.ok(canUseTool, "expected canUseTool callback");

          sawQuestionResult = await canUseTool(
            "AskUserQuestion",
            {
              questions: [
                {
                  question: "Which test runner?",
                  header: "Runner",
                  options: [{ label: "node:test" }, { label: "vitest" }],
                },
              ],
            },
            {
              signal: options.abortController?.signal ?? new AbortController().signal,
              requestId: "q-1",
              toolUseID: "tool-q-1",
            },
          );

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
            type: "stream_event",
            session_id: "claude-sess-123",
            event: {
              type: "content_block_delta",
              delta: { type: "text_delta", text: "world" },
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
            usage: { input_tokens: 100, output_tokens: 25, output_tokens_details: { thinking_tokens: 12 } },
            modelUsage: { "claude-sonnet-4-6": { contextWindow: 200000 } },
          } as unknown as SDKMessage;
        },
      }),
    });

    const session = await connector.startSession({
      cwd: "/tmp",
      model: "claude-sonnet-4-6",
      coalesceMs: 50,
    });
    const events: AgentEvent[] = [];
    session.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "question.requested") {
        void session.respondQuestion(ev.requestId, { "Which test runner?": "node:test" });
      }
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
    assert.equal((sawQuestionResult as { behavior?: string }).behavior, "allow");
    assert.deepEqual(
      (sawQuestionResult as { updatedInput?: { answers?: Record<string, string> } }).updatedInput?.answers,
      { "Which test runner?": "node:test" },
    );

    // Coalescer merged "Hello " + "world" into one text.delta before tool.started.
    const textDeltas = events.filter((e) => e.type === "text.delta");
    assert.equal(textDeltas.length, 1);
    assert.equal(textDeltas[0]?.text, "Hello world");

    const completion = events.find((e) => e.type === "turn.completed");
    assert.equal(completion?.status, "completed");
    assert.equal(completion?.usage?.contextWindow, 200000);
    assert.equal(completion?.usage?.thinkingTokens, 12);

    await session.close();
  });
});

import type { AgentEvent } from "@agent-connectors/core";
import { nowIso } from "@agent-connectors/core";

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Normalizes an ACP `session/update` notification into zero or more core AgentEvents.
 */
export function normalizeAcpSessionUpdate(params: unknown, turnId?: string): AgentEvent[] {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  const kind = asString(update?.sessionUpdate);
  const ts = nowIso();

  if (kind === "agent_message_chunk") {
    const content = asRecord(update?.content);
    const text = asString(content?.text);
    if (text) return [{ type: "text.delta", ...(turnId ? { turnId } : {}), text, timestamp: ts }];
    return [];
  }

  if (kind === "agent_thought_chunk") {
    const content = asRecord(update?.content);
    const text = asString(content?.text);
    if (text) {
      return [{ type: "thinking.delta", ...(turnId ? { turnId } : {}), text, timestamp: ts }];
    }
    return [];
  }

  if (kind === "tool_call") {
    const toolCallId = asString(update?.toolCallId);
    const name = asString(update?.title) ?? asString(update?.kind) ?? "tool";
    if (toolCallId) {
      return [
        {
          type: "tool.started",
          ...(turnId ? { turnId } : {}),
          toolCallId,
          name,
          ...(update?.rawInput !== undefined ? { input: update.rawInput } : {}),
          timestamp: ts,
        },
      ];
    }
    return [];
  }

  if (kind === "tool_call_update") {
    const toolCallId = asString(update?.toolCallId);
    const status = asString(update?.status);
    if (!toolCallId) return [];
    if (status === "completed" || status === "failed") {
      return [
        {
          type: "tool.completed",
          ...(turnId ? { turnId } : {}),
          toolCallId,
          ...(update?.rawOutput !== undefined ? { output: update.rawOutput } : {}),
          isError: status === "failed",
          timestamp: ts,
        },
      ];
    }
    return [
      {
        type: "tool.updated",
        ...(turnId ? { turnId } : {}),
        toolCallId,
        ...(status ? { status } : {}),
        ...(update?.rawOutput !== undefined ? { output: update.rawOutput } : {}),
        timestamp: ts,
      },
    ];
  }

  return [];
}

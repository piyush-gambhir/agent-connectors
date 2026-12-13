import type { AgentApprovalPolicy, AgentEvent, AgentTokenUsage } from "@agent-connectors/core";
import { nowIso } from "@agent-connectors/core";
import type { PermissionMode, SDKMessage } from "@anthropic-ai/claude-agent-sdk";

export function mapClaudePermissionMode(policy: AgentApprovalPolicy = "on-request"): PermissionMode {
  switch (policy) {
    case "auto-edit":
      return "acceptEdits";
    case "never":
      return "bypassPermissions";
    case "read-only":
      return "plan";
    case "on-request":
      return "default";
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : undefined;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

export function extractClaudeUsage(raw: unknown): AgentTokenUsage | undefined {
  const rec = asRecord(raw);
  if (!rec) return undefined;
  const inputTokens = asNumber(rec.input_tokens);
  const outputTokens = asNumber(rec.output_tokens);
  const cacheReadTokens = asNumber(rec.cache_read_input_tokens);
  const cacheWriteTokens = asNumber(rec.cache_creation_input_tokens);
  if (
    inputTokens === undefined &&
    outputTokens === undefined &&
    cacheReadTokens === undefined &&
    cacheWriteTokens === undefined
  ) {
    return undefined;
  }
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
  };
}

/**
 * Normalizes a Claude Agent SDK message into zero or more core AgentEvents.
 */
export function normalizeClaudeMessage(message: SDKMessage, turnId: string): AgentEvent[] {
  const ts = nowIso();
  const events: AgentEvent[] = [];

  if (message.type === "stream_event") {
    const ev = asRecord(message.event);
    const evType = asString(ev?.type);
    if (evType === "content_block_delta") {
      const delta = asRecord(ev?.delta);
      const deltaType = asString(delta?.type);
      if (deltaType === "text_delta") {
        const text = asString(delta?.text);
        if (text) events.push({ type: "text.delta", turnId, text, timestamp: ts });
      } else if (deltaType === "thinking_delta") {
        const text = asString(delta?.thinking);
        if (text) events.push({ type: "thinking.delta", turnId, text, timestamp: ts });
      }
    }
    return events;
  }

  if (message.type === "assistant") {
    const body = asRecord(message.message);
    const content = Array.isArray(body?.content) ? body.content : [];
    for (const block of content) {
      const b = asRecord(block);
      if (asString(b?.type) === "tool_use") {
        const toolCallId = asString(b?.id);
        const name = asString(b?.name);
        if (toolCallId && name) {
          events.push({
            type: "tool.started",
            turnId,
            toolCallId,
            name,
            ...(b?.input !== undefined ? { input: b.input } : {}),
            timestamp: ts,
          });
        }
      }
    }
    const usage = extractClaudeUsage(body?.usage);
    if (usage) events.push({ type: "usage.updated", turnId, usage, timestamp: ts });
    return events;
  }

  if (message.type === "user") {
    const body = asRecord(message.message);
    const content = Array.isArray(body?.content) ? body.content : [];
    for (const block of content) {
      const b = asRecord(block);
      if (asString(b?.type) === "tool_result") {
        const toolCallId = asString(b?.tool_use_id);
        if (toolCallId) {
          events.push({
            type: "tool.completed",
            turnId,
            toolCallId,
            ...(b?.content !== undefined ? { output: b.content } : {}),
            ...(typeof b?.is_error === "boolean" ? { isError: b.is_error } : {}),
            timestamp: ts,
          });
        }
      }
    }
    return events;
  }

  if (message.type === "result") {
    const rec = asRecord(message);
    const baseUsage = extractClaudeUsage(rec?.usage);
    const totalCostUsd = asNumber(rec?.total_cost_usd);
    const usage: AgentTokenUsage | undefined =
      baseUsage || totalCostUsd !== undefined
        ? { ...baseUsage, ...(totalCostUsd !== undefined ? { totalCostUsd } : {}) }
        : undefined;
    if (usage) events.push({ type: "usage.updated", turnId, usage, timestamp: ts });

    const isError = rec?.is_error === true || asString(rec?.subtype) !== "success";
    const resultText = asString(rec?.result);
    const errors = Array.isArray(rec?.errors)
      ? rec.errors.filter((e): e is string => typeof e === "string").join("; ")
      : undefined;

    events.push({
      type: "turn.completed",
      turnId,
      status: isError ? "failed" : "completed",
      ...(resultText ? { resultText } : {}),
      ...(isError && errors ? { error: errors } : {}),
      ...(usage ? { usage } : {}),
      timestamp: ts,
    });
  }

  return events;
}

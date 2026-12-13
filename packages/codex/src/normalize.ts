import {
  type AgentApprovalDecision,
  type AgentApprovalPolicy,
  type AgentAttachment,
  type AgentEvent,
  type AgentQuestionItem,
  type AgentQuestionOption,
  compareSemver,
  nowIso,
  parseSemver,
} from "@agent-connectors/core";

export function codexAppServerArgs(
  extraArgs: ReadonlyArray<string> = [],
  strictConfigVersion?: string | null,
): string[] {
  const hasStrictConfig = extraArgs.includes("--strict-config");
  // Strict config rejects thread_unload_delay_secs before Codex 0.154.0.
  const setUnloadDelay =
    !hasStrictConfig ||
    (strictConfigVersion != null &&
      parseSemver(strictConfigVersion) !== null &&
      compareSemver(strictConfigVersion, "0.154.0") >= 0);

  return [
    "app-server",
    ...(setUnloadDelay ? ["-c", "thread_unload_delay_secs=0"] : []),
    ...extraArgs,
  ];
}

export function buildCodexTurnInput(
  prompt: string,
  attachments?: ReadonlyArray<AgentAttachment>,
): ReadonlyArray<Record<string, unknown>> {
  const items: Array<Record<string, unknown>> = [{ type: "text", text: prompt }];
  for (const att of attachments ?? []) {
    if (att.kind === "image" && att.path) {
      items.push({ type: "localImage", path: att.path });
    } else if (att.kind === "image" && att.dataBase64) {
      const mime = att.mimeType ?? "image/png";
      items.push({ type: "image", url: `data:${mime};base64,${att.dataBase64}` });
    } else if (att.path) {
      items.push({ type: "text", text: `Attached file: ${att.path}` });
    }
  }
  return items;
}

export function mapCodexApprovalPolicy(policy: AgentApprovalPolicy = "on-request"): string {
  switch (policy) {
    case "never":
      return "never";
    case "auto-edit":
      return "on-failure";
    case "read-only":
      return "untrusted";
    case "on-request":
      return "on-request";
  }
}

export function mapCodexSandboxMode(policy: AgentApprovalPolicy = "on-request"): string {
  switch (policy) {
    case "read-only":
      return "read-only";
    case "never":
      return "danger-full-access";
    case "auto-edit":
    case "on-request":
      return "workspace-write";
  }
}

export function mapCodexApprovalDecision(decision: AgentApprovalDecision): string {
  switch (decision.decision) {
    case "approve":
      return "accept";
    case "approve-session":
      return "acceptForSession";
    case "deny":
      return "decline";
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

export function parseCodexUserInputQuestions(params: unknown): AgentQuestionItem[] {
  const rec = asRecord(params);
  const rawQuestions = Array.isArray(rec?.questions) ? rec.questions : [];
  const out: AgentQuestionItem[] = [];
  for (let i = 0; i < rawQuestions.length; i++) {
    const q = asRecord(rawQuestions[i]);
    const question = asString(q?.question) ?? asString(q?.prompt);
    if (!question) continue;
    const id = asString(q?.id) ?? `q-${i + 1}`;
    const header = asString(q?.header);
    const rawOpts = Array.isArray(q?.options) ? q.options : [];
    const options: AgentQuestionOption[] = [];
    for (const o of rawOpts) {
      const oRec = asRecord(o);
      const label = asString(oRec?.label);
      if (!label) continue;
      const description = asString(oRec?.description);
      options.push({ label, ...(description ? { description } : {}) });
    }
    out.push({
      id,
      question,
      ...(header ? { header } : {}),
      ...(options.length > 0 ? { options } : {}),
      ...(typeof q?.multiSelect === "boolean" ? { multiSelect: q.multiSelect } : {}),
    });
  }
  return out;
}

/**
 * Normalizes a `codex app-server` JSON-RPC notification into zero or more core AgentEvents.
 */
export function normalizeCodexNotification(method: string, params: unknown): AgentEvent[] {
  const rec = asRecord(params);
  const ts = nowIso();
  const turnId = asString(rec?.turnId) ?? asString(asRecord(rec?.turn)?.id);

  if (method === "turn/started") {
    return [{ type: "turn.started", turnId: turnId ?? "unknown", timestamp: ts }];
  }

  if (method === "item/agentMessage/delta") {
    const delta = asString(rec?.delta);
    if (delta) return [{ type: "text.delta", ...(turnId ? { turnId } : {}), text: delta, timestamp: ts }];
    return [];
  }

  if (method === "item/reasoning/textDelta" || method === "item/reasoning/summaryTextDelta") {
    const delta = asString(rec?.delta);
    if (delta) {
      return [{ type: "thinking.delta", ...(turnId ? { turnId } : {}), text: delta, timestamp: ts }];
    }
    return [];
  }

  if (method === "item/started") {
    const item = asRecord(rec?.item);
    const id = asString(item?.id);
    const itemType = asString(item?.type);
    if (id && itemType && itemType !== "agentMessage" && itemType !== "userMessage") {
      return [
        {
          type: "tool.started",
          ...(turnId ? { turnId } : {}),
          toolCallId: id,
          name: asString(item?.tool) ?? itemType,
          input: item,
          timestamp: ts,
        },
      ];
    }
    return [];
  }

  if (method === "item/completed") {
    const item = asRecord(rec?.item);
    const id = asString(item?.id);
    const itemType = asString(item?.type);
    if (id && itemType && itemType !== "agentMessage" && itemType !== "userMessage") {
      return [
        {
          type: "tool.completed",
          ...(turnId ? { turnId } : {}),
          toolCallId: id,
          output: item,
          isError: asString(item?.status) === "failed",
          timestamp: ts,
        },
      ];
    }
    return [];
  }

  if (method === "thread/tokenUsage/updated") {
    const tokenUsage = asRecord(rec?.tokenUsage);
    const last = asRecord(tokenUsage?.last) ?? asRecord(tokenUsage?.total);
    const inputTokens = asNumber(last?.inputTokens);
    const outputTokens = asNumber(last?.outputTokens);
    const thinkingTokens = asNumber(last?.reasoningOutputTokens);
    const cacheReadTokens = asNumber(last?.cachedInputTokens);
    const contextWindow = asNumber(tokenUsage?.modelContextWindow);
    if (
      inputTokens !== undefined ||
      outputTokens !== undefined ||
      thinkingTokens !== undefined ||
      cacheReadTokens !== undefined ||
      contextWindow !== undefined
    ) {
      return [
        {
          type: "usage.updated",
          ...(turnId ? { turnId } : {}),
          usage: {
            ...(inputTokens !== undefined ? { inputTokens } : {}),
            ...(outputTokens !== undefined ? { outputTokens } : {}),
            ...(thinkingTokens !== undefined ? { thinkingTokens } : {}),
            ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
            ...(contextWindow !== undefined ? { contextWindow } : {}),
          },
          timestamp: ts,
        },
      ];
    }
    return [];
  }

  if (method === "turn/completed") {
    const turn = asRecord(rec?.turn);
    const rawStatus = asString(turn?.status);
    const status =
      rawStatus === "interrupted" ? "interrupted" : rawStatus === "failed" ? "failed" : "completed";
    const errRec = asRecord(turn?.error);
    const errorMessage = asString(errRec?.message);
    return [
      {
        type: "turn.completed",
        ...(turnId ? { turnId } : {}),
        status,
        ...(errorMessage ? { error: errorMessage } : {}),
        timestamp: ts,
      },
    ];
  }

  if (method === "error") {
    const errRec = asRecord(rec?.error);
    const message = asString(errRec?.message) ?? asString(rec?.message) ?? "Codex app-server error";
    return [{ type: "error", message, cause: params, timestamp: ts }];
  }

  return [];
}

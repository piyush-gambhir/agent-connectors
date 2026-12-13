import { randomUUID } from "node:crypto";
import {
  type AgentApprovalDecision,
  type AgentAttachment,
  type AgentConnector,
  type AgentEvent,
  type AgentEventListener,
  type AgentQuestionAnswers,
  type AgentSession,
  type AgentSessionOptions,
  type AgentTurnInput,
  type BinaryProbeResult,
  EventHub,
  nowIso,
  probeBinary,
  TextDeltaCoalescer,
} from "@agent-connectors/core";
import {
  type CanUseTool,
  type Options as ClaudeQueryOptions,
  type PermissionResult,
  query,
  type SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import {
  mapClaudePermissionMode,
  normalizeClaudeMessage,
  parseClaudeAskUserQuestions,
} from "./normalize.ts";

export type ClaudeQueryFn = (params: {
  prompt: string;
  options?: ClaudeQueryOptions;
}) => AsyncIterable<SDKMessage>;

export interface ClaudeConnectorConfig {
  /** Override the SDK query function (primarily for unit tests). */
  readonly queryFn?: ClaudeQueryFn;
  /** Default path to the `claude` CLI executable. */
  readonly defaultBinaryPath?: string;
}

export interface ClaudeSessionOptions extends AgentSessionOptions {
  /** Allowed tool names forwarded to Claude Code if specified. */
  readonly allowedTools?: ReadonlyArray<string>;
  /** Disallowed tool names forwarded to Claude Code if specified. */
  readonly disallowedTools?: ReadonlyArray<string>;
  /** Maximum agentic turns per sendTurn call. */
  readonly maxTurns?: number;
}

interface PendingApproval {
  readonly input: Record<string, unknown>;
  readonly resolve: (result: PermissionResult) => void;
}

function parseClaudeExtraArgs(
  args: ReadonlyArray<string> | undefined,
): Record<string, string | null> | undefined {
  if (!args || args.length === 0) return undefined;
  const out: Record<string, string | null> = {};
  for (let i = 0; i < args.length; i++) {
    const raw = args[i]?.trim();
    if (!raw) continue;
    const stripped = raw.replace(/^--?/u, "");
    if (!stripped) continue;
    const eq = stripped.indexOf("=");
    if (eq > 0) {
      out[stripped.slice(0, eq)] = stripped.slice(eq + 1);
      continue;
    }
    const next = args[i + 1];
    if (next !== undefined && !next.startsWith("-")) {
      out[stripped] = next;
      i++;
    } else {
      out[stripped] = null;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function formatPromptWithAttachments(
  prompt: string,
  attachments: ReadonlyArray<AgentAttachment> | undefined,
): string {
  if (!attachments || attachments.length === 0) return prompt;
  const refs = attachments
    .map((a) => (a.path ? `- [${a.kind}] ${a.path}` : a.name ? `- [${a.kind}] ${a.name}` : null))
    .filter((line): line is string => line !== null);
  if (refs.length === 0) return prompt;
  return `${prompt}\n\nAttached files:\n${refs.join("\n")}`;
}

class ClaudeSession implements AgentSession {
  readonly provider = "claude" as const;
  readonly cwd: string;
  private sessionId: string;
  private resumeId: string | undefined;
  private readonly hub = new EventHub<AgentEvent>();
  private readonly coalescer: TextDeltaCoalescer;
  private readonly options: ClaudeSessionOptions;
  private readonly queryFn: ClaudeQueryFn;
  private readonly pendingApprovals = new Map<string, PendingApproval>();
  private readonly pendingQuestions = new Map<string, PendingApproval>();
  private activeAbort: AbortController | undefined;
  private closed = false;

  constructor(options: ClaudeSessionOptions, queryFn: ClaudeQueryFn) {
    this.options = options;
    this.queryFn = queryFn;
    this.cwd = options.cwd;
    this.sessionId = options.resumeSessionId ?? randomUUID();
    this.resumeId = options.resumeSessionId;
    this.coalescer = new TextDeltaCoalescer(options.coalesceMs ?? 0, (delta) => {
      this.hub.emit({
        type: delta.kind === "text" ? "text.delta" : "thinking.delta",
        ...(delta.turnId ? { turnId: delta.turnId } : {}),
        text: delta.text,
        timestamp: nowIso(),
      });
    });
  }

  get id(): string {
    return this.sessionId;
  }

  subscribe(listener: AgentEventListener): () => void {
    return this.hub.subscribe(listener);
  }

  async sendTurn(input: AgentTurnInput): Promise<void> {
    if (this.closed) {
      throw new Error("ClaudeSession is already closed.");
    }
    if (this.activeAbort) {
      throw new Error("A turn is already in progress on this ClaudeSession.");
    }

    const turnId = randomUUID();
    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.hub.emit({ type: "turn.started", turnId, timestamp: nowIso() });

    const policy = this.options.approvalPolicy ?? "on-request";
    const permissionMode = mapClaudePermissionMode(policy);

    const canUseTool: CanUseTool = async (toolName, toolInput, ctx) => {
      this.coalescer.flush();

      if (this.closed || ctx.signal.aborted) {
        return { behavior: "deny", message: "Session interrupted or closed." };
      }

      const requestId = ctx.requestId || ctx.toolUseID || randomUUID();

      // Intercept Claude Code's structured AskUserQuestion tool so UIs/Inbox can answer natively.
      if (toolName === "AskUserQuestion") {
        const questions = parseClaudeAskUserQuestions(toolInput);
        if (questions.length > 0) {
          return new Promise<PermissionResult>((resolve) => {
            const onAbort = () => {
              if (this.pendingQuestions.delete(requestId)) {
                resolve({ behavior: "deny", message: "Turn interrupted." });
              }
            };
            ctx.signal.addEventListener("abort", onAbort, { once: true });

            this.pendingQuestions.set(requestId, {
              input: toolInput,
              resolve: (result) => {
                ctx.signal.removeEventListener("abort", onAbort);
                resolve(result);
              },
            });

            this.hub.emit({
              type: "question.requested",
              requestId,
              questions,
              timestamp: nowIso(),
            });
          });
        }
      }

      if (policy === "never") {
        return { behavior: "allow", updatedInput: toolInput };
      }

      return new Promise<PermissionResult>((resolve) => {
        const onAbort = () => {
          if (this.pendingApprovals.delete(requestId)) {
            resolve({ behavior: "deny", message: "Turn interrupted." });
          }
        };
        ctx.signal.addEventListener("abort", onAbort, { once: true });

        this.pendingApprovals.set(requestId, {
          input: toolInput,
          resolve: (result) => {
            ctx.signal.removeEventListener("abort", onAbort);
            resolve(result);
          },
        });

        this.hub.emit({
          type: "approval.requested",
          requestId,
          toolName,
          input: toolInput,
          ...(ctx.decisionReason ? { reason: ctx.decisionReason } : {}),
          timestamp: nowIso(),
        });
      });
    };

    const queryOptions: ClaudeQueryOptions = {
      cwd: this.cwd,
      includePartialMessages: true,
      permissionMode,
      abortController,
      canUseTool,
      ...(permissionMode === "bypassPermissions" ? { allowDangerouslySkipPermissions: true } : {}),
      ...(input.model ?? this.options.model ? { model: input.model ?? this.options.model } : {}),
      ...(input.effort ?? this.options.effort ? { effort: input.effort ?? this.options.effort } : {}),
      ...(this.resumeId ? { resume: this.resumeId } : {}),
      ...(this.options.systemPrompt ? { systemPrompt: this.options.systemPrompt } : {}),
      ...(this.options.binaryPath ? { pathToClaudeCodeExecutable: this.options.binaryPath } : {}),
      ...(this.options.allowedTools ? { allowedTools: [...this.options.allowedTools] } : {}),
      ...(this.options.disallowedTools
        ? { disallowedTools: [...this.options.disallowedTools] }
        : {}),
      ...(this.options.maxTurns !== undefined ? { maxTurns: this.options.maxTurns } : {}),
      ...(this.options.env ? { env: { ...process.env, ...this.options.env } } : {}),
      ...(parseClaudeExtraArgs(this.options.extraArgs)
        ? { extraArgs: parseClaudeExtraArgs(this.options.extraArgs) }
        : {}),
    };

    const prompt = formatPromptWithAttachments(input.prompt, input.attachments);
    let emittedCompletion = false;
    try {
      const stream = this.queryFn({ prompt, options: queryOptions });
      for await (const message of stream) {
        if ("session_id" in message && typeof message.session_id === "string" && message.session_id) {
          this.sessionId = message.session_id;
          this.resumeId = message.session_id;
        }
        const events = normalizeClaudeMessage(message, turnId);
        for (const event of events) {
          if (event.type === "text.delta") {
            this.coalescer.push("text", event.text, event.turnId);
            continue;
          }
          if (event.type === "thinking.delta") {
            this.coalescer.push("thinking", event.text, event.turnId);
            continue;
          }
          this.coalescer.flush();
          if (event.type === "turn.completed") emittedCompletion = true;
          this.hub.emit(event);
        }
      }

      this.coalescer.flush();
      if (!emittedCompletion) {
        this.hub.emit({
          type: "turn.completed",
          turnId,
          status: abortController.signal.aborted ? "interrupted" : "completed",
          timestamp: nowIso(),
        });
      }
    } catch (error) {
      this.coalescer.flush();
      if (abortController.signal.aborted) {
        if (!emittedCompletion) {
          this.hub.emit({
            type: "turn.completed",
            turnId,
            status: "interrupted",
            timestamp: nowIso(),
          });
        }
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      this.hub.emit({ type: "error", message, cause: error, timestamp: nowIso() });
      if (!emittedCompletion) {
        this.hub.emit({
          type: "turn.completed",
          turnId,
          status: "failed",
          error: message,
          timestamp: nowIso(),
        });
      }
      throw error;
    } finally {
      this.activeAbort = undefined;
      this.drainPending("Turn ended before response was received.");
    }
  }

  async respondApproval(requestId: string, decision: AgentApprovalDecision): Promise<void> {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) {
      throw new Error(`No pending Claude approval for requestId "${requestId}".`);
    }
    this.pendingApprovals.delete(requestId);
    if (decision.decision === "deny") {
      pending.resolve({
        behavior: "deny",
        message: decision.message ?? "Denied by user.",
      });
      return;
    }
    pending.resolve({
      behavior: "allow",
      updatedInput: decision.updatedInput ?? pending.input,
    });
  }

  async respondQuestion(requestId: string, answers: AgentQuestionAnswers): Promise<void> {
    const pending = this.pendingQuestions.get(requestId);
    if (!pending) {
      throw new Error(`No pending Claude question for requestId "${requestId}".`);
    }
    this.pendingQuestions.delete(requestId);
    const normalizedAnswers: Record<string, string> = {};
    for (const [key, value] of Object.entries(answers)) {
      normalizedAnswers[key] = Array.isArray(value) ? value.join(", ") : String(value);
    }
    pending.resolve({
      behavior: "allow",
      updatedInput: { ...pending.input, answers: normalizedAnswers },
    });
  }

  async interrupt(): Promise<void> {
    this.activeAbort?.abort();
    this.drainPending("Interrupted by user.");
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.activeAbort?.abort();
    this.coalescer.dispose();
    this.drainPending("Session closed.");
    this.hub.emit({
      type: "session.closed",
      sessionId: this.sessionId,
      timestamp: nowIso(),
    });
    this.hub.close();
  }

  emitStarted(): void {
    this.hub.emit({
      type: "session.started",
      sessionId: this.sessionId,
      provider: "claude",
      ...(this.options.model ? { model: this.options.model } : {}),
      timestamp: nowIso(),
    });
  }

  private drainPending(reason: string): void {
    for (const [id, pending] of this.pendingApprovals) {
      this.pendingApprovals.delete(id);
      pending.resolve({ behavior: "deny", message: reason });
    }
    for (const [id, pending] of this.pendingQuestions) {
      this.pendingQuestions.delete(id);
      pending.resolve({ behavior: "deny", message: reason });
    }
  }
}

export function createClaudeConnector(
  config: ClaudeConnectorConfig = {},
): AgentConnector<ClaudeSessionOptions> {
  const queryFn: ClaudeQueryFn =
    config.queryFn ??
    ((params) => query({ prompt: params.prompt, options: params.options }));

  return {
    provider: "claude",
    probe(binaryPath?: string): Promise<BinaryProbeResult> {
      return probeBinary(binaryPath ?? config.defaultBinaryPath ?? "claude", ["--version"]);
    },
    async startSession(options: ClaudeSessionOptions): Promise<AgentSession> {
      const merged: ClaudeSessionOptions = {
        ...options,
        ...(options.binaryPath ?? config.defaultBinaryPath
          ? { binaryPath: options.binaryPath ?? config.defaultBinaryPath }
          : {}),
      };
      const session = new ClaudeSession(merged, queryFn);
      session.emitStarted();
      return session;
    },
  };
}

export {
  extractClaudeUsage,
  mapClaudePermissionMode,
  normalizeClaudeMessage,
  parseClaudeAskUserQuestions,
} from "./normalize.ts";

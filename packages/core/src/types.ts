export type AgentProviderKind = "claude" | "codex" | "acp";

export type AgentApprovalPolicy = "on-request" | "auto-edit" | "never" | "read-only";

export type AgentReasoningEffort = "low" | "medium" | "high" | "xhigh";

export interface AgentAttachment {
  readonly kind: "image" | "file";
  /** Local filesystem path (preferred for local desktop/CLI runners). */
  readonly path?: string;
  /** Optional inline base64 payload when no file path is provided. */
  readonly dataBase64?: string;
  readonly mimeType?: string;
  readonly name?: string;
}

export interface AgentQuestionOption {
  readonly label: string;
  readonly description?: string;
}

export interface AgentQuestionItem {
  readonly id: string;
  readonly header?: string;
  readonly question: string;
  readonly options?: ReadonlyArray<AgentQuestionOption>;
  readonly multiSelect?: boolean;
}

/** Map of question id (or question text) -> selected option label(s) or free-text answer. */
export type AgentQuestionAnswers = Readonly<Record<string, string | ReadonlyArray<string>>>;

export interface AgentModelInfo {
  readonly id: string;
  readonly label: string;
  readonly supportsEffort?: boolean;
  readonly defaultEffort?: AgentReasoningEffort;
}

export interface AgentSessionOptions {
  /** Working directory (typically an isolated git worktree for an issue). */
  readonly cwd: string;
  /** Optional provider-specific model identifier. */
  readonly model?: string;
  /** Optional reasoning/thinking effort level. */
  readonly effort?: AgentReasoningEffort;
  /** Approval / permission policy for tool executions. Defaults to "on-request". */
  readonly approvalPolicy?: AgentApprovalPolicy;
  /** Optional provider session/thread ID to resume an existing conversation. */
  readonly resumeSessionId?: string;
  /** Optional system or developer instructions injected at session start. */
  readonly systemPrompt?: string;
  /** Optional path to the CLI binary override. */
  readonly binaryPath?: string;
  /** Optional extra CLI flags passed to the underlying binary. */
  readonly extraArgs?: ReadonlyArray<string>;
  /** Optional environment overrides (e.g. ANTHROPIC_API_KEY / OPENAI_API_KEY). */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Optional debounce window in ms to coalesce tiny text/thinking deltas (0 disables). */
  readonly coalesceMs?: number;
}

export interface AgentTurnInput {
  readonly prompt: string;
  readonly model?: string;
  readonly effort?: AgentReasoningEffort;
  readonly attachments?: ReadonlyArray<AgentAttachment>;
}

export interface AgentApprovalDecision {
  readonly decision: "approve" | "approve-session" | "deny";
  readonly message?: string;
  readonly updatedInput?: Record<string, unknown>;
}

export interface AgentTokenUsage {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly thinkingTokens?: number;
  readonly cacheReadTokens?: number;
  readonly cacheWriteTokens?: number;
  readonly contextWindow?: number;
  readonly totalCostUsd?: number;
}

export type AgentEvent =
  | {
      readonly type: "session.started";
      readonly sessionId: string;
      readonly provider: AgentProviderKind;
      readonly model?: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "turn.started";
      readonly turnId: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "text.delta";
      readonly turnId?: string;
      readonly text: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "thinking.delta";
      readonly turnId?: string;
      readonly text: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "tool.started";
      readonly turnId?: string;
      readonly toolCallId: string;
      readonly name: string;
      readonly input?: unknown;
      readonly timestamp: string;
    }
  | {
      readonly type: "tool.updated";
      readonly turnId?: string;
      readonly toolCallId: string;
      readonly output?: unknown;
      readonly status?: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "tool.completed";
      readonly turnId?: string;
      readonly toolCallId: string;
      readonly output?: unknown;
      readonly isError?: boolean;
      readonly timestamp: string;
    }
  | {
      readonly type: "approval.requested";
      readonly requestId: string;
      readonly toolName: string;
      readonly input?: unknown;
      readonly reason?: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "question.requested";
      readonly requestId: string;
      readonly questions: ReadonlyArray<AgentQuestionItem>;
      readonly timestamp: string;
    }
  | {
      readonly type: "usage.updated";
      readonly turnId?: string;
      readonly usage: AgentTokenUsage;
      readonly timestamp: string;
    }
  | {
      readonly type: "turn.completed";
      readonly turnId?: string;
      readonly status: "completed" | "interrupted" | "failed";
      readonly resultText?: string;
      readonly error?: string;
      readonly usage?: AgentTokenUsage;
      readonly timestamp: string;
    }
  | {
      readonly type: "session.closed";
      readonly sessionId: string;
      readonly reason?: string;
      readonly timestamp: string;
    }
  | {
      readonly type: "error";
      readonly message: string;
      readonly cause?: unknown;
      readonly timestamp: string;
    };

export type AgentEventListener = (event: AgentEvent) => void;

export interface AgentSession {
  readonly id: string;
  readonly provider: AgentProviderKind;
  readonly cwd: string;
  /** Subscribe to normalized session events. Returns an unsubscribe function. */
  subscribe(listener: AgentEventListener): () => void;
  /** Start a new turn and resolve once that turn finishes (or fails/interrupts). */
  sendTurn(input: AgentTurnInput): Promise<void>;
  /** Optional mid-turn steering message supported by providers like Codex. */
  steer?(prompt: string): Promise<void>;
  /** Respond to a pending `approval.requested` event by its `requestId`. */
  respondApproval(requestId: string, decision: AgentApprovalDecision): Promise<void>;
  /** Respond to a pending `question.requested` event by its `requestId`. */
  respondQuestion(requestId: string, answers: AgentQuestionAnswers): Promise<void>;
  /** Optional context compaction supported by providers like Codex. */
  compact?(): Promise<void>;
  /** Interrupt the currently running turn, if any. */
  interrupt(): Promise<void>;
  /** Gracefully terminate the underlying agent process and close the session. */
  close(): Promise<void>;
}

export interface BinaryProbeResult {
  readonly available: boolean;
  readonly binary: string;
  readonly resolvedPath?: string;
  readonly version?: string;
  readonly semver?: string;
  readonly meetsMinVersion?: boolean;
  readonly error?: string;
}

export interface AgentConnector<
  Options extends AgentSessionOptions = AgentSessionOptions,
> {
  readonly provider: AgentProviderKind;
  /** Check whether the underlying local CLI binary is installed and reachable. */
  probe(binaryPath?: string): Promise<BinaryProbeResult>;
  /** Start or resume an interactive coding agent session. */
  startSession(options: Options): Promise<AgentSession>;
}

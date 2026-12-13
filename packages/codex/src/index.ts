import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import {
  type AgentApprovalDecision,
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
  buildCodexTurnInput,
  codexAppServerArgs,
  mapCodexApprovalDecision,
  mapCodexApprovalPolicy,
  mapCodexSandboxMode,
  normalizeCodexNotification,
  parseCodexUserInputQuestions,
} from "./normalize.ts";

export interface CodexConnectorConfig {
  /** Default path to the `codex` CLI binary. */
  readonly defaultBinaryPath?: string;
  /** Client identifier reported in `initialize.clientInfo`. */
  readonly clientName?: string;
  readonly clientVersion?: string;
}

export interface CodexSessionOptions extends AgentSessionOptions {
  /** Override the exact argv passed to the spawned process (primarily for testing). */
  readonly spawnArgsOverride?: ReadonlyArray<string>;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
}

interface PendingServerRequest {
  readonly rpcId: string | number;
  readonly method: string;
}

const APPROVAL_REQUEST_METHODS = new Set([
  "item/commandExecution/requestApproval",
  "item/fileChange/requestApproval",
  "execCommandApproval",
  "applyPatchApproval",
]);

const USER_INPUT_REQUEST_METHOD = "item/tool/requestUserInput";

class CodexSession implements AgentSession {
  readonly provider = "codex" as const;
  readonly cwd: string;
  private readonly defaultEffort: CodexSessionOptions["effort"];
  private threadId = "";
  private activeTurnId: string | undefined;
  private activeTurnWaiter:
    | { readonly resolve: () => void; readonly reject: (error: Error) => void }
    | undefined;
  private readonly hub = new EventHub<AgentEvent>();
  private readonly coalescer: TextDeltaCoalescer;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pendingRpc = new Map<number, PendingRpc>();
  private readonly pendingApprovals = new Map<string, PendingServerRequest>();
  private readonly pendingQuestions = new Map<string, PendingServerRequest>();
  private nextRpcId = 1;
  private closed = false;

  private constructor(
    child: ChildProcessWithoutNullStreams,
    cwd: string,
    defaultEffort: CodexSessionOptions["effort"],
    coalesceMs: number,
  ) {
    this.child = child;
    this.cwd = cwd;
    this.defaultEffort = defaultEffort;
    this.coalescer = new TextDeltaCoalescer(coalesceMs, (delta) => {
      this.hub.emit({
        type: delta.kind === "text" ? "text.delta" : "thinking.delta",
        ...(delta.turnId ? { turnId: delta.turnId } : {}),
        text: delta.text,
        timestamp: nowIso(),
      });
    });
    this.attachStdio();
  }

  static async create(
    options: CodexSessionOptions,
    config: CodexConnectorConfig,
  ): Promise<CodexSession> {
    const binary = options.binaryPath ?? config.defaultBinaryPath ?? "codex";
    const args = options.spawnArgsOverride
      ? [...options.spawnArgsOverride]
      : codexAppServerArgs(options.extraArgs);

    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const session = new CodexSession(child, options.cwd, options.effort, options.coalesceMs ?? 0);
    try {
      await session.rpcRequest("initialize", {
        clientInfo: {
          name: config.clientName ?? "agent-connectors",
          version: config.clientVersion ?? "0.1.0",
        },
        capabilities: { experimentalApi: true },
      });
      session.rpcNotify("initialized", {});

      const approvalPolicy = mapCodexApprovalPolicy(options.approvalPolicy);
      const sandbox = mapCodexSandboxMode(options.approvalPolicy);

      const threadResp = options.resumeSessionId
        ? await session.rpcRequest("thread/resume", {
            threadId: options.resumeSessionId,
            cwd: options.cwd,
            approvalPolicy,
            sandbox,
            ...(options.model ? { model: options.model } : {}),
            ...(options.systemPrompt ? { developerInstructions: options.systemPrompt } : {}),
          })
        : await session.rpcRequest("thread/start", {
            cwd: options.cwd,
            approvalPolicy,
            sandbox,
            ...(options.model ? { model: options.model } : {}),
            ...(options.systemPrompt ? { developerInstructions: options.systemPrompt } : {}),
          });

      const threadRec =
        threadResp && typeof threadResp === "object"
          ? ((threadResp as Record<string, unknown>).thread as Record<string, unknown> | undefined)
          : undefined;
      session.threadId =
        typeof threadRec?.id === "string"
          ? threadRec.id
          : options.resumeSessionId ?? "codex-thread";

      session.hub.emit({
        type: "session.started",
        sessionId: session.threadId,
        provider: "codex",
        ...(options.model ? { model: options.model } : {}),
        timestamp: nowIso(),
      });

      return session;
    } catch (error) {
      await session.close();
      throw error;
    }
  }

  get id(): string {
    return this.threadId;
  }

  subscribe(listener: AgentEventListener): () => void {
    return this.hub.subscribe(listener);
  }

  async sendTurn(input: AgentTurnInput): Promise<void> {
    if (this.closed) throw new Error("CodexSession is already closed.");
    if (this.activeTurnWaiter) throw new Error("A turn is already in progress on this CodexSession.");

    const turnDone = new Promise<void>((resolve, reject) => {
      this.activeTurnWaiter = { resolve, reject };
    });

    try {
      const effort = input.effort ?? this.defaultEffort;
      const resp = await this.rpcRequest("turn/start", {
        threadId: this.threadId,
        input: buildCodexTurnInput(input.prompt, input.attachments),
        ...(input.model ? { model: input.model } : {}),
        ...(effort ? { effort } : {}),
      });
      const turnRec =
        resp && typeof resp === "object"
          ? ((resp as Record<string, unknown>).turn as Record<string, unknown> | undefined)
          : undefined;
      if (typeof turnRec?.id === "string") {
        this.activeTurnId = turnRec.id;
      }
    } catch (error) {
      this.activeTurnWaiter = undefined;
      throw error;
    }

    await turnDone;
  }

  async steer(prompt: string): Promise<void> {
    if (this.closed || !this.activeTurnId) {
      throw new Error("Cannot steer CodexSession when no turn is active.");
    }
    await this.rpcRequest("turn/steer", {
      threadId: this.threadId,
      expectedTurnId: this.activeTurnId,
      input: [{ type: "text", text: prompt }],
    });
  }

  async compact(): Promise<void> {
    if (this.closed) throw new Error("CodexSession is already closed.");
    await this.rpcRequest("thread/compact/start", { threadId: this.threadId });
  }

  async respondApproval(requestId: string, decision: AgentApprovalDecision): Promise<void> {
    const pending = this.pendingApprovals.get(requestId);
    if (!pending) {
      throw new Error(`No pending Codex approval for requestId "${requestId}".`);
    }
    this.pendingApprovals.delete(requestId);
    this.writeJson({
      jsonrpc: "2.0",
      id: pending.rpcId,
      result: { decision: mapCodexApprovalDecision(decision) },
    });
  }

  async respondQuestion(requestId: string, answers: AgentQuestionAnswers): Promise<void> {
    const pending = this.pendingQuestions.get(requestId);
    if (!pending) {
      throw new Error(`No pending Codex question for requestId "${requestId}".`);
    }
    this.pendingQuestions.delete(requestId);

    const formatted: Record<string, { readonly answers: ReadonlyArray<string> }> = {};
    for (const [id, value] of Object.entries(answers)) {
      formatted[id] = {
        answers: Array.isArray(value) ? value.map(String) : [String(value)],
      };
    }
    this.writeJson({
      jsonrpc: "2.0",
      id: pending.rpcId,
      result: { answers: formatted },
    });
  }

  async interrupt(): Promise<void> {
    if (this.closed || !this.activeTurnId) return;
    await this.rpcRequest("turn/interrupt", {
      threadId: this.threadId,
      turnId: this.activeTurnId,
    });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    this.coalescer.dispose();
    for (const [, pending] of this.pendingRpc) {
      pending.reject(new Error("CodexSession closed."));
    }
    this.pendingRpc.clear();
    this.pendingApprovals.clear();
    this.pendingQuestions.clear();

    const waiter = this.activeTurnWaiter;
    this.activeTurnWaiter = undefined;
    waiter?.resolve();

    if (!this.child.killed) {
      this.child.stdin.end();
      this.child.kill("SIGTERM");
    }

    this.hub.emit({
      type: "session.closed",
      sessionId: this.threadId,
      timestamp: nowIso(),
    });
    this.hub.close();
  }

  private attachStdio(): void {
    const rl = createInterface({ input: this.child.stdout });
    rl.on("line", (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(trimmed) as Record<string, unknown>;
      } catch {
        return;
      }
      this.handleMessage(msg);
    });

    this.child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text) {
        this.coalescer.flush();
        this.hub.emit({ type: "error", message: text, timestamp: nowIso() });
      }
    });

    this.child.on("exit", (code, signal) => {
      this.coalescer.flush();
      const err = new Error(
        `codex app-server exited (code=${code ?? "null"}, signal=${signal ?? "null"})`,
      );
      for (const [, pending] of this.pendingRpc) pending.reject(err);
      this.pendingRpc.clear();
      if (this.activeTurnWaiter) {
        const waiter = this.activeTurnWaiter;
        this.activeTurnWaiter = undefined;
        waiter.reject(err);
      }
      if (!this.closed) {
        this.closed = true;
        this.hub.emit({
          type: "session.closed",
          sessionId: this.threadId,
          reason: err.message,
          timestamp: nowIso(),
        });
        this.hub.close();
      }
    });
  }

  private handleMessage(msg: Record<string, unknown>): void {
    const hasId = typeof msg.id === "number" || typeof msg.id === "string";
    const method = typeof msg.method === "string" ? msg.method : undefined;

    if (hasId && !method && typeof msg.id === "number") {
      const pending = this.pendingRpc.get(msg.id);
      if (!pending) return;
      this.pendingRpc.delete(msg.id);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(
          new Error(typeof errObj.message === "string" ? errObj.message : "JSON-RPC error"),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (hasId && method) {
      this.coalescer.flush();
      const rpcId = msg.id as string | number;
      if (method === USER_INPUT_REQUEST_METHOD) {
        const requestId = String(rpcId);
        const questions = parseCodexUserInputQuestions(msg.params);
        this.pendingQuestions.set(requestId, { rpcId, method });
        this.hub.emit({
          type: "question.requested",
          requestId,
          questions,
          timestamp: nowIso(),
        });
      } else if (APPROVAL_REQUEST_METHODS.has(method)) {
        const requestId = String(rpcId);
        const params =
          msg.params && typeof msg.params === "object"
            ? (msg.params as Record<string, unknown>)
            : undefined;
        this.pendingApprovals.set(requestId, { rpcId, method });
        this.hub.emit({
          type: "approval.requested",
          requestId,
          toolName: method,
          input: msg.params,
          ...(typeof params?.reason === "string" ? { reason: params.reason } : {}),
          timestamp: nowIso(),
        });
      } else {
        this.writeJson({
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32601, message: `Unhandled client method: ${method}` },
        });
      }
      return;
    }

    if (method) {
      const events = normalizeCodexNotification(method, msg.params);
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
        if (event.type === "turn.started") {
          this.activeTurnId = event.turnId;
        }
        this.hub.emit(event);
        if (event.type === "turn.completed") {
          this.activeTurnId = undefined;
          const waiter = this.activeTurnWaiter;
          this.activeTurnWaiter = undefined;
          waiter?.resolve();
        }
      }
    }
  }

  private rpcRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = this.nextRpcId++;
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(id, { resolve, reject });
      this.writeJson({ jsonrpc: "2.0", id, method, params });
    });
  }

  private rpcNotify(method: string, params: Record<string, unknown>): void {
    this.writeJson({ jsonrpc: "2.0", method, params });
  }

  private writeJson(payload: Record<string, unknown>): void {
    if (this.child.stdin.writable) {
      this.child.stdin.write(`${JSON.stringify(payload)}\n`);
    }
  }
}

export function createCodexConnector(
  config: CodexConnectorConfig = {},
): AgentConnector<CodexSessionOptions> {
  return {
    provider: "codex",
    probe(binaryPath?: string): Promise<BinaryProbeResult> {
      return probeBinary(binaryPath ?? config.defaultBinaryPath ?? "codex", ["--version"]);
    },
    startSession(options: CodexSessionOptions): Promise<AgentSession> {
      return CodexSession.create(options, config);
    },
  };
}

export {
  buildCodexTurnInput,
  codexAppServerArgs,
  mapCodexApprovalDecision,
  mapCodexApprovalPolicy,
  mapCodexSandboxMode,
  normalizeCodexNotification,
  parseCodexUserInputQuestions,
} from "./normalize.ts";

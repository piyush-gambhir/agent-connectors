import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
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
import { normalizeAcpSessionUpdate } from "./normalize.ts";

export interface AcpConnectorConfig {
  /** Executable command for the ACP-compatible CLI agent. */
  readonly binary: string;
  /** Default arguments to launch the CLI in ACP stdio mode (e.g. `["acp"]`). */
  readonly defaultArgs?: ReadonlyArray<string>;
  readonly clientName?: string;
  readonly clientVersion?: string;
}

export interface AcpSessionOptions extends AgentSessionOptions {
  /** Protocol version advertised during ACP `initialize`. Defaults to 1. */
  readonly protocolVersion?: number;
}

interface PendingRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (reason: Error) => void;
}

interface PendingPermission {
  readonly rpcId: string | number;
  readonly options: ReadonlyArray<{ readonly optionId: string; readonly kind?: string }>;
}

class AcpSession implements AgentSession {
  readonly provider = "acp" as const;
  readonly cwd: string;
  private sessionId = "";
  private activeTurnId: string | undefined;
  private readonly hub = new EventHub<AgentEvent>();
  private readonly coalescer: TextDeltaCoalescer;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly pendingRpc = new Map<number, PendingRpc>();
  private readonly pendingPermissions = new Map<string, PendingPermission>();
  private nextRpcId = 1;
  private closed = false;

  private constructor(child: ChildProcessWithoutNullStreams, cwd: string, coalesceMs: number) {
    this.child = child;
    this.cwd = cwd;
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

  static async create(options: AcpSessionOptions, config: AcpConnectorConfig): Promise<AcpSession> {
    const binary = options.binaryPath ?? config.binary;
    const args = [...(config.defaultArgs ?? []), ...(options.extraArgs ?? [])];
    const child = spawn(binary, args, {
      cwd: options.cwd,
      env: options.env ? { ...process.env, ...options.env } : process.env,
      stdio: ["pipe", "pipe", "pipe"],
    });

    const session = new AcpSession(child, options.cwd, options.coalesceMs ?? 0);
    try {
      await session.rpcRequest("initialize", {
        protocolVersion: options.protocolVersion ?? 1,
        clientInfo: {
          name: config.clientName ?? "agent-connectors",
          version: config.clientVersion ?? "0.1.0",
        },
        clientCapabilities: {},
      });

      const resp = options.resumeSessionId
        ? await session.rpcRequest("session/resume", {
            sessionId: options.resumeSessionId,
            cwd: options.cwd,
          })
        : await session.rpcRequest("session/new", {
            cwd: options.cwd,
            mcpServers: [],
          });

      const rec = resp && typeof resp === "object" ? (resp as Record<string, unknown>) : undefined;
      session.sessionId =
        typeof rec?.sessionId === "string"
          ? rec.sessionId
          : options.resumeSessionId ?? randomUUID();

      session.hub.emit({
        type: "session.started",
        sessionId: session.sessionId,
        provider: "acp",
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
    return this.sessionId;
  }

  subscribe(listener: AgentEventListener): () => void {
    return this.hub.subscribe(listener);
  }

  async sendTurn(input: AgentTurnInput): Promise<void> {
    if (this.closed) throw new Error("AcpSession is already closed.");
    if (this.activeTurnId) throw new Error("A turn is already in progress on this AcpSession.");

    const turnId = randomUUID();
    this.activeTurnId = turnId;
    this.hub.emit({ type: "turn.started", turnId, timestamp: nowIso() });

    try {
      const result = await this.rpcRequest("session/prompt", {
        sessionId: this.sessionId,
        prompt: [{ type: "text", text: input.prompt }],
      });
      this.coalescer.flush();
      const rec =
        result && typeof result === "object" ? (result as Record<string, unknown>) : undefined;
      const stopReason = typeof rec?.stopReason === "string" ? rec.stopReason : "end_turn";
      this.hub.emit({
        type: "turn.completed",
        turnId,
        status: stopReason === "cancelled" ? "interrupted" : "completed",
        timestamp: nowIso(),
      });
    } catch (error) {
      this.coalescer.flush();
      const message = error instanceof Error ? error.message : String(error);
      this.hub.emit({ type: "error", message, cause: error, timestamp: nowIso() });
      this.hub.emit({
        type: "turn.completed",
        turnId,
        status: "failed",
        error: message,
        timestamp: nowIso(),
      });
      throw error;
    } finally {
      this.activeTurnId = undefined;
    }
  }

  async respondApproval(requestId: string, decision: AgentApprovalDecision): Promise<void> {
    const pending = this.pendingPermissions.get(requestId);
    if (!pending) {
      throw new Error(`No pending ACP permission request for requestId "${requestId}".`);
    }
    this.pendingPermissions.delete(requestId);

    if (decision.decision === "deny") {
      const rejectOpt = pending.options.find(
        (o) => o.kind === "reject_once" || o.kind === "reject_always",
      );
      this.writeJson({
        jsonrpc: "2.0",
        id: pending.rpcId,
        result: {
          outcome: rejectOpt
            ? { outcome: "selected", optionId: rejectOpt.optionId }
            : { outcome: "cancelled" },
        },
      });
      return;
    }

    const desiredKind = decision.decision === "approve-session" ? "allow_always" : "allow_once";
    const chosen =
      pending.options.find((o) => o.kind === desiredKind) ??
      pending.options.find((o) => o.kind?.startsWith("allow")) ??
      pending.options[0];

    this.writeJson({
      jsonrpc: "2.0",
      id: pending.rpcId,
      result: {
        outcome: chosen
          ? { outcome: "selected", optionId: chosen.optionId }
          : { outcome: "cancelled" },
      },
    });
  }

  async respondQuestion(requestId: string, _answers: AgentQuestionAnswers): Promise<void> {
    throw new Error(`No pending ACP question for requestId "${requestId}".`);
  }

  async interrupt(): Promise<void> {
    if (this.closed || !this.activeTurnId) return;
    this.rpcNotify("session/cancel", { sessionId: this.sessionId });
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;

    this.coalescer.dispose();
    for (const [, pending] of this.pendingRpc) {
      pending.reject(new Error("AcpSession closed."));
    }
    this.pendingRpc.clear();
    this.pendingPermissions.clear();

    if (!this.child.killed) {
      this.child.stdin.end();
      this.child.kill("SIGTERM");
    }

    this.hub.emit({
      type: "session.closed",
      sessionId: this.sessionId,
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
      if (text) this.hub.emit({ type: "error", message: text, timestamp: nowIso() });
    });

    this.child.on("exit", (code, signal) => {
      const err = new Error(`ACP agent exited (code=${code ?? "null"}, signal=${signal ?? "null"})`);
      for (const [, pending] of this.pendingRpc) pending.reject(err);
      this.pendingRpc.clear();
      if (!this.closed) {
        this.closed = true;
        this.hub.emit({
          type: "session.closed",
          sessionId: this.sessionId,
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
          new Error(typeof errObj.message === "string" ? errObj.message : "ACP JSON-RPC error"),
        );
      } else {
        pending.resolve(msg.result);
      }
      return;
    }

    if (hasId && method) {
      const rpcId = msg.id as string | number;
      if (method === "session/request_permission") {
        const params =
          msg.params && typeof msg.params === "object"
            ? (msg.params as Record<string, unknown>)
            : undefined;
        const toolCall =
          params?.toolCall && typeof params.toolCall === "object"
            ? (params.toolCall as Record<string, unknown>)
            : undefined;
        const rawOptions = Array.isArray(params?.options) ? params.options : [];
        const options = rawOptions
          .filter((o): o is Record<string, unknown> => Boolean(o && typeof o === "object"))
          .map((o) => ({
            optionId: String(o.optionId ?? ""),
            ...(typeof o.kind === "string" ? { kind: o.kind } : {}),
          }))
          .filter((o) => o.optionId.length > 0);

        const requestId = String(rpcId);
        this.pendingPermissions.set(requestId, { rpcId, options });
        this.hub.emit({
          type: "approval.requested",
          requestId,
          toolName: typeof toolCall?.title === "string" ? toolCall.title : "tool",
          input: toolCall?.rawInput ?? params,
          timestamp: nowIso(),
        });
      } else {
        this.writeJson({
          jsonrpc: "2.0",
          id: rpcId,
          error: { code: -32601, message: `Unhandled ACP client method: ${method}` },
        });
      }
      return;
    }

    if (method === "session/update") {
      for (const event of normalizeAcpSessionUpdate(msg.params, this.activeTurnId)) {
        if (event.type === "text.delta") {
          this.coalescer.push("text", event.text, event.turnId);
          continue;
        }
        if (event.type === "thinking.delta") {
          this.coalescer.push("thinking", event.text, event.turnId);
          continue;
        }
        this.coalescer.flush();
        this.hub.emit(event);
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

export function createAcpConnector(config: AcpConnectorConfig): AgentConnector<AcpSessionOptions> {
  return {
    provider: "acp",
    probe(binaryPath?: string): Promise<BinaryProbeResult> {
      return probeBinary(binaryPath ?? config.binary, ["--version"]);
    },
    startSession(options: AcpSessionOptions): Promise<AgentSession> {
      return AcpSession.create(options, config);
    },
  };
}

export { normalizeAcpSessionUpdate } from "./normalize.ts";

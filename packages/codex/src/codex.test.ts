import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@agent-connectors/core";
import { codexAppServerArgs, createCodexConnector, mapCodexApprovalPolicy } from "./index.ts";

const MOCK_CODEX_PEER = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "mock-codex/0.1" } });
  } else if (msg.method === "thread/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-1" } } });
  } else if (msg.method === "turn/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1", status: "inProgress" } } });
    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-1", turn: { id: "turn-1" } } });
    send({ jsonrpc: "2.0", id: "appr-1", method: "item/commandExecution/requestApproval", params: { command: "ls", reason: "List files" } });
  } else if (msg.id === "appr-1") {
    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { turnId: "turn-1", delta: "Done: " + msg.result.decision } });
    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-1", turn: { id: "turn-1", status: "completed" } } });
  }
});
`;

describe("@agent-connectors/codex", () => {
  it("builds app-server args with unload delay unless strict-config is passed", () => {
    assert.deepEqual(codexAppServerArgs(), ["app-server", "-c", "thread_unload_delay_secs=0"]);
    assert.deepEqual(codexAppServerArgs(["--strict-config"]), ["app-server", "--strict-config"]);
    assert.equal(mapCodexApprovalPolicy("read-only"), "untrusted");
  });

  it("completes initialize, thread/start, approval roundtrip, and streaming turn over stdio", async () => {
    const connector = createCodexConnector();
    const session = await connector.startSession({
      cwd: process.cwd(),
      binaryPath: process.execPath,
      spawnArgsOverride: ["-e", MOCK_CODEX_PEER],
    });

    assert.equal(session.id, "thr-1");

    const events: AgentEvent[] = [];
    session.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        void session.respondApproval(ev.requestId, { decision: "approve" });
      }
    });

    await session.sendTurn({ prompt: "List files" });

    const delta = events.find((e) => e.type === "text.delta");
    assert.equal(delta?.text, "Done: accept");

    const done = events.find((e) => e.type === "turn.completed");
    assert.equal(done?.status, "completed");

    await session.close();
  });
});

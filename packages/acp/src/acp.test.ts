import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@agent-connectors/core";
import { createAcpConnector } from "./index.ts";

const MOCK_ACP_AGENT = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

let promptRpcId = null;

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === "session/new") {
    send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "acp-sess-1" } });
  } else if (msg.method === "session/prompt") {
    promptRpcId = msg.id;
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "acp-sess-1", update: { sessionUpdate: "tool_call", toolCallId: "tc-1", title: "edit_file" } },
    });
    send({
      jsonrpc: "2.0",
      id: "perm-1",
      method: "session/request_permission",
      params: {
        sessionId: "acp-sess-1",
        toolCall: { toolCallId: "tc-1", title: "edit_file" },
        options: [{ optionId: "opt-allow", kind: "allow_once" }, { optionId: "opt-deny", kind: "reject_once" }],
      },
    });
  } else if (msg.id === "perm-1") {
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "acp-sess-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Selected " + msg.result.outcome.optionId } } },
    });
    send({
      jsonrpc: "2.0",
      method: "session/update",
      params: { sessionId: "acp-sess-1", update: { sessionUpdate: "tool_call_update", toolCallId: "tc-1", status: "completed", rawOutput: "ok" } },
    });
    send({ jsonrpc: "2.0", id: promptRpcId, result: { stopReason: "end_turn" } });
  }
});
`;

describe("@agent-connectors/acp", () => {
  it("completes ACP initialize, session/new, permission roundtrip, and updates", async () => {
    const connector = createAcpConnector({
      binary: process.execPath,
      defaultArgs: ["-e", MOCK_ACP_AGENT],
    });

    const session = await connector.startSession({ cwd: process.cwd() });
    assert.equal(session.id, "acp-sess-1");

    const events: AgentEvent[] = [];
    session.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "approval.requested") {
        void session.respondApproval(ev.requestId, { decision: "approve" });
      }
    });

    await session.sendTurn({ prompt: "Edit file" });

    assert.equal(
      events.find((e) => e.type === "text.delta")?.text,
      "Selected opt-allow",
    );
    assert.ok(events.some((e) => e.type === "tool.started" && e.toolCallId === "tc-1"));
    assert.ok(events.some((e) => e.type === "tool.completed" && e.toolCallId === "tc-1"));
    assert.equal(events.find((e) => e.type === "turn.completed")?.status, "completed");

    await session.close();
  });
});

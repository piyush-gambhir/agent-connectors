import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { AgentEvent } from "@agent-connectors/core";
import {
  buildCodexTurnInput,
  codexAppServerArgs,
  createCodexConnector,
  mapCodexApprovalPolicy,
} from "./index.ts";

const MOCK_CODEX_PEER = `
const readline = require("node:readline");
const rl = readline.createInterface({ input: process.stdin });
const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");

rl.on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { userAgent: "mock-codex/0.155.0" } });
  } else if (msg.method === "thread/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { thread: { id: "thr-1" } } });
  } else if (msg.method === "thread/compact/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  } else if (msg.method === "turn/start") {
    send({ jsonrpc: "2.0", id: msg.id, result: { turn: { id: "turn-1", status: "inProgress" } } });
    send({ jsonrpc: "2.0", method: "turn/started", params: { threadId: "thr-1", turn: { id: "turn-1" } } });
    send({
      jsonrpc: "2.0",
      id: "q-1",
      method: "item/tool/requestUserInput",
      params: { questions: [{ id: "env", question: "Target env?", options: [{ label: "staging" }] }] },
    });
  } else if (msg.id === "q-1") {
    const picked = msg.result.answers.env.answers[0];
    send({ jsonrpc: "2.0", id: "appr-1", method: "item/commandExecution/requestApproval", params: { command: "deploy " + picked, reason: "Run deploy" } });
  } else if (msg.id === "appr-1") {
    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { turnId: "turn-1", delta: "Done: " } });
    send({ jsonrpc: "2.0", method: "item/agentMessage/delta", params: { turnId: "turn-1", delta: msg.result.decision } });
    send({ jsonrpc: "2.0", method: "turn/completed", params: { threadId: "thr-1", turn: { id: "turn-1", status: "completed" } } });
  }
});
`;

describe("@agent-connectors/codex", () => {
  it("builds app-server args with semver strict-config guard and formats attachments", () => {
    assert.deepEqual(codexAppServerArgs(), ["app-server", "-c", "thread_unload_delay_secs=0"]);
    assert.deepEqual(codexAppServerArgs(["--strict-config"], "0.153.0"), ["app-server", "--strict-config"]);
    assert.deepEqual(codexAppServerArgs(["--strict-config"], "0.154.0"), [
      "app-server",
      "-c",
      "thread_unload_delay_secs=0",
      "--strict-config",
    ]);
    assert.equal(mapCodexApprovalPolicy("read-only"), "untrusted");

    const turnInput = buildCodexTurnInput("Check screenshot", [
      { kind: "image", path: "/tmp/ui.png" },
    ]);
    assert.deepEqual(turnInput, [
      { type: "text", text: "Check screenshot" },
      { type: "localImage", path: "/tmp/ui.png" },
    ]);
  });

  it("completes initialize, question + approval roundtrips, coalesced deltas, and compact", async () => {
    const connector = createCodexConnector();
    const session = await connector.startSession({
      cwd: process.cwd(),
      binaryPath: process.execPath,
      spawnArgsOverride: ["-e", MOCK_CODEX_PEER],
      coalesceMs: 50,
    });

    assert.equal(session.id, "thr-1");

    const events: AgentEvent[] = [];
    session.subscribe((ev) => {
      events.push(ev);
      if (ev.type === "question.requested") {
        void session.respondQuestion(ev.requestId, { env: "staging" });
      }
      if (ev.type === "approval.requested") {
        void session.respondApproval(ev.requestId, { decision: "approve" });
      }
    });

    await session.sendTurn({ prompt: "Deploy app" });

    const textDeltas = events.filter((e) => e.type === "text.delta");
    assert.equal(textDeltas.length, 1);
    assert.equal(textDeltas[0]?.text, "Done: accept");

    const done = events.find((e) => e.type === "turn.completed");
    assert.equal(done?.status, "completed");

    await session.compact?.();
    await session.close();
  });
});

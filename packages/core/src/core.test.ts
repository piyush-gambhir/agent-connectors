import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { EventHub, probeBinary } from "./index.ts";

describe("@agent-connectors/core", () => {
  it("delivers events to active subscribers and stops after unsubscribe/close", () => {
    const hub = new EventHub<string>();
    const received: string[] = [];
    const unsub = hub.subscribe((e) => received.push(e));

    hub.emit("first");
    unsub();
    hub.emit("second");
    assert.deepEqual(received, ["first"]);

    const after: string[] = [];
    hub.subscribe((e) => after.push(e));
    hub.close();
    hub.emit("third");
    assert.deepEqual(after, []);
    assert.equal(hub.listenerCount, 0);
  });

  it("probes an existing binary and reports missing binaries cleanly", async () => {
    const nodeProbe = await probeBinary(process.execPath, ["--version"]);
    assert.equal(nodeProbe.available, true);
    assert.ok(nodeProbe.version?.startsWith("v"));

    const missing = await probeBinary("definitely-not-a-real-agent-binary-xyz");
    assert.equal(missing.available, false);
    assert.ok(missing.error);
  });
});

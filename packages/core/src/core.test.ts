import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compareSemver,
  EventHub,
  parseSemver,
  probeBinary,
  TextDeltaCoalescer,
  type CoalescedDelta,
} from "./index.ts";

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

  it("coalesces rapid text deltas and flushes across kind boundaries", async () => {
    const emitted: CoalescedDelta[] = [];
    const coalescer = new TextDeltaCoalescer(20, (d) => emitted.push(d));

    coalescer.push("text", "Hel", "t1");
    coalescer.push("text", "lo ", "t1");
    coalescer.push("text", "world", "t1");
    // Switching kind flushes the buffered text delta immediately.
    coalescer.push("thinking", "hmm", "t1");
    coalescer.flush();

    assert.deepEqual(emitted, [
      { kind: "text", turnId: "t1", text: "Hello world" },
      { kind: "thinking", turnId: "t1", text: "hmm" },
    ]);
    coalescer.dispose();
  });

  it("parses/compares semver and probes local binaries with minVersion checks", async () => {
    assert.deepEqual(parseSemver("codex-cli 0.154.2"), { major: 0, minor: 154, patch: 2 });
    assert.ok(compareSemver("0.154.2", "0.154.0") > 0);
    assert.ok(compareSemver("1.0.0-beta.1", "1.0.0") < 0);

    const nodeProbe = await probeBinary(process.execPath, ["--version"], { minVersion: "18.0.0" });
    assert.equal(nodeProbe.available, true);
    assert.ok(nodeProbe.semver);
    assert.equal(nodeProbe.meetsMinVersion, true);
    assert.equal(nodeProbe.resolvedPath, process.execPath);

    const missing = await probeBinary("definitely-not-a-real-agent-binary-xyz");
    assert.equal(missing.available, false);
    assert.ok(missing.error);
  });
});

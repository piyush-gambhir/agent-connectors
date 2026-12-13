import { execFile } from "node:child_process";
import type { BinaryProbeResult } from "./types.ts";

export function probeBinary(
  binary: string,
  args: ReadonlyArray<string> = ["--version"],
  timeoutMs = 5_000,
): Promise<BinaryProbeResult> {
  return new Promise((resolve) => {
    execFile(binary, [...args], { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          available: false,
          binary,
          error: error.message,
        });
        return;
      }
      const line = `${stdout}\n${stderr}`
        .split(/\r?\n/u)
        .map((s) => s.trim())
        .find((s) => s.length > 0);
      resolve({
        available: true,
        binary,
        ...(line ? { version: line } : {}),
      });
    });
  });
}

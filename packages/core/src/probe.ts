import { execFile } from "node:child_process";
import { accessSync, constants } from "node:fs";
import path from "node:path";
import type { BinaryProbeResult } from "./types.ts";

export interface Semver {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease?: string;
}

export function parseSemver(raw: string | undefined | null): Semver | null {
  if (!raw) return null;
  const match = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/u.exec(raw);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    ...(match[4] ? { prerelease: match[4] } : {}),
  };
}

export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) return a.localeCompare(b);
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  if (pa.patch !== pb.patch) return pa.patch - pb.patch;
  if (pa.prerelease && !pb.prerelease) return -1;
  if (!pa.prerelease && pb.prerelease) return 1;
  return (pa.prerelease ?? "").localeCompare(pb.prerelease ?? "");
}

function isExecutableFile(candidate: string): boolean {
  try {
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

export function resolveExecutablePath(
  binary: string,
  envPath: string | undefined = process.env.PATH,
): string | undefined {
  if (binary.includes(path.sep) || binary.includes("/")) {
    const resolved = path.resolve(binary);
    return isExecutableFile(resolved) ? resolved : undefined;
  }
  if (!envPath) return undefined;
  for (const dir of envPath.split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, binary);
    if (isExecutableFile(candidate)) return candidate;
  }
  return undefined;
}

export function probeBinary(
  binary: string,
  args: ReadonlyArray<string> = ["--version"],
  options: { readonly timeoutMs?: number; readonly minVersion?: string } = {},
): Promise<BinaryProbeResult> {
  const timeoutMs = options.timeoutMs ?? 5_000;
  const resolvedPath = resolveExecutablePath(binary);

  return new Promise((resolve) => {
    execFile(binary, [...args], { timeout: timeoutMs }, (error, stdout, stderr) => {
      if (error) {
        resolve({
          available: false,
          binary,
          ...(resolvedPath ? { resolvedPath } : {}),
          error: error.message,
        });
        return;
      }
      const line = `${stdout}\n${stderr}`
        .split(/\r?\n/u)
        .map((s) => s.trim())
        .find((s) => s.length > 0);
      const parsed = parseSemver(line);
      const semver = parsed
        ? `${parsed.major}.${parsed.minor}.${parsed.patch}${parsed.prerelease ? `-${parsed.prerelease}` : ""}`
        : undefined;
      const meetsMinVersion =
        options.minVersion && semver
          ? compareSemver(semver, options.minVersion) >= 0
          : undefined;

      resolve({
        available: true,
        binary,
        ...(resolvedPath ? { resolvedPath } : {}),
        ...(line ? { version: line } : {}),
        ...(semver ? { semver } : {}),
        ...(meetsMinVersion !== undefined ? { meetsMinVersion } : {}),
      });
    });
  });
}

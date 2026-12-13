#!/usr/bin/env node
/**
 * Tracks upstream changes in pingdotgg/t3code against upstream.json.
 *
 * Usage:
 *   node scripts/upstream.mjs status
 *   node scripts/upstream.mjs check [--since 7d | --since YYYY-MM-DD]
 *   node scripts/upstream.mjs diff [path-filter]
 */

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(readFileSync(path.join(root, "upstream.json"), "utf8"));
const { upstream, trackedPaths, entries } = manifest;

const args = process.argv.slice(2).filter((arg) => arg !== "--");
const command = args[0] ?? "status";

function ghJson(endpoint) {
  const out = execFileSync("gh", ["api", endpoint], {
    encoding: "utf8",
    maxBuffer: 50 * 1024 * 1024,
  });
  return JSON.parse(out);
}

function matchesTrackedPath(filePath) {
  return trackedPaths.some((tracked) => filePath === tracked || filePath.startsWith(`${tracked}/`));
}

function parseSince(raw) {
  if (!raw) return null;
  const rel = /^(\d+)([dh])$/i.exec(raw.trim());
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const ms = unit === "d" ? amount * 86_400_000 : amount * 3_600_000;
    return new Date(Date.now() - ms).toISOString();
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`Invalid --since value "${raw}". Use e.g. 7d, 48h, or 2026-12-13.`);
  }
  return parsed.toISOString();
}

function printStatus() {
  console.log(`Upstream:    ${upstream.repo} (${upstream.branch})`);
  console.log(`Commit:      ${upstream.commit}`);
  console.log(`Commit date: ${upstream.commitDate}`);
  console.log(`Copied on:   ${upstream.copiedAt}`);
  console.log("\nTracked entries:");
  for (const entry of entries) {
    const sha = entry.upstreamCommit ? entry.upstreamCommit.slice(0, 11) : "n/a";
    console.log(
      `  - ${entry.localPath} [${entry.mode}] synced=${entry.copiedAt} sha=${sha}`,
    );
  }
}

function checkUpstream() {
  const sinceIndex = args.indexOf("--since");
  const sinceIso = sinceIndex >= 0 ? parseSince(args[sinceIndex + 1]) : null;

  const head = ghJson(`repos/${upstream.repo}/commits/${upstream.branch}`);
  console.log(`Recorded: ${upstream.commit.slice(0, 11)} (${upstream.commitDate}, copied ${upstream.copiedAt})`);
  console.log(`Latest:   ${head.sha.slice(0, 11)} (${head.commit.committer.date})`);

  if (!sinceIso && head.sha === upstream.commit) {
    console.log("\nUp to date: no new commits on upstream main since recorded commit.");
    return;
  }

  if (sinceIso) {
    console.log(`\nChecking commits touching tracked paths since ${sinceIso}...`);
    const seen = new Map();
    for (const tracked of trackedPaths) {
      const qs = new URLSearchParams({ sha: upstream.branch, path: tracked, since: sinceIso, per_page: "30" });
      const commits = ghJson(`repos/${upstream.repo}/commits?${qs.toString()}`);
      for (const c of commits) {
        const entry = seen.get(c.sha) ?? {
          sha: c.sha,
          date: c.commit.committer.date,
          message: c.commit.message.split("\n")[0],
          paths: new Set(),
        };
        entry.paths.add(tracked);
        seen.set(c.sha, entry);
      }
    }
    if (seen.size === 0) {
      console.log("No upstream commits touched tracked paths in that window.");
      return;
    }
    const sorted = [...seen.values()].sort((a, b) => b.date.localeCompare(a.date));
    for (const c of sorted) {
      console.log(`\n${c.sha.slice(0, 11)}  ${c.date}  ${c.message}`);
      for (const p of c.paths) console.log(`  path: ${p}`);
    }
    return;
  }

  const cmp = ghJson(`repos/${upstream.repo}/compare/${upstream.commit}...${head.sha}`);
  const relevantFiles = (cmp.files ?? []).filter((f) => matchesTrackedPath(f.filename));

  console.log(`\nTotal upstream commits ahead: ${cmp.ahead_by}`);
  console.log(`Tracked files changed:        ${relevantFiles.length}`);

  if (relevantFiles.length === 0) {
    console.log("\nNone of the tracked connector paths changed since the recorded commit.");
    return;
  }

  console.log("\nChanged tracked files:");
  for (const f of relevantFiles) {
    console.log(`  ${f.status.padEnd(8)} +${f.additions}/-${f.deletions}  ${f.filename}`);
  }

  const seenCommits = new Map();
  for (const tracked of trackedPaths) {
    const qs = new URLSearchParams({
      sha: upstream.branch,
      path: tracked,
      since: upstream.commitDate,
      per_page: "30",
    });
    const commits = ghJson(`repos/${upstream.repo}/commits?${qs.toString()}`);
    for (const c of commits) {
      if (c.sha === upstream.commit) continue;
      if (!seenCommits.has(c.sha)) {
        seenCommits.set(c.sha, {
          sha: c.sha,
          date: c.commit.committer.date,
          message: c.commit.message.split("\n")[0],
        });
      }
    }
  }

  if (seenCommits.size > 0) {
    console.log("\nRelevant commits:");
    for (const c of [...seenCommits.values()].sort((a, b) => b.date.localeCompare(a.date))) {
      console.log(`  ${c.sha.slice(0, 11)}  ${c.date}  ${c.message}`);
    }
  }
}

function diffUpstream() {
  const filter = args[1] ?? "";
  const head = ghJson(`repos/${upstream.repo}/commits/${upstream.branch}`);
  if (head.sha === upstream.commit) {
    console.log("Up to date: no diff since recorded commit.");
    return;
  }
  const cmp = ghJson(`repos/${upstream.repo}/compare/${upstream.commit}...${head.sha}`);
  const relevantFiles = (cmp.files ?? []).filter(
    (f) => matchesTrackedPath(f.filename) && (!filter || f.filename.includes(filter)),
  );
  if (relevantFiles.length === 0) {
    console.log(filter ? `No tracked diffs matching "${filter}".` : "No tracked file diffs.");
    return;
  }
  for (const f of relevantFiles) {
    console.log(`\n=== ${f.filename} (${f.status}, +${f.additions}/-${f.deletions}) ===`);
    console.log(f.patch ?? "(binary or patch omitted by GitHub API)");
  }
}

if (command === "status") {
  printStatus();
} else if (command === "check") {
  checkUpstream();
} else if (command === "diff") {
  diffUpstream();
} else {
  console.error(`Unknown command "${command}". Use: status | check | diff`);
  process.exit(1);
}

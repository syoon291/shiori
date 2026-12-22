#!/usr/bin/env node
// Local Mac Agent Bridge for shiori.
// Uses the owner's authenticated `gh` CLI (zero npm deps, no extra PAT file)
// to pull tasks from syoon291/shiori-data (app/tasks.json) into ~/.shiori/
// and push agent status/note updates back to the phone.
import { buildBrief } from "../tasks.js";
import { KEY_PATHS } from "../db.js";
import { mergeStores } from "../merge.js";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import {
  DEFAULT_REPO, DEFAULT_PATH,
  parseCliArgs, parseBackupPayload, formatInboxMarkdown, formatTaskList,
  applyTaskAdd, applyTaskUpdate, summarizePull, validateListFlags,
} from "./bridge-lib.mjs";

const MAX_TRIES = 3;

function expandHome(p) {
  if (!p) return join(homedir(), ".shiori");
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return resolve(p);
}

function usage() {
  return `shiori-bridge — sync shiori tasks with local coding agents via gh CLI

Usage:
  node scripts/shiori-bridge.mjs pull [--out ~/.shiori] [--repo owner/repo] [--path app/tasks.json]
  node scripts/shiori-bridge.mjs brief <id>
  node scripts/shiori-bridge.mjs list [--status queued|in_progress|inbox|done|all] [--project slug] [--kind idea|task|bug]
  node scripts/shiori-bridge.mjs add "<title>" [--notes "..."] [--kind idea|task|bug] [--status inbox|queued] [--priority now|next|later] [--project slug] [--note "..."]
  node scripts/shiori-bridge.mjs update <id> [--status <in_progress|done|inbox|queued>] [--note "..."] [--snooze <YYYY-MM-DD|clear>]
`;
}

function ghErrorInfo(err) {
  const stderr = String(err?.stderr || err?.message || "");
  const is404 = /\b404\b|HTTP 404|Not Found/i.test(stderr);
  const isConflict = /\b409\b|\b422\b|HTTP 409|HTTP 422|does not match/i.test(stderr);
  return { stderr: stderr.trim(), is404, isConflict };
}

function fetchRemoteViaGh(repo, filePath) {
  let rawJson;
  try {
    rawJson = execFileSync(
      "gh",
      ["api", "-H", "Accept: application/vnd.github.object+json", `repos/${repo}/contents/${filePath}`],
      { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
    );
  } catch (err) {
    const info = ghErrorInfo(err);
    if (info.is404) return null;
    throw new Error(`gh api read failed: ${info.stderr}`);
  }
  const meta = JSON.parse(rawJson);
  if (typeof meta?.sha !== "string") throw new Error("GitHub returned an unexpected response without a file sha.");
  let text;
  if (typeof meta.content === "string" && meta.encoding === "base64" && (meta.content.length > 0 || meta.size === 0)) {
    text = Buffer.from(meta.content.replace(/\s+/g, ""), "base64").toString("utf8");
  } else {
    text = execFileSync(
      "gh",
      ["api", "-H", "Accept: application/vnd.github.raw+json", `repos/${repo}/contents/${filePath}`],
      { encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
    );
  }
  return { sha: meta.sha, text };
}

function putRemoteViaGh(repo, filePath, text, sha, message) {
  const payload = {
    message,
    content: Buffer.from(text, "utf8").toString("base64"),
    ...(sha ? { sha } : {}),
  };
  try {
    execFileSync(
      "gh",
      ["api", "-X", "PUT", "-H", "Accept: application/vnd.github+json", `repos/${repo}/contents/${filePath}`, "--input", "-"],
      { input: JSON.stringify(payload), encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }
    );
    return { conflict: false };
  } catch (err) {
    const info = ghErrorInfo(err);
    if (info.isConflict) return { conflict: true };
    throw new Error(`gh api write failed: ${info.stderr}`);
  }
}

function main() {
  const { command, positionals, flags } = parseCliArgs(process.argv.slice(2));
  if (flags.help || command === "help") {
    console.log(usage());
    return;
  }

  const repo = typeof flags.repo === "string" ? flags.repo : DEFAULT_REPO;
  const filePath = typeof flags.path === "string" ? flags.path : DEFAULT_PATH;

  if (command === "pull") {
    const outDir = expandHome(typeof flags.out === "string" ? flags.out : "~/.shiori");
    const remote = fetchRemoteViaGh(repo, filePath);
    if (!remote) {
      throw new Error(`No ${filePath} found in ${repo}. Sync from the shiori app first.`);
    }
    const { stores } = parseBackupPayload(remote.text);
    mkdirSync(outDir, { recursive: true });
    writeFileSync(join(outDir, "tasks.json"), remote.text, "utf8");
    writeFileSync(join(outDir, "INBOX.md"), formatInboxMarkdown(stores, { now: new Date() }), "utf8");
    console.log(summarizePull(stores, outDir));
    return;
  }

  if (command === "brief") {
    if (positionals.length !== 1) throw new Error("Usage: brief <id>");
    const remote = fetchRemoteViaGh(repo, filePath);
    if (!remote) throw new Error("No synced tasks found.");
    const { stores } = parseBackupPayload(remote.text);
    const current = mergeStores({}, stores, KEY_PATHS);
    console.log(buildBrief(current.tasks, current.projects, positionals[0]));
    return;
  }

  if (command === "list") {
    const status = typeof flags.status === "string" ? flags.status : "all";
    const project = typeof flags.project === "string" ? flags.project : "all";
    const kind = typeof flags.kind === "string" ? flags.kind : "all";
    validateListFlags({ status, kind });
    const remote = fetchRemoteViaGh(repo, filePath);
    if (!remote) {
      console.log(`No ${filePath} found in ${repo} yet.`);
      return;
    }
    const { stores } = parseBackupPayload(remote.text);
    console.log(formatTaskList(stores.tasks, stores.projects, { status, project, kind }));
    return;
  }

  if (command === "add") {
    const title = positionals.join(" ").trim();
    if (!title) {
      throw new Error("Usage: node scripts/shiori-bridge.mjs add \"<title>\" [--notes \"...\"] [--kind idea|task|bug] [--status inbox|queued] [--priority now|next|later] [--project slug]");
    }
    const opts = {
      notes: typeof flags.notes === "string" ? flags.notes : "",
      kind: typeof flags.kind === "string" ? flags.kind : "idea",
      status: typeof flags.status === "string" ? flags.status : "inbox",
      priority: typeof flags.priority === "string" ? flags.priority : "next",
      project: typeof flags.project === "string" ? flags.project : "general",
      agentNote: typeof flags.note === "string" ? flags.note : "",
    };
    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const remote = fetchRemoteViaGh(repo, filePath);
      if (!remote) throw new Error(`No ${filePath} found in ${repo}. Sync from the shiori app first.`);
      const { stores } = parseBackupPayload(remote.text);
      const { task, backup } = applyTaskAdd(stores, title, { ...opts, now: new Date() });
      const text = JSON.stringify(backup, null, 2);
      const res = putRemoteViaGh(repo, filePath, text, remote.sha, `shiori agent add ${task.id} (${task.status})`);
      if (!res.conflict) {
        console.log(`Added ${task.id} [${task.status} · ${task.kind} · ${task.project}] ${task.title}`);
        return;
      }
    }
    throw new Error("GitHub kept reporting a conflict after 3 attempts. Try again.");
  }

  if (command === "update") {
    const id = positionals[0];
    const status = typeof flags.status === "string" ? flags.status : undefined;
    const note = typeof flags.note === "string" ? flags.note : undefined;
    const snooze = typeof flags.snooze === "string" ? flags.snooze : undefined;
    if (!id) throw new Error("Usage: node scripts/shiori-bridge.mjs update <id> [--status <in_progress|done|inbox|queued>] [--note \"...\"] [--snooze <YYYY-MM-DD|clear>]");

    for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
      const remote = fetchRemoteViaGh(repo, filePath);
      if (!remote) throw new Error(`No ${filePath} found in ${repo}.`);
      const { stores } = parseBackupPayload(remote.text);
      const { task, backup } = applyTaskUpdate(stores, id, { status, note, snooze, now: new Date() });
      const text = JSON.stringify(backup, null, 2);
      const res = putRemoteViaGh(repo, filePath, text, remote.sha, `shiori agent update ${task.id} -> ${task.status}`);
      if (!res.conflict) {
        const snoozeSuffix = task.snoozedUntil ? ` | snoozed until ${task.snoozedUntil}` : "";
        console.log(`Updated ${task.id} (${task.title}) -> ${task.status}${snoozeSuffix}${task.agentNote ? ` | note: ${task.agentNote}` : ""}`);
        return;
      }
    }
    throw new Error("GitHub kept reporting a conflict after 3 attempts. Try again.");
  }

  throw new Error(`Unknown command "${command}". Run with --help for usage.`);
}

try {
  main();
} catch (err) {
  console.error(`shiori-bridge: ${err.message}`);
  process.exit(1);
}

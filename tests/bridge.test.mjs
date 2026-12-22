import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBackup } from "../backup.js";
import { tombstoneId } from "../merge.js";
import { DEFAULT_PROJECTS, createTask } from "../tasks.js";
import {
  parseCliArgs, parseBackupPayload, formatInboxMarkdown,
  formatTaskList, applyTaskAdd, applyTaskUpdate, summarizePull, validateListFlags,
} from "../scripts/bridge-lib.mjs";

const T0 = new Date("2026-03-01T08:00:00.000Z");
const T1 = new Date("2026-03-01T09:00:00.000Z");
const T2 = new Date("2026-03-01T10:00:00.000Z");

function sampleStores() {
  return {
    meta: [{ key: "createdAt", value: T0.toISOString() }],
    projects: DEFAULT_PROJECTS.map((p) => ({ ...p, updatedAt: T0.toISOString() })),
    tasks: [
      createTask({ id: "t_alpha1", title: "Fix offline cache", notes: "Check sw.js shell list", kind: "bug", status: "queued", priority: "now", project: "app" }, T1),
      createTask({ id: "t_alpha2", title: "Add keyboard shortcut", kind: "idea", status: "inbox", priority: "later", project: "website" }, T0),
      createTask({ id: "t_beta01", title: "Refactor parser", kind: "task", status: "in_progress", priority: "now", project: "app", agentNote: "Drafting tests" }, T0),
      createTask({ id: "t_done01", title: "Update icons", kind: "task", status: "done", priority: "next", project: "general", agentNote: "Generated PNGs" }, T0),
    ],
    deleted: [],
  };
}

test("parseCliArgs parses commands, positionals, and flags", () => {
  assert.deepEqual(parseCliArgs(["pull", "--out", "/tmp/shiori"]), {
    command: "pull",
    positionals: [],
    flags: { out: "/tmp/shiori" },
  });
  assert.deepEqual(parseCliArgs(["update", "t_abc", "--status=done", "--note", "Shipped in PR #4"]), {
    command: "update",
    positionals: ["t_abc"],
    flags: { status: "done", note: "Shipped in PR #4" },
  });
  assert.deepEqual(parseCliArgs(["--help"]), { command: "help", positionals: [], flags: { help: true } });
});

test("parseBackupPayload validates shiori payload JSON", () => {
  const stores = sampleStores();
  const raw = JSON.stringify(buildBackup(stores, T1));
  const parsed = parseBackupPayload(raw);
  assert.equal(parsed.stores.tasks.length, 4);
  assert.throws(() => parseBackupPayload("{"), /Invalid shiori data/);
  assert.throws(() => parseBackupPayload(JSON.stringify({ app: "wrong", schema: 1, stores: {} })), /Invalid shiori data/);
});

test("formatInboxMarkdown renders In Progress, Queued grouped by project, Inbox, and Completed", () => {
  const md = formatInboxMarkdown(sampleStores(), { now: T2 });
  assert.match(md, /# Shiori Agent Inbox/);
  assert.match(md, /In progress: 1 · Queued: 1 · Inbox: 1 · Done: 1/);
  assert.match(md, /## In Progress/);
  assert.match(md, /Refactor parser \(`t_beta01`\)/);
  assert.match(md, /Agent note: Drafting tests/);
  assert.match(md, /## Queued for Agent/);
  assert.match(md, /### App \(`app`\)/);
  assert.match(md, /Fix offline cache \(`t_alpha1`\)/);
  assert.match(md, /## Saved Ideas & Inbox/);
  assert.match(md, /Add keyboard shortcut \(`t_alpha2`\)/);
  assert.match(md, /## Recently Completed/);
  assert.match(md, /Update icons \(`t_done01` · General\) — Generated PNGs/);
});

test("formatTaskList filters and prints readable CLI output", () => {
  const stores = sampleStores();
  const queued = formatTaskList(stores.tasks, stores.projects, { status: "queued" });
  assert.match(queued, /t_alpha1\s+\[NOW\s*\]\s+\(Queued · Bug · App\)\s+Fix offline cache/);
  assert.ok(!queued.includes("t_alpha2"));
  assert.equal(formatTaskList(stores.tasks, stores.projects, { project: "content" }), "No matching tasks.");
});

test("applyTaskUpdate updates by exact id or unique prefix and stamps updatedAt + editedAt", () => {
  const stores = sampleStores();
  const res = applyTaskUpdate(stores, "t_beta", { status: "done", note: "Merged cleanly", now: T2 });
  assert.equal(res.task.id, "t_beta01");
  assert.equal(res.task.status, "done");
  assert.equal(res.task.agentNote, "Merged cleanly");
  assert.equal(res.task.updatedAt, T2.toISOString());
  assert.equal(res.task.editedAt, T2.toISOString());
  assert.equal(res.backup.app, "shiori");
  assert.equal(res.stores.tasks.find((t) => t.id === "t_beta01").status, "done");

  // Ambiguous prefix fails cleanly
  assert.throws(() => applyTaskUpdate(stores, "t_alpha", { status: "done" }), /matched multiple items/);
  // Missing id fails cleanly
  assert.throws(() => applyTaskUpdate(stores, "t_missing", { status: "done" }), /not found/);
  // Invalid status fails cleanly
  assert.throws(() => applyTaskUpdate(stores, "t_beta01", { status: "shipped" }), /Invalid status/);
  // No fields fails cleanly
  assert.throws(() => applyTaskUpdate(stores, "t_beta01", {}), /Provide --status, --note, and\/or --snooze/);

  // Snooze sets and clears snoozedUntil, and marking done auto-clears snooze
  const snoozed = applyTaskUpdate(stores, "t_alpha1", { snooze: "2026-04-01", now: T2 });
  assert.equal(snoozed.task.snoozedUntil, "2026-04-01");
  const woken = applyTaskUpdate(snoozed.stores, "t_alpha1", { snooze: "clear", now: T2 });
  assert.equal(woken.task.snoozedUntil, "");
  const doneClearsSnooze = applyTaskUpdate(snoozed.stores, "t_alpha1", { status: "done", now: T2 });
  assert.equal(doneClearsSnooze.task.snoozedUntil, "");
  assert.throws(() => applyTaskUpdate(stores, "t_alpha1", { snooze: "next-week" }), /Invalid snooze/);

  // Snoozed items move out of Queued for Agent into Snoozed section in INBOX.md
  const md = formatInboxMarkdown(snoozed.stores, { now: T2 });
  assert.match(md, /Snoozed: 1/);
  assert.match(md, /## Snoozed/);
  assert.match(md, /\[until 2026-04-01\] Fix offline cache/);
  assert.match(formatTaskList(snoozed.stores.tasks, snoozed.stores.projects, { status: "queued", now: T2 }), /Snoozed until 2026-04-01/);
});

test("summarizePull and validateListFlags work as expected", () => {
  const sum = summarizePull(sampleStores(), "/tmp/.shiori");
  assert.equal(sum, "Pulled 4 tasks (1 queued, 1 in progress, 1 inbox, 1 done) -> /tmp/.shiori/INBOX.md");
  assert.doesNotThrow(() => validateListFlags({ status: "queued", kind: "bug" }));
  assert.throws(() => validateListFlags({ status: "nope" }), /Invalid --status/);
  assert.throws(() => validateListFlags({ kind: "nope" }), /Invalid --kind/);
});

test("applyTaskAdd creates a normalized task with editedAt and validates fields", () => {
  const stores = sampleStores();
  const res = applyTaskAdd(stores, "Audit CSP headers", {
    notes: "Check personal site",
    kind: "task",
    status: "queued",
    priority: "now",
    project: "website",
    agentNote: "Added by brain",
    now: T2,
  });
  assert.match(res.task.id, /^t_/);
  assert.equal(res.task.title, "Audit CSP headers");
  assert.equal(res.task.status, "queued");
  assert.equal(res.task.priority, "now");
  assert.equal(res.task.project, "website");
  assert.equal(res.task.agentNote, "Added by brain");
  assert.equal(res.task.editedAt, T2.toISOString());
  assert.equal(res.stores.tasks.length, 5);
  assert.equal(res.backup.app, "shiori");

  assert.throws(() => applyTaskAdd(stores, ""), /Title is required/);
  assert.throws(() => applyTaskAdd(stores, "x", { kind: "weird" }), /Invalid kind/);
  assert.throws(() => applyTaskAdd(stores, "x", { status: "shipped" }), /Invalid status/);
  assert.throws(() => applyTaskAdd(stores, "x", { priority: "asap" }), /Invalid priority/);
});

async function runBrief(stores) {
  const { spawnSync } = await import("node:child_process");
  const backup = JSON.stringify(buildBackup(stores, T1));
  const remote = { sha: "fixture", encoding: "base64", content: Buffer.from(backup).toString("base64") };
  // Replace gh before loading the CLI. No account, network or real sync data.
  const script = `
    import child from "node:child_process";
    import { syncBuiltinESMExports } from "node:module";
    import assert from "node:assert/strict";
    let calls = 0;
    child.execFileSync = (bin, args) => {
      assert.equal(bin, "gh");
      assert.deepEqual(args, ["api", "-H", "Accept: application/vnd.github.object+json", "repos/demo/example/contents/app/tasks.json"]);
      calls++;
      return JSON.stringify(${JSON.stringify(remote)});
    };
    syncBuiltinESMExports();
    process.argv = ["node", "bridge", "brief", "t_alpha1", "--repo", "demo/example"];
    await import("./scripts/shiori-bridge.mjs");
    assert.equal(calls, 1);
  `;
  return spawnSync(process.execPath, ["--input-type=module", "-e", script], {
    cwd: new URL("../", import.meta.url), encoding: "utf8",
  });
}

test("brief CLI reads once and prints only the requested active capture", async () => {
  const result = await runBrief(sampleStores());
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Fix offline cache/);
  assert.doesNotMatch(result.stdout, /Refactor parser|Add keyboard shortcut|Update icons/);
});

test("brief CLI honors deletions and newer edits before selecting a queued item", async () => {
  const stores = sampleStores();
  const task = stores.tasks[0];
  stores.deleted.push({ id: tombstoneId("tasks", task.id), store: "tasks", key: task.id, at: T1.toISOString() });
  const deleted = await runBrief(stores);
  assert.equal(deleted.status, 1);
  assert.match(deleted.stderr, /Select one active/);
  assert.equal(deleted.stdout, "");

  stores.tasks.unshift({ ...task, title: "Restored capture", editedAt: T2.toISOString() });
  const restored = await runBrief(stores);
  assert.equal(restored.status, 0, restored.stderr);
  assert.match(restored.stdout, /Restored capture/);
  assert.doesNotMatch(restored.stdout, /Fix offline cache/);

  stores.tasks[0].status = "done";
  const done = await runBrief(stores);
  assert.equal(done.status, 1);
  assert.match(done.stderr, /Select one active/);
  assert.equal(done.stdout, "");
});

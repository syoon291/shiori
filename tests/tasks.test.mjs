import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_PROJECTS,
  createTask, updateTask, normalizeTask,
  slugifyProject, createProject, projectName,
  inboxTasks, queueTasks, doneTasks, filterTasks,
  formatAgentBrief, relativeTime,
  isSnoozed, splitSnoozed, snoozeDate,
} from "../tasks.js";

const T0 = new Date("2026-03-01T08:00:00.000Z");
const T1 = new Date("2026-03-01T09:00:00.000Z");
const T2 = new Date("2026-03-01T10:00:00.000Z");

test("createTask validates title, trims fields, and applies defaults", () => {
  assert.throws(() => createTask({ title: "   " }, T0), /Title is required/);
  const t = createTask({ title: "  Add dark mode toggle  ", notes: "  keep contrast high  ", kind: "idea", priority: "now", project: "app" }, T0);
  assert.match(t.id, /^t_[a-z0-9]+$/);
  assert.equal(t.title, "Add dark mode toggle");
  assert.equal(t.notes, "keep contrast high");
  assert.equal(t.kind, "idea");
  assert.equal(t.status, "inbox");
  assert.equal(t.priority, "now");
  assert.equal(t.project, "app");
  assert.equal(t.createdAt, T0.toISOString());
  assert.equal(t.updatedAt, T0.toISOString());
  assert.equal(t.agentNote, "");
});

test("createTask normalizes invalid enum values safely", () => {
  const t = createTask({ title: "Fallback test", kind: "unknown", status: "bogus", priority: "urgent", project: "  " }, T0);
  assert.equal(t.kind, "task");
  assert.equal(t.status, "inbox");
  assert.equal(t.priority, "next");
  assert.equal(t.project, "general");
});

test("updateTask patches fields, preserves createdAt, and bumps updatedAt", () => {
  const base = createTask({ id: "t_demo1", title: "Initial", kind: "bug", status: "inbox" }, T0);
  const next = updateTask(base, { status: "queued", priority: "now", agentNote: "Investigating" }, T1);
  assert.equal(next.id, "t_demo1");
  assert.equal(next.status, "queued");
  assert.equal(next.priority, "now");
  assert.equal(next.agentNote, "Investigating");
  assert.equal(next.createdAt, T0.toISOString());
  assert.equal(next.updatedAt, T1.toISOString());
  assert.throws(() => updateTask(base, { title: "  " }, T1), /Title is required/);
});

test("normalizeTask handles sparse records defensively", () => {
  const n = normalizeTask({ id: "t_sparse", title: "Bare item" });
  assert.equal(n.kind, "task");
  assert.equal(n.status, "inbox");
  assert.equal(n.priority, "next");
  assert.equal(n.project, "general");
  assert.equal(n.notes, "");
  assert.equal(n.agentNote, "");
});

test("slugifyProject and createProject avoid collisions cleanly", () => {
  assert.equal(slugifyProject("Mobile App v2!"), "mobile-app-v2");
  assert.equal(slugifyProject("   "), "project");
  const p1 = createProject("Docs Site", ["general", "app"], T0);
  assert.equal(p1.id, "docs-site");
  assert.equal(p1.name, "Docs Site");
  const p2 = createProject("Docs Site", ["general", "docs-site", "docs-site-2"], T0);
  assert.equal(p2.id, "docs-site-3");
  assert.throws(() => createProject("  ", [], T0), /Project name is required/);
});

test("projectName resolves custom, default, and unknown slugs", () => {
  assert.equal(projectName([{ id: "api", name: "API Server" }], "api"), "API Server");
  assert.equal(projectName([], "website"), "Website");
  assert.equal(projectName(DEFAULT_PROJECTS, "custom-slug"), "custom-slug");
});

test("inboxTasks returns only inbox items sorted newest first", () => {
  const a = createTask({ id: "a", title: "Older", status: "inbox" }, T0);
  const b = createTask({ id: "b", title: "Newer", status: "inbox" }, T2);
  const c = createTask({ id: "c", title: "Queued", status: "queued" }, T1);
  assert.deepEqual(inboxTasks([a, b, c]).map((t) => t.id), ["b", "a"]);
});

test("queueTasks includes queued and in_progress sorted by priority then newest", () => {
  const later = createTask({ id: "t1", title: "Later item", status: "queued", priority: "later" }, T2);
  const nextOld = createTask({ id: "t2", title: "Next older", status: "queued", priority: "next" }, T0);
  const nextNew = createTask({ id: "t3", title: "Next newer", status: "queued", priority: "next" }, T1);
  const nowQueued = createTask({ id: "t4", title: "Now queued", status: "queued", priority: "now" }, T2);
  const nowActive = createTask({ id: "t5", title: "Now active", status: "in_progress", priority: "now" }, T0);
  const done = createTask({ id: "t6", title: "Finished", status: "done", priority: "now" }, T2);
  const inbox = createTask({ id: "t7", title: "Inbox", status: "inbox", priority: "now" }, T2);

  const ordered = queueTasks([later, nextOld, nextNew, nowQueued, nowActive, done, inbox]);
  assert.deepEqual(ordered.map((t) => t.id), ["t5", "t4", "t3", "t2", "t1"]);
});

test("filterTasks filters by query, project, kind and status", () => {
  const items = [
    createTask({ id: "a", title: "Fix cache refresh", notes: "service worker", kind: "bug", status: "queued", project: "app" }, T0),
    createTask({ id: "b", title: "Draft release post", kind: "idea", status: "inbox", project: "content" }, T1),
    createTask({ id: "c", title: "Check nav layout", agentNote: "Verified on 320px", kind: "task", status: "done", project: "website" }, T2),
  ];
  assert.deepEqual(filterTasks(items, { query: "service worker" }).map((t) => t.id), ["a"]);
  assert.deepEqual(filterTasks(items, { query: "320px" }).map((t) => t.id), ["c"]);
  assert.deepEqual(filterTasks(items, { project: "content" }).map((t) => t.id), ["b"]);
  assert.deepEqual(filterTasks(items, { kind: "bug" }).map((t) => t.id), ["a"]);
  assert.deepEqual(filterTasks(items, { status: "done" }).map((t) => t.id), ["c"]);
});

test("formatAgentBrief produces structured Markdown grouped by project and supports project filter", () => {
  const items = [
    createTask({ id: "t_1", title: "Fix swipe threshold", notes: "Line 1\nLine 2", kind: "bug", status: "queued", priority: "now", project: "app" }, T1),
    createTask({ id: "t_2", title: "Polish hero spacing", kind: "task", status: "in_progress", priority: "next", project: "website", agentNote: "In review" }, T0),
    createTask({ id: "t_3", title: "Not queued", kind: "idea", status: "inbox", priority: "now", project: "app" }, T2),
  ];
  const allMd = formatAgentBrief(items, DEFAULT_PROJECTS);
  assert.match(allMd, /# Shiori Agent Queue/);
  assert.match(allMd, /## App \(`app`\)/);
  assert.match(allMd, /\*\*\[NOW · Bug\]\*\* Fix swipe threshold \(`t_1`\)/);
  assert.match(allMd, /- Line 1/);
  assert.match(allMd, /## Website \(`website`\)/);
  assert.match(allMd, /\*\*\[In Progress · NEXT · Task\]\*\* Polish hero spacing \(`t_2`\)/);
  assert.match(allMd, /Agent note: In review/);
  assert.ok(!allMd.includes("Not queued"));

  const appOnly = formatAgentBrief(items, DEFAULT_PROJECTS, { projectFilter: "app" });
  assert.ok(appOnly.includes("t_1"));
  assert.ok(!appOnly.includes("t_2"));

  const empty = formatAgentBrief([], DEFAULT_PROJECTS, { projectFilter: "content" });
  assert.match(empty, /No queued tasks for Content/);
});

test("relativeTime formats recent durations concisely", () => {
  const now = new Date("2026-03-10T12:00:00.000Z");
  assert.equal(relativeTime("2026-03-10T11:59:40.000Z", now), "just now");
  assert.equal(relativeTime("2026-03-10T11:45:00.000Z", now), "15m ago");
  assert.equal(relativeTime("2026-03-10T09:00:00.000Z", now), "3h ago");
  assert.equal(relativeTime("2026-03-08T12:00:00.000Z", now), "2d ago");
});

test("doneTasks returns only completed items sorted most recently updated first", () => {
  const older = createTask({ id: "d1", title: "Older done", status: "done" }, T0);
  const newer = updateTask(createTask({ id: "d2", title: "Finished later", status: "queued" }, T0), { status: "done" }, T2);
  const queued = createTask({ id: "q1", title: "Still queued", status: "queued" }, T2);
  assert.deepEqual(doneTasks([older, queued, newer]).map((t) => t.id), ["d2", "d1"]);
});

test("snooze hides future-dated tasks and auto-wakes them on the target date", () => {
  const today = new Date(2026, 11, 21, 10, 0, 0); // 2026-12-21 local
  assert.equal(snoozeDate(1, today), "2026-12-22");
  assert.equal(snoozeDate(7, today), "2026-12-28");

  const active = createTask({ id: "t_a", title: "Active now", status: "queued" }, T0);
  const dueToday = createTask({ id: "t_b", title: "Wakes today", status: "queued", snoozedUntil: "2026-12-21" }, T1);
  const future = createTask({ id: "t_c", title: "Parked till next week", status: "queued", snoozedUntil: "2026-12-28" }, T2);

  assert.equal(isSnoozed(active, today), false);
  assert.equal(isSnoozed(dueToday, today), false);
  assert.equal(isSnoozed(future, today), true);

  const split = splitSnoozed([active, dueToday, future], today);
  assert.deepEqual(split.active.map((t) => t.id), ["t_a", "t_b"]);
  assert.deepEqual(split.snoozed.map((t) => t.id), ["t_c"]);

  const md = formatAgentBrief([active, dueToday, future], DEFAULT_PROJECTS, { now: today });
  assert.ok(md.includes("Active now"));
  assert.ok(md.includes("Wakes today"));
  assert.ok(!md.includes("Parked till next week"));

  const woken = updateTask(future, { snoozedUntil: "" }, T2);
  assert.equal(woken.snoozedUntil, "");
  assert.equal(isSnoozed(woken, today), false);
});

test("build brief isolates one active capture, preserves cues and fails closed", async () => {
  const { buildBrief } = await import("../tasks.js");
  const idea = createTask({ title: "Faster entry", notes: "Keep offline\nNo login", status: "queued", project: "app" }, T0);
  const other = createTask({ title: "Unrelated", status: "queued" }, T1);
  const md = buildBrief([idea, other], DEFAULT_PROJECTS, idea.id, T2);
  assert.match(md, /acceptance criteria/);
  assert.match(md, /Keep offline\\nNo login/);
  assert.ok(md.includes(idea.id) && !md.includes("Unrelated"));
  for (const patch of [{ status: "done" }, { status: "inbox" }, { snoozedUntil: "2030-01-01" }]) {
    assert.throws(() => buildBrief([{ ...idea, ...patch }], [], idea.id, T2), /active/);
  }
  assert.throws(() => buildBrief([idea], [], "", T2), /active/);
});

// Pure functions for the local Mac Agent Bridge CLI (scripts/shiori-bridge.mjs).
// Kept free of child_process/fs calls so every formatter, parser, and update
// rule is directly unit-tested under `node --test`.
import { buildBackup, parseBackup } from "../backup.js";
import { KEY_PATHS } from "../db.js";
import {
  AGENT_STATUSES as STATUSES, isReminder, KINDS, PRIORITIES,
  KIND_LABELS, PRIORITY_LABELS, STATUS_LABELS,
  createTask, normalizeTask, normalizeKind, normalizePriority, normalizeStatus, normalizeSnooze,
  queueTasks, inboxTasks, doneTasks, splitSnoozed, isSnoozed, filterTasks, projectName, updateTask,
} from "../tasks.js";

export const DEFAULT_REPO = "syoon291/shiori-data";
export const DEFAULT_PATH = "app/tasks.json";

export function parseCliArgs(argv) {
  const args = [...argv];
  const command = args[0] && !args[0].startsWith("-") ? args.shift() : "help";
  const positionals = [];
  const flags = {};

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      flags.help = true;
      continue;
    }
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1);
      } else {
        const key = a.slice(2);
        const next = args[i + 1];
        if (next === undefined || next.startsWith("--")) flags[key] = true;
        else { flags[key] = next; i++; }
      }
      continue;
    }
    positionals.push(a);
  }
  return { command, positionals, flags };
}

export function parseBackupPayload(text) {
  const known = Object.keys(KEY_PATHS);
  const parsed = parseBackup(text, known, KEY_PATHS);
  if (!parsed.ok) throw new Error(`Invalid shiori data: ${parsed.error}`);
  const stores = {
    meta: parsed.backup.stores.meta ?? [],
    tasks: parsed.backup.stores.tasks ?? [],
    projects: parsed.backup.stores.projects ?? [],
    deleted: parsed.backup.stores.deleted ?? [],
  };
  return { backup: parsed.backup, stores };
}

function renderTaskBullets(t, { includeProject = false, projects = [] } = {}) {
  const pri = PRIORITY_LABELS[normalizePriority(t.priority)].toUpperCase();
  const knd = KIND_LABELS[normalizeKind(t.kind)];
  const proj = includeProject ? ` · ${projectName(projects, t.project)}` : "";
  const lines = [`- **[${pri} · ${knd}${proj}]** ${t.title} (\`${t.id}\`)`];
  if (t.notes) {
    const noteLines = t.notes.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (noteLines.length === 1) {
      lines.push(`  - Notes: ${noteLines[0]}`);
    } else if (noteLines.length > 1) {
      lines.push("  - Notes:");
      for (const nl of noteLines) lines.push(`    - ${nl}`);
    }
  }
  if (t.agentNote) {
    lines.push(`  - Agent note: ${t.agentNote}`);
  }
  return lines;
}

export function formatInboxMarkdown(stores, { now = new Date() } = {}) {
  const tasks = (stores?.tasks ?? []).map(normalizeTask);
  const projects = stores?.projects ?? [];

  const { active: queuedActive, snoozed: queuedSnoozed } = splitSnoozed(queueTasks(tasks), now);
  const inProgress = queuedActive.filter((t) => t.status === "in_progress");
  const ready = queuedActive.filter((t) => t.status === "queued");
  const { active: inbox, snoozed: inboxSnoozed } = splitSnoozed(inboxTasks(tasks), now);
  const snoozedAll = [...queuedSnoozed, ...inboxSnoozed];
  const allDone = doneTasks(tasks);
  const done = allDone.slice(0, 10);

  const lines = [
    "# Shiori Agent Inbox",
    "",
    `Pulled: ${now.toISOString()} · In progress: ${inProgress.length} · Queued: ${ready.length} · Inbox: ${inbox.length} · Done: ${allDone.length}${snoozedAll.length ? ` · Snoozed: ${snoozedAll.length}` : ""}`,
  ];

  if (inProgress.length) {
    lines.push("", "## In Progress", "");
    for (const t of inProgress) {
      lines.push(...renderTaskBullets(t, { includeProject: true, projects }));
    }
  }

  lines.push("", "## Queued for Agent");
  if (!ready.length) {
    lines.push("", "_No queued items right now._");
  } else {
    const groups = new Map();
    for (const t of ready) {
      if (!groups.has(t.project)) groups.set(t.project, []);
      groups.get(t.project).push(t);
    }
    for (const [pid, list] of groups) {
      lines.push("", `### ${projectName(projects, pid)} (\`${pid}\`)`, "");
      for (const t of list) lines.push(...renderTaskBullets(t));
    }
  }

  lines.push("", "## Saved Ideas & Inbox");
  if (!inbox.length) {
    lines.push("", "_Inbox is empty._");
  } else {
    lines.push("");
    for (const t of inbox) {
      lines.push(...renderTaskBullets(t, { includeProject: true, projects }));
    }
  }

  if (snoozedAll.length) {
    lines.push("", "## Snoozed", "");
    for (const t of snoozedAll) {
      const proj = projectName(projects, t.project);
      lines.push(`- [until ${t.snoozedUntil}] ${t.title} (\`${t.id}\` · ${STATUS_LABELS[t.status]} · ${proj})`);
    }
  }

  if (done.length) {
    lines.push("", "## Recently Completed", "");
    for (const t of done) {
      const proj = projectName(projects, t.project);
      lines.push(`- [x] ${t.title} (\`${t.id}\` · ${proj})${t.agentNote ? ` — ${t.agentNote}` : ""}`);
    }
  }

  lines.push(
    "",
    "---",
    "Update a task back to phone:",
    "`node scripts/shiori-bridge.mjs update <id> --status <in_progress|done|inbox> --note \"...\" [--snooze YYYY-MM-DD|clear]`",
    ""
  );

  return lines.join("\n");
}

export function formatTaskList(tasks, projects = [], { status = "all", project = "all", kind = "all", now = new Date() } = {}) {
  const normStatus = status && status !== "all" ? normalizeStatus(status) : "all";
  const normKind = kind && kind !== "all" ? normalizeKind(kind) : "all";
  let list = filterTasks(tasks.map(normalizeTask).filter(t => !isReminder(t)), { status: normStatus, project: project || "all", kind: normKind });
  if (normStatus === "queued" || normStatus === "in_progress") {
    list = queueTasks(list);
  }
  if (!list.length) return "No matching tasks.";

  const lines = [];
  for (const t of list) {
    const pri = PRIORITY_LABELS[t.priority].toUpperCase().padEnd(5);
    const st = STATUS_LABELS[t.status];
    const knd = KIND_LABELS[t.kind];
    const proj = projectName(projects, t.project);
    const snoozeTag = isSnoozed(t, now) ? ` · Snoozed until ${t.snoozedUntil}` : "";
    lines.push(`${t.id}  [${pri}]  (${st} · ${knd} · ${proj}${snoozeTag})  ${t.title}`);
    if (t.notes) lines.push(`    Notes: ${t.notes.replace(/\s*\r?\n\s*/g, " / ")}`);
    if (t.agentNote) lines.push(`    Agent: ${t.agentNote}`);
  }
  return lines.join("\n");
}

export function applyTaskUpdate(stores, idQuery, { status, note, snooze, now = new Date() } = {}) {
  const q = String(idQuery || "").trim();
  if (!q) throw new Error("Task id is required.");
  if (status !== undefined && !STATUSES.includes(status)) {
    throw new Error(`Invalid status "${status}". Expected one of: ${STATUSES.join(", ")}.`);
  }
  let nextSnooze;
  if (snooze !== undefined) {
    const raw = String(snooze).trim().toLowerCase();
    if (raw === "" || raw === "clear" || raw === "none" || raw === "off") {
      nextSnooze = "";
    } else {
      const normalized = normalizeSnooze(snooze);
      if (!normalized) throw new Error(`Invalid snooze "${snooze}". Expected YYYY-MM-DD or "clear".`);
      nextSnooze = normalized;
    }
  }
  if (status === undefined && note === undefined && snooze === undefined) {
    throw new Error("Provide --status, --note, and/or --snooze to update a task.");
  }

  const tasks = stores?.tasks ?? [];
  let matches = tasks.filter((t) => t.id === q);
  if (!matches.length) matches = tasks.filter((t) => String(t.id).startsWith(q));
  if (!matches.length) throw new Error(`Task "${q}" not found.`);
  if (matches.length > 1) {
    throw new Error(`Task id prefix "${q}" matched multiple items: ${matches.map((m) => m.id).join(", ")}.`);
  }

  const target = matches[0];
  if (isReminder(target)) throw new Error("Personal reminders cannot be updated by the agent.");
  const patch = {};
  if (status !== undefined) {
    patch.status = status;
    if (status === "done" && nextSnooze === undefined) patch.snoozedUntil = "";
  }
  if (note !== undefined) patch.agentNote = String(note);
  if (nextSnooze !== undefined) patch.snoozedUntil = nextSnooze;

  const updated = {
    ...updateTask(target, patch, now),
    editedAt: now.toISOString(),
  };

  const nextTasks = tasks.map((t) => (t.id === target.id ? updated : t));
  const nextStores = { ...stores, tasks: nextTasks };
  return { stores: nextStores, task: updated, backup: buildBackup(nextStores, now) };
}

export function applyTaskAdd(
  stores,
  titleInput,
  { notes = "", kind = "idea", status = "inbox", priority = "next", project = "general", agentNote = "", now = new Date() } = {}
) {
  const title = String(titleInput || "").trim();
  if (!title) throw new Error("Title is required.");
  if (!KINDS.includes(kind)) {
    throw new Error(`Invalid kind "${kind}". Expected one of: ${KINDS.join(", ")}.`);
  }
  if (!STATUSES.includes(status)) {
    throw new Error(`Invalid status "${status}". Expected one of: ${STATUSES.join(", ")}.`);
  }
  if (!PRIORITIES.includes(priority)) {
    throw new Error(`Invalid priority "${priority}". Expected one of: ${PRIORITIES.join(", ")}.`);
  }

  const created = {
    ...createTask({ title, notes, kind, status, priority, project, agentNote }, now),
    editedAt: now.toISOString(),
  };
  const nextTasks = [created, ...(stores?.tasks ?? [])];
  const nextStores = { ...stores, tasks: nextTasks };
  return { stores: nextStores, task: created, backup: buildBackup(nextStores, now) };
}

export function summarizePull(stores, outDir) {
  const tasks = (stores?.tasks ?? []).map(normalizeTask);
  const queued = tasks.filter((t) => t.status === "queued").length;
  const inProgress = tasks.filter((t) => t.status === "in_progress").length;
  const inbox = tasks.filter((t) => t.status === "inbox").length;
  const done = tasks.filter((t) => t.status === "done").length;
  return `Pulled ${tasks.length} tasks (${queued} queued, ${inProgress} in progress, ${inbox} inbox, ${done} done) -> ${outDir}/INBOX.md`;
}

export function validateListFlags({ status, kind }) {
  if (status && status !== "all" && !STATUSES.includes(status)) {
    throw new Error(`Invalid --status "${status}". Expected: all, ${STATUSES.join(", ")}.`);
  }
  if (kind && kind !== "all" && !KINDS.includes(kind)) {
    throw new Error(`Invalid --kind "${kind}". Expected: all, ${KINDS.join(", ")}.`);
  }
}

// Queue tab: items with status "in_progress" and "queued" ("Ready for Agent"),
// grouped and sorted by priority (now -> next -> later) then newest, with a
// sync status banner and a one-tap "Copy Agent Brief" button.
import * as db from "./db.js";
import { queueTasks, splitSnoozed, formatAgentBrief, projectName } from "./tasks.js";
import { esc, announce, openPanel, closeBtn } from "./ui.js";
import { renderTaskRow } from "./task-sheet.js";
import { triggerSyncNow, isSyncBusy } from "./sync-view.js";

let rerender = () => {};
export function setQueueRerender(fn) { rerender = fn; }

let projectFilter = "all";
let copyNote = "";
let copyTimer = null;

function fmtShort(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "never";
}

export async function queueView(tasksPromise) {
  const [tasks, projects, token, lastSyncedAt, lastError] = await Promise.all([
    tasksPromise ?? db.getAll("tasks"),
    db.getAll("projects"),
    db.getDevice("syncToken", null).catch(() => null),
    db.getDevice("lastSyncedAt", null).catch(() => null),
    db.getDevice("lastSyncError", null).catch(() => null),
  ]);

  const allQueued = queueTasks(tasks);
  const activeProjectIds = [...new Set(allQueued.map((t) => t.project))];
  if (projectFilter !== "all" && !activeProjectIds.includes(projectFilter)) projectFilter = "all";

  const filtered = projectFilter === "all" ? allQueued : allQueued.filter((t) => t.project === projectFilter);
  const { active: visible, snoozed } = splitSnoozed(filtered);
  const inProgress = visible.filter((t) => t.status === "in_progress");
  const ready = visible.filter((t) => t.status === "queued");
  const busy = isSyncBusy();

  const syncBanner = token ? `
    <div class="card sync-bar">
      <div class="sync-bar-info">
        <strong>GitHub Sync</strong>
        <span class="hint">${lastError ? `Last error: ${esc(lastError)}` : `Last synced ${esc(fmtShort(lastSyncedAt))}`}</span>
      </div>
      <button type="button" class="pill-action" data-act="queue-sync"${busy ? " disabled" : ""}>${busy ? "Syncing…" : "Sync now"}</button>
    </div>` : `
    <div class="card sync-bar">
      <div class="sync-bar-info">
        <strong>Sync with your Mac</strong>
        <span class="hint">Connect your private shiori-data repo so Mac agents can pull this queue.</span>
      </div>
      <a class="pill-action" href="#sync">Set up</a>
    </div>`;

  return `
    <div class="section-head top-head">
      <h2>Agent Queue</h2>
      <span class="count-pill">${visible.length}</span>
    </div>
    ${syncBanner}
    <div class="queue-tools">
      <button type="button" class="btn" data-act="copy-brief"${visible.length ? "" : " disabled"}>Copy Agent Brief${projectFilter !== "all" ? ` (${esc(projectName(projects, projectFilter))})` : ""}</button>
      ${copyNote ? `<p class="msg good" role="status">${esc(copyNote)}</p>` : ""}
    </div>
    ${activeProjectIds.length > 1 ? `
      <div class="chip-row" role="group" aria-label="Filter queue by project">
        <button type="button" class="chip" data-act="queue-proj" data-v="all" aria-pressed="${projectFilter === "all"}">All (${allQueued.length})</button>
        ${activeProjectIds.map((pid) => {
          const n = allQueued.filter((t) => t.project === pid).length;
          return `<button type="button" class="chip" data-act="queue-proj" data-v="${esc(pid)}" aria-pressed="${projectFilter === pid}">${esc(projectName(projects, pid))} (${n})</button>`;
        }).join("")}
      </div>` : ""}
    ${inProgress.length ? `
      <h3>In progress</h3>
      <ul class="task-list">
        ${inProgress.map((t) => renderTaskRow(t, projects, { mode: "queue" })).join("")}
      </ul>` : ""}
    ${ready.length ? `
      <h3>Ready for Agent</h3>
      <ul class="task-list">
        ${ready.map((t) => renderTaskRow(t, projects, { mode: "queue" })).join("")}
      </ul>` : ""}
    ${!visible.length ? `
      <div class="card empty">
        <p><strong>${snoozed.length ? "Nothing active right now." : "Queue is empty."}</strong></p>
        <p class="hint">${snoozed.length ? `${snoozed.length} item${snoozed.length === 1 ? "" : "s"} snoozed below until ready.` : "Tap <strong>Queue for Agent</strong> when capturing or promote an item from Inbox to send it here."}</p>
        <a class="btn ghost" href="#inbox">Go to Inbox</a>
      </div>` : ""}
    ${snoozed.length ? `
      <details class="snoozed-fold">
        <summary>Snoozed <span class="count-pill">${snoozed.length}</span></summary>
        <ul class="task-list">
          ${snoozed.map((t) => renderTaskRow(t, projects, { mode: "queue" })).join("")}
        </ul>
      </details>` : ""}`;
}

async function copyBrief() {
  const [tasks, projects] = await Promise.all([db.getAll("tasks"), db.getAll("projects")]);
  const md = formatAgentBrief(tasks, projects, { projectFilter });
  let copied = false;
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(md);
      copied = true;
    } catch {}
  }
  if (copied) {
    clearTimeout(copyTimer);
    copyNote = "Copied Markdown brief to clipboard.";
    announce(copyNote);
    await rerender();
    copyTimer = setTimeout(() => { copyNote = ""; rerender(); }, 3500);
  } else {
    openPanel(`
      <div class="sheet-head">
        <h2 id="panel-title">Agent Brief</h2>
        ${closeBtn}
      </div>
      <p class="hint">Copy this Markdown prompt into your coding agent:</p>
      <label class="field">
        <span class="visually-hidden">Agent brief markdown</span>
        <textarea rows="12" readonly autofocus>${esc(md)}</textarea>
      </label>`);
  }
}

export async function handleQueueClick(act, el) {
  if (act === "queue-proj") {
    projectFilter = el.dataset.v || "all";
    await rerender();
    return true;
  }
  if (act === "copy-brief") {
    await copyBrief();
    return true;
  }
  if (act === "queue-sync") {
    await triggerSyncNow();
    return true;
  }
  return false;
}

// Queue tab: switches between Active ("in_progress" + "queued") and a
// dedicated Finished ("done") list, with project filtering, Snoozed fold,
// GitHub sync banner, and one-tap "Copy Agent Brief".
import * as db from "./db.js";
import { queueTasks, doneTasks, splitSnoozed, buildBrief, formatAgentBrief, projectName } from "./tasks.js";
import { mark, esc, announce, openPanel, panelEl, closeBtn, singleFlight } from "./ui.js";
import { renderTaskRow } from "./task-sheet.js";
import { triggerSyncNow, isSyncBusy } from "./sync-view.js";

let rerender = () => {};
export function setQueueRerender(fn) { rerender = fn; }

let queueTab = "active";
let projectFilter = "all";
let copyNote = "";
let copyTimer = null;
const handoffBusy = new Set();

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
  const allActiveCount = splitSnoozed(allQueued).active.length;
  const allDone = doneTasks(tasks);
  const showingFinished = queueTab === "finished";

  const scopeItems = showingFinished ? allDone : allQueued;
  const activeProjectIds = [...new Set(scopeItems.map((t) => t.project))];
  if (projectFilter !== "all" && !activeProjectIds.includes(projectFilter)) projectFilter = "all";

  const filtered = projectFilter === "all" ? scopeItems : scopeItems.filter((t) => t.project === projectFilter);
  const { active: visible, snoozed } = showingFinished ? { active: filtered, snoozed: [] } : splitSnoozed(filtered);
  const inProgress = showingFinished ? [] : visible.filter((t) => t.status === "in_progress");
  const ready = showingFinished ? [] : visible.filter((t) => t.status === "queued");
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

  const subTabs = `
    <div class="seg-tabs" role="tablist" aria-label="Queue view">
      <button type="button" role="tab" data-act="queue-tab" data-v="active" aria-selected="${!showingFinished}">Active <span class="seg-count">${allActiveCount}</span></button>
      <button type="button" role="tab" data-act="queue-tab" data-v="finished" aria-selected="${showingFinished}">Finished <span class="seg-count">${allDone.length}</span></button>
    </div>`;

  const projectChips = activeProjectIds.length > 1 ? `
    <div class="chip-row" role="group" aria-label="${showingFinished ? "Filter finished items by project" : "Filter queue by project"}">
      <button type="button" class="chip" data-act="queue-proj" data-v="all" aria-pressed="${projectFilter === "all"}">All (${scopeItems.length})</button>
      ${activeProjectIds.map((pid) => {
        const n = scopeItems.filter((t) => t.project === pid).length;
        return `<button type="button" class="chip" data-act="queue-proj" data-v="${esc(pid)}" aria-pressed="${projectFilter === pid}">${esc(projectName(projects, pid))} (${n})</button>`;
      }).join("")}
    </div>` : "";

  if (showingFinished) {
    return `
      <div class="section-head top-head">
        <h2>Finished</h2>
        <span class="count-pill">${visible.length}</span>
      </div>
      ${subTabs}
      ${projectChips}
      ${visible.length ? `
        <ul class="task-list">
          ${visible.map((t) => renderTaskRow(t, projects, { mode: "done" })).join("")}
        </ul>
        <p class="hint list-tip">Completed items move here automatically. Tap an item for notes, tap Reopen to send back to Inbox, or swipe left to delete.</p>` : `
        <div class="card empty">
          <p><strong>Nothing finished yet.</strong></p>
          <p class="hint">When you or an agent mark a queued item Done, it clears out of Active and lands here.</p>
        </div>`}`;
  }

  return `
    <div class="section-head top-head">
      <h2>Agent Queue</h2>
      <span class="count-pill">${visible.length}</span>
    </div>
    ${subTabs}
    ${token ? syncBanner : ""}
    ${projectChips}
    <div class="queue-tools">
      ${visible.length ? `
        <button type="button" class="btn ghost" data-act="copy-brief">${mark("copy")}Copy queue brief · ${visible.length} ${visible.length === 1 ? "item" : "items"}</button>
        <p class="hint">For just one item, tap <strong>Brief</strong> below.</p>` : ""}
      ${copyNote ? `<p class="msg good" role="status">${esc(copyNote)}</p>` : ""}
    </div>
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
        <p><strong>${snoozed.length ? "Queue is clear for now." : "Queue is clear."}</strong></p>
        <p class="hint">${snoozed.length ? `${snoozed.length} item${snoozed.length === 1 ? "" : "s"} snoozed below until ready.` : "Use <strong>Queue for Agent</strong> when capturing a thought, or queue a saved item from Inbox."}</p>
        <a class="btn ghost" href="#inbox">Go to Inbox</a>
      </div>` : ""}
    ${snoozed.length ? `
      <details class="snoozed-fold">
        <summary>Snoozed <span class="count-pill">${snoozed.length}</span></summary>
        <ul class="task-list">
          ${snoozed.map((t) => renderTaskRow(t, projects, { mode: "queue" })).join("")}
        </ul>
      </details>` : ""}
    ${token ? "" : syncBanner}`;
}

function selectRecoverable(ta, text) {
  if (!ta) return;
  if (text !== undefined) ta.value = text;
  ta.focus?.();
  ta.select?.();
  ta.setSelectionRange?.(0, ta.value.length);
}

async function copyBrief() {
  const [tasks, projects] = await Promise.all([db.getAll("tasks"), db.getAll("projects")]);
  const md = formatAgentBrief(tasks, projects, { projectFilter });
  let copied = false;
  try {
    await navigator.clipboard.writeText(md);
    copied = true;
  } catch { /* The clipboard may be missing, blocked or denied. */ }
  if (copied) {
    clearTimeout(copyTimer);
    copyNote = "Copied Markdown brief to clipboard.";
    announce(copyNote);
    await rerender();
    copyTimer = setTimeout(() => {
      copyNote = "";
      if (!globalThis.location || globalThis.location.hash === "#queue") rerender();
    }, 3500);
    copyTimer?.unref?.();
  } else {
    const fallbackMsg = "Clipboard unavailable. Copy the selected text manually.";
    openPanel(`
      <div class="sheet-head">
        <h2 id="panel-title">Agent Brief</h2>
        ${closeBtn}
      </div>
      <p class="hint" role="status">${esc(fallbackMsg)}</p>
      <label class="field">
        <span>Queue handoff</span>
        <textarea class="brief-preview" rows="12" readonly autofocus></textarea>
      </label>`);
    selectRecoverable(panelEl()?.querySelector(".brief-preview"), md);
    announce(fallbackMsg);
  }
}

export async function handleQueueClick(act, el) {
  if (act === "build-brief") {
    await singleFlight(handoffBusy, "handoff", async () => {
      const [task, projects] = await Promise.all([db.get("tasks", el.dataset.id), db.getAll("projects")]);
      const md = buildBrief(task ? [task] : [], projects, el.dataset.id);
      openPanel(`
        <div class="sheet-head"><h2 id="panel-title">Build brief</h2>${closeBtn}</div>
        <p class="hint">${esc(projectName(projects, task.project))} · One private item</p>
        <p class="brief-title">${esc(task.title)}</p>
        <label class="field"><span>Private handoff</span>
          <textarea class="brief-preview" rows="10" readonly></textarea>
        </label>
        <button type="button" class="btn" data-act="copy-one">Copy build brief</button>
        <p class="hint" role="status"></p>`, {
        async click(action) {
          if (action !== "copy-one") return;
          const message = panelEl()?.querySelector('[role="status"]');
          const preview = panelEl()?.querySelector(".brief-preview");
          try {
            await navigator.clipboard.writeText(md);
            const okMsg = "Copied. Paste into your agent to review or build.";
            if (message && message.isConnected !== false) message.textContent = okMsg;
            announce(okMsg);
          } catch {
            const fallbackMsg = "Clipboard unavailable. Copy the selected text manually.";
            if (preview && preview.isConnected !== false) selectRecoverable(preview);
            if (message && message.isConnected !== false) message.textContent = fallbackMsg;
            announce(fallbackMsg);
          }
        },
      });
      const preview = panelEl()?.querySelector(".brief-preview");
      if (preview) preview.value = md;
    });
    return true;
  }
  if (act === "queue-tab") {
    const next = el.dataset.v === "finished" ? "finished" : "active";
    if (queueTab !== next) {
      queueTab = next;
      projectFilter = "all";
    }
    await rerender();
    return true;
  }
  if (act === "queue-proj") {
    projectFilter = el.dataset.v || "all";
    await rerender();
    return true;
  }
  if (act === "copy-brief") {
    await singleFlight(handoffBusy, "handoff", () => copyBrief());
    return true;
  }
  if (act === "queue-sync") {
    await triggerSyncNow();
    return true;
  }
  return false;
}

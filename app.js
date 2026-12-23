// shiori app shell: five tabs (Inbox / Queue / News / Saved / Sync) rendered into
// <main id="view">, with hash navigation, bottom sheet editing, swipe-left-to-delete
// with Undo, and optional GitHub Sync for Mac coding agents.
import * as db from "./db.js";
import { esc, $, initPanel, initUndoBar, focusKey, restoreFocus, singleFlight } from "./ui.js";
import { initContrast } from "./contrast.js";
import { setTaskSheetRerender, openTaskSheet, deleteTaskWithUndo, setTaskStatus, wakeTask, bindSwipeDelete } from "./task-sheet.js";
import { isSnoozed } from "./tasks.js";
import { inboxView, handleInboxClick, handleInboxInput, handleInboxSubmit, setInboxRerender, stopVoice, syncCaptureSizing } from "./inbox-view.js";
import { queueView, handleQueueClick, setQueueRerender } from "./queue-view.js";
import { savedView, handleSavedClick, handleSavedInput, setSavedRerender } from "./saved-view.js";
import { newsView, handleNewsClick, handleNewsChange, setNewsRerender } from "./news-view.js";
import { syncView, handleSyncAct, handleSyncSubmit, setSyncHooks, doImport, autoSync, hideSyncNotice } from "./sync-view.js";

const TABS = ["inbox", "queue", "news", "saved", "sync"];
const TAB_TITLES = { inbox: "Inbox", queue: "Queue", news: "News", saved: "Saved", sync: "Sync" };
const view = $("#view");
const fileInput = $("#import-file");
const busyEls = new WeakSet();

let storeError = null;

function currentTab() {
  const t = location.hash.slice(1);
  return TABS.includes(t) ? t : "inbox";
}

const RENDER = {
  inbox: (tasks) => (storeError ? `<h2>Inbox</h2>` : inboxView(tasks)),
  queue: (tasks) => (storeError ? `<h2>Agent Queue</h2>` : queueView(tasks)),
  news: (tasks) => (storeError ? `<h2>AI News</h2>` : newsView(tasks)),
  saved: (tasks) => (storeError ? `<h2>Saved</h2>` : savedView(tasks)),
  sync: (tasks) => (storeError ? `<h2>Sync &amp; Settings</h2>` : syncView(tasks)),
};

async function updateBadges(tasks) {
  if (storeError) return;
  try {
    const list = tasks ?? await db.getAll("tasks");
    const inboxN = list.filter((t) => (t.status === "inbox" || t.status === "reminder") && !isSnoozed(t)).length;
    const queueN = list.filter((t) => (t.status === "queued" || t.status === "in_progress") && !isSnoozed(t)).length;
    const setBadge = (tab, n) => {
      const el = document.querySelector(`.tabs button[data-tab="${tab}"] .tab-badge`);
      if (!el) return;
      el.textContent = n > 99 ? "99+" : String(n);
      el.hidden = n === 0;
    };
    setBadge("inbox", inboxN);
    setBadge("queue", queueN);
  } catch {}
}

function updateDate() {
  const now = new Date();
  const stamp = $("#today-stamp");
  stamp.dateTime = now.toISOString();
  stamp.textContent = now.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) updateDate();
});

let renderSeq = 0;
let lastRenderedTab = null;
async function render() {
  const seq = ++renderSeq;
  const tab = currentTab();
  const switchedTab = lastRenderedTab !== null && lastRenderedTab !== tab;
  updateDate();
  document.title = `${TAB_TITLES[tab]} · shiori`;
  for (const b of document.querySelectorAll(".tabs button")) {
    const on = b.dataset.tab === tab;
    b.classList.toggle("on", on);
    if (on) b.setAttribute("aria-current", "page"); else b.removeAttribute("aria-current");
  }
  const banner = storeError
    ? `<div class="card warn-card" role="alert"><strong>Storage is unavailable.</strong> <span class="small">${esc(storeError)} Nothing you enter will be saved.</span></div>`
    : "";
  // Read tasks once per render cycle and share the promise between the active view and tab badges.
  const tasksPromise = storeError ? null : db.getAll("tasks");
  tasksPromise?.catch(() => {});
  let html;
  try { html = await RENDER[tab](tasksPromise); }
  catch (e) { html = `<div class="card warn-card" role="alert"><strong>Something went wrong.</strong> <span class="small">${esc(e.message)}</span></div>`; }
  if (seq !== renderSeq) return;

  const commit = () => {
    const active = view.contains(document.activeElement) ? focusKey(document.activeElement) : null;
    view.innerHTML = banner + html;
    syncCaptureSizing(view);
    const again = active && view.querySelector(active);
    if (again && !again.disabled) again.focus({ preventScroll: true });
    else if (active) view.focus({ preventScroll: true });
    restoreFocus(view);
  };
  const reducedMotion = globalThis.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
  if (switchedTab && typeof document.startViewTransition === "function" && !reducedMotion) {
    const vt = document.startViewTransition(commit);
    vt.ready.catch(() => {});
    vt.finished.catch(() => {});
  } else {
    commit();
  }
  lastRenderedTab = tab;
  if (tasksPromise) {
    tasksPromise.then((tasks) => { if (seq === renderSeq) updateBadges(tasks); }).catch(() => {});
  }
}

setTaskSheetRerender(() => render());
setInboxRerender(() => render());
setQueueRerender(() => render());
setSavedRerender(() => render());
setNewsRerender(() => render());
setSyncHooks({ rerender: () => render() });

initContrast();
initPanel();
initUndoBar();
bindSwipeDelete(view, (id) => {
  deleteTaskWithUndo(id).catch((err) => alert(`That did not work: ${err.message}`));
});

view.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  if (!el || !view.contains(el)) return;
  if (el.tagName === "INPUT" && el.type === "checkbox") return;
  const act = el.dataset.act;
  singleFlight(busyEls, el, async () => {
    if (act === "sync-notice-hide") { await hideSyncNotice(); await render(); return; }
    if (act === "task-edit") { await openTaskSheet(el.dataset.id); return; }
    if (act === "task-queue") { await setTaskStatus(el.dataset.id, "queued"); return; }
    if (act === "task-check") { await setTaskStatus(el.dataset.id, "checked"); return; }
    if (act === "task-uncheck") { await setTaskStatus(el.dataset.id, "reminder"); return; }
    if (act === "task-done") { await setTaskStatus(el.dataset.id, "done"); return; }
    if (act === "task-inbox") { await setTaskStatus(el.dataset.id, "inbox"); return; }
    if (act === "task-wake") { await wakeTask(el.dataset.id); return; }
    if (await handleInboxClick(act, el)) return;
    if (await handleQueueClick(act, el)) return;
    if (await handleSavedClick(act, el)) return;
    if (await handleNewsClick(act, el)) return;
    await handleSyncAct(act, el);
  })?.catch((err) => alert(`That did not work: ${err.message}`));
});

view.addEventListener("input", (e) => {
  if (handleInboxInput(e)) return;
  handleSavedInput(e).catch((err) => alert(`That did not work: ${err.message}`));
});

view.addEventListener("keydown", (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && e.target?.id === "capture-title") {
    const form = e.target.closest('form[data-form="quick-capture"]');
    if (form) {
      e.preventDefault();
      form.requestSubmit();
    }
  }
});

view.addEventListener("change", (e) => {
  if (handleInboxInput(e)) return;
  const act = e.target.dataset?.act;
  if (act === "news-day") {
    handleNewsChange(e).catch((err) => alert(`That did not work: ${err.message}`));
    return;
  }
  if (act === "sync-autosync") {
    handleSyncAct(act, e.target).catch((err) => alert(`That did not work: ${err.message}`));
  }
});

view.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const submitter = e.submitter || null;
  singleFlight(busyEls, form, async () => {
    if (await handleInboxSubmit(form, submitter)) return;
    await handleSyncSubmit(form);
  })?.catch((err) => alert(`That did not work: ${err.message}`));
});

document.querySelector(".tabs").addEventListener("click", (e) => {
  const b = e.target.closest("button[data-tab]");
  if (!b) return;
  stopVoice();
  if (location.hash !== `#${b.dataset.tab}`) location.hash = b.dataset.tab;
  else render();
  window.scrollTo(0, 0);
});

window.addEventListener("hashchange", () => {
  stopVoice();
  render();
  view.focus({ preventScroll: true });
});

fileInput.addEventListener("change", async () => {
  const file = fileInput.files[0];
  fileInput.value = "";
  if (!file) return;
  try { await doImport(file); }
  catch (err) { alert(`Import failed: ${err.message}`); }
});

// ---------- start ----------

try {
  await db.openDB();
  if (!(await db.getMeta("createdAt", null))) await db.setMeta("createdAt", new Date().toISOString());
  await db.seedDefaults();
} catch (e) {
  storeError = e.message;
}

await render();
if (!storeError) autoSync();

if ("serviceWorker" in navigator && location.protocol === "https:") {
  navigator.serviceWorker.register("sw.js").catch(() => {});
}

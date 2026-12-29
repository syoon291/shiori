// Small shared UI helpers: escaping, live announcements, the bottom sheet
// (#panel-dialog), focus restoration across re-renders, and the Undo toast bar.

export const $ = (sel, root = document) => root.querySelector(sel);

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function autoGrow(el, maxPx = 440) {
  if (!el || el.tagName !== "TEXTAREA") return;
  const limit = Number(el.dataset?.autogrowMax || maxPx) || maxPx;
  const winX = typeof globalThis.scrollX === "number" ? globalThis.scrollX : null;
  const winY = typeof globalThis.scrollY === "number" ? globalThis.scrollY : null;
  const sheet = el.closest?.(".sheet") || null;
  const sheetTop = sheet ? sheet.scrollTop : null;
  const taTop = typeof el.scrollTop === "number" ? el.scrollTop : null;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, limit)}px`;
  if (taTop !== null && el.scrollTop !== taTop) el.scrollTop = taTop;
  if (sheet && sheetTop !== null && sheet.scrollTop !== sheetTop) sheet.scrollTop = sheetTop;
  if (winX !== null && winY !== null && typeof globalThis.scrollTo === "function" && (globalThis.scrollX !== winX || globalThis.scrollY !== winY)) {
    globalThis.scrollTo(winX, winY);
  }
}

export function syncTextareas(root = document) {
  if (!root?.querySelectorAll) return;
  for (const ta of root.querySelectorAll("textarea[data-autogrow]")) autoGrow(ta);
}

let announceTimer = null;
export function announce(text) {
  const el = document.getElementById("announcer");
  if (!el) return;
  clearTimeout(announceTimer);
  el.textContent = "";
  announceTimer = setTimeout(() => { el.textContent = text; }, 120);
  announceTimer?.unref?.();
}

export function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// One tap = one write. run() is called only when `key` is not already in `busy`.
export function singleFlight(busy, key, run) {
  if (busy.has(key)) return null;
  busy.add(key);
  let p;
  try { p = Promise.resolve(run()); } catch (err) { busy.delete(key); throw err; }
  return p.finally(() => busy.delete(key));
}

const busyEls = new WeakSet();
const dialog = () => $("#panel-dialog");
const panel = () => $("#panel");

// ---------- focus that survives a re-render ----------

export function focusKey(el) {
  if (!el?.dataset?.act) return null;
  return Object.entries(el.dataset)
    .map(([k, v]) => `[data-${k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}="${CSS.escape(v)}"]`)
    .join("");
}

let pendingFocus = null;
export function restoreFocus(root) {
  if (!pendingFocus) return;
  const el = root.querySelector(pendingFocus);
  pendingFocus = null;
  if (el) el.focus(); else root.focus({ preventScroll: true });
}

function returnFocus(op) {
  if (!op || op.isConnected) return;
  const key = focusKey(op);
  const root = $("#view");
  const el = key && root.querySelector(key);
  if (el) { el.focus(); return; }
  pendingFocus = key;
  if (!key) root.focus({ preventScroll: true });
  else setTimeout(() => {
    if (pendingFocus !== key) return;
    pendingFocus = null;
    const a = document.activeElement;
    if (!a || a === document.body || a === document.documentElement || !a.isConnected) root.focus({ preventScroll: true });
  }, 1000);
}

// ---------- panel (general bottom sheet) ----------

let handlers = {};
let opener = null;

export function openPanel(html, h = {}) {
  handlers = h;
  panel().innerHTML = html;
  const d = dialog();
  if (!d.open) { opener = document.activeElement; d.showModal(); }
  syncTextareas(panel());
  panel().querySelector("[autofocus]")?.focus();
}

export function swapPanel(html, h) {
  if (h) handlers = h;
  panel().innerHTML = html;
  syncTextareas(panel());
  panel().querySelector("[autofocus]")?.focus();
  panel().scrollTop = 0;
}

export function closePanel() {
  const d = dialog();
  if (d.open) d.close();
}

export function panelEl() { return panel(); }

export function initPanel() {
  const d = dialog();
  const p = panel();
  p.addEventListener("click", (e) => {
    const el = e.target.closest("[data-act]");
    if (!el || !p.contains(el)) return;
    if (el.dataset.act === "close") { closePanel(); return; }
    const h = handlers;
    singleFlight(busyEls, el, () => h.click?.(el.dataset.act, el, e))
      ?.catch((err) => globalThis.alert?.(`That did not work: ${err.message}`));
  });
  p.addEventListener("submit", (e) => {
    e.preventDefault();
    const h = handlers;
    singleFlight(busyEls, e.target, () => h.submit?.(e.target, e))
      ?.catch((err) => globalThis.alert?.(`That did not work: ${err.message}`));
  });
  p.addEventListener("input", (e) => {
    if (e.target?.matches?.("textarea[data-autogrow]")) autoGrow(e.target);
    handlers.input?.(e);
  });
  p.addEventListener("change", (e) => {
    if (e.target.matches("select, input[type=radio], input[type=checkbox]")) handlers.input?.(e);
  });
  d.addEventListener("click", (e) => { if (e.target === d) closePanel(); });
  d.addEventListener("close", () => {
    d.classList.remove("dragging");
    d.style.transform = "";
    handlers.close?.();
    handlers = {};
    const op = opener;
    opener = null;
    setTimeout(() => returnFocus(op), 0);
  });

  // Drag-down-to-dismiss on the mobile bottom sheet (grabber or top of scrolled sheet).
  let drag = null;
  d.addEventListener("touchstart", (e) => {
    if (!d.open || e.touches.length !== 1) return;
    const target = e.target?.closest ? e.target : e.target?.parentElement;
    const onGrabber = Boolean(target?.closest(".sheet-grabber-wrap"));
    if (!onGrabber && (p.scrollTop > 0 || target?.closest("textarea, input, select"))) return;
    const scrollable = !onGrabber && target?.closest(".brief-title");
    if (scrollable && scrollable.scrollTop > 0) return;
    const t = e.touches[0];
    drag = { y0: t.clientY, dy: 0, t0: Date.now(), active: onGrabber };
  }, { passive: true });
  d.addEventListener("touchmove", (e) => {
    if (!drag || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - drag.y0;
    if (!drag.active) {
      if (dy < 10) { if (dy < -6) drag = null; return; }
      if (p.scrollTop > 0) { drag = null; return; }
      drag.active = true;
    }
    if (dy <= 0) { d.style.transform = ""; return; }
    drag.dy = dy;
    d.classList.add("dragging");
    d.style.transform = `translateY(${Math.round(dy)}px)`;
    e.preventDefault();
  }, { passive: false });
  const endDrag = () => {
    if (!drag) return;
    const s = drag;
    drag = null;
    d.classList.remove("dragging");
    const elapsed = Math.max(1, Date.now() - s.t0);
    const velocity = s.dy / elapsed;
    if (s.active && (s.dy > 96 || (s.dy > 42 && velocity > 0.45))) {
      d.style.transform = "";
      closePanel();
    } else {
      d.style.transform = "";
    }
  };
  d.addEventListener("touchend", endDrag, { passive: true });
  d.addEventListener("touchcancel", endDrag, { passive: true });
}

export const closeBtn = `<button type="button" class="icon-btn" data-act="close" aria-label="Close"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>`;

// ---------- undo toast bar ----------

let undoAction = null;
let undoTimer = null;

export function hideUndo() {
  const bar = $("#undo-bar");
  clearTimeout(undoTimer);
  undoTimer = null;
  undoAction = null;
  if (bar) bar.hidden = true;
}

export function offerUndo(message, onUndo, durationMs = 6000) {
  const bar = $("#undo-bar");
  const textEl = $("#undo-text");
  if (!bar || !textEl) return;
  clearTimeout(undoTimer);
  undoAction = onUndo;
  textEl.textContent = message;
  bar.hidden = false;
  announce(`${message} Tap Undo to restore.`);
  undoTimer = setTimeout(hideUndo, durationMs);
}

export function initUndoBar() {
  const bar = $("#undo-bar");
  if (!bar) return;
  bar.addEventListener("click", (e) => {
    const btn = e.target.closest("[data-act]");
    if (!btn) return;
    if (btn.dataset.act === "undo-dismiss") {
      hideUndo();
      return;
    }
    if (btn.dataset.act === "undo-run" && undoAction) {
      const fn = undoAction;
      hideUndo();
      singleFlight(busyEls, btn, async () => {
        await fn();
        announce("Restored.");
      })?.catch((err) => globalThis.alert?.(`That did not work: ${err.message}`));
    }
  });
}

/** Hand-drawn, 24-unit marks shared by the composer and task metadata. */
const paths = {
  idea: "M9 17c0-3-4-3.5-4-8a7 7 0 1 1 14 0c0 4.5-4 5-4 8ZM10 21h4M10 9a2 2 0 0 1 2-2",
  task: "M19 12v6a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h9M9 11l3 3 9-10",
  bug: "M6 13a6 6 0 0 1 12 0v2a6 6 0 0 1-12 0ZM9 8V6a3 3 0 1 1 6 0v2M3 7l4 3m14-3-4 3M2 14h4m12 0h4M3 21l4-3m14 3-4-3M12 13v8",
  folder: "M3 6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2ZM3 10h18",
  flag: "M5 21V4c5-4 9 4 15 0v10c-6 4-10-4-15 0",
  down: "m6 9 6 6 6-6",
  note: "M5 3h14a1 1 0 0 1 1 1v10l-7 7H5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1ZM13 21v-7h7M8 8h8M8 12h2",
  arrow: "M4 12h16m-7-7 7 7-7 7",
  bookmark: "M6 4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17l-6-4-6 4Z",
  filters: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7ZM13 14h4v6h-4Z",
  copy: "M10 8h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2h-9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2ZM15 5V3H3v12h2",
  sort: "M3 5h15M3 11h9M3 17h5m10-7v11m-4-4 4 4 4-4",
};
export function mark(name) {
  return `<svg class="mark" aria-hidden="true" viewBox="0 0 24 24"><path d="${paths[name]}"/></svg>`;
}

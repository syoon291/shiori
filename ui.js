// Small shared UI helpers: escaping, live announcements, the bottom sheet
// (#panel-dialog), focus restoration across re-renders, and the Undo toast bar.

export const $ = (sel, root = document) => root.querySelector(sel);

export const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function autoGrow(el, maxPx = 440) {
  if (!el || el.tagName !== "TEXTAREA") return;
  const limit = Number(el.dataset?.autogrowMax || maxPx) || maxPx;
  el.style.height = "auto";
  el.style.height = `${Math.min(el.scrollHeight, limit)}px`;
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
    singleFlight(busyEls, el, () => h.click?.(el.dataset.act, el, e));
  });
  p.addEventListener("submit", (e) => {
    e.preventDefault();
    const h = handlers;
    singleFlight(busyEls, e.target, () => h.submit?.(e.target, e));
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
    const onGrabber = Boolean(e.target.closest(".sheet-grabber-wrap"));
    if (!onGrabber && (p.scrollTop > 0 || e.target.closest("textarea, input, select"))) return;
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
      });
    }
  });
}

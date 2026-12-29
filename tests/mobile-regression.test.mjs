import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as db from "../db.js";
import { autoGrow, initPanel, openPanel, closePanel, panelEl } from "../ui.js";
import { inboxView, handleInboxClick, handleInboxInput, handleInboxSubmit, setInboxRerender } from "../inbox-view.js";
import { queueView, handleQueueClick, setQueueRerender } from "../queue-view.js";
import { savedView } from "../saved-view.js";
import { openTaskSheet, setTaskStatus, setTaskSheetRerender } from "../task-sheet.js";
import { DEFAULT_PROJECTS } from "../tasks.js";

// Persistent in-memory IndexedDB fake with optional write/read latency hooks
// and handle close simulation to model real browser reload persistence.
function createFakeIndexedDB({ delayGetMs = 0, delayPutMs = 0 } = {}) {
  const original = globalThis.indexedDB;
  const databases = new Map();
  const handles = [];
  let putCalls = 0;

  function ensureDb(name) {
    if (!databases.has(name)) {
      const stores = new Map();
      if (name === db.DB_NAME) {
        stores.set("meta", new Map());
        stores.set("tasks", new Map());
        stores.set("projects", new Map(DEFAULT_PROJECTS.map((p) => [p.id, { ...p }])));
        stores.set("deleted", new Map());
      } else {
        stores.set("kv", new Map());
      }
      databases.set(name, stores);
    }
    return databases.get(name);
  }

  const keyFor = (storeName, record) => (storeName === "meta" || storeName === "kv" ? record.key : record.id);
  const schedule = (ms, fn) => (ms > 0 ? setTimeout(fn, ms) : queueMicrotask(fn));

  globalThis.indexedDB = {
    open(name) {
      const req = {};
      const stores = ensureDb(name);
      const handle = {
        name,
        closed: false,
        objectStoreNames: [...stores.keys()],
        onversionchange: null,
        onclose: null,
        close() {
          this.closed = true;
          this.onclose?.();
        },
        transaction(storeNames) {
          if (this.closed) throw new Error("InvalidStateError: database is closed");
          const names = Array.isArray(storeNames) ? storeNames : [storeNames];
          const tx = {
            oncomplete: null,
            onerror: null,
            onabort: null,
            objectStore(storeName) {
              if (!names.includes(storeName)) throw new Error(`Store ${storeName} not in transaction`);
              const map = stores.get(storeName);
              return {
                get(key) {
                  const r = {};
                  schedule(delayGetMs, () => {
                    r.result = map.has(key) ? structuredClone(map.get(key)) : undefined;
                    r.onsuccess?.();
                  });
                  return r;
                },
                getAll() {
                  const r = {};
                  schedule(delayGetMs, () => {
                    r.result = [...map.values()].map((v) => structuredClone(v));
                    r.onsuccess?.();
                  });
                  return r;
                },
                put(record) {
                  putCalls++;
                  const copy = structuredClone(record);
                  schedule(delayPutMs, () => {
                    map.set(keyFor(storeName, copy), copy);
                    tx.oncomplete?.();
                  });
                },
                delete(key) {
                  schedule(delayPutMs, () => {
                    map.delete(key);
                    tx.oncomplete?.();
                  });
                },
              };
            },
          };
          return tx;
        },
      };
      handles.push(handle);
      queueMicrotask(() => {
        req.result = handle;
        req.onsuccess?.();
      });
      return req;
    },
  };

  return {
    get putCalls() { return putCalls; },
    set putCalls(v) { putCalls = v; },
    store(dbName, storeName) { return ensureDb(dbName).get(storeName); },
    simulateReload() {
      for (const h of handles.splice(0)) {
        if (!h.closed) h.close();
      }
    },
    restore() {
      for (const h of handles.splice(0)) {
        if (!h.closed) h.close();
      }
      if (original === undefined) delete globalThis.indexedDB;
      else globalThis.indexedDB = original;
    },
  };
}

function createFakePanelDom() {
  const originalDoc = globalThis.document;
  const originalFormData = globalThis.FormData;

  function makeEventTarget() {
    const listeners = new Map();
    return {
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, event) {
        for (const fn of listeners.get(type) || []) fn(event);
      },
    };
  }

  function makeTextarea(initialValue = "") {
    return {
      tagName: "TEXTAREA",
      value: initialValue,
      isConnected: true,
      focused: false,
      selectionStart: 0,
      selectionEnd: 0,
      style: { height: "" },
      dataset: { autogrowMax: "440" },
      scrollHeight: 160,
      scrollTop: 0,
      focus() { this.focused = true; },
      select() {
        this.selectionStart = 0;
        this.selectionEnd = this.value.length;
      },
      setSelectionRange(start, end) {
        this.selectionStart = start;
        this.selectionEnd = end;
      },
      matches(sel) { return sel.includes("textarea"); },
      closest(sel) { return sel.includes("textarea") ? this : null; },
    };
  }

  const classes = new Set();
  const dialogEvents = makeEventTarget();
  const panelEvents = makeEventTarget();

  let statusEl = null;
  let previewEl = null;
  let openCalls = 0;
  let closeCalls = 0;

  const panel = {
    ...panelEvents,
    _html: "",
    scrollTop: 0,
    get innerHTML() { return this._html; },
    set innerHTML(html) {
      this._html = html;
      statusEl = { textContent: "", isConnected: true };
      const match = html.match(/role="status">([^<]*)</);
      if (match) statusEl.textContent = match[1];
      previewEl = html.includes("brief-preview") ? makeTextarea("") : null;
    },
    contains() { return true; },
    querySelector(sel) {
      if (sel === ".brief-preview") return previewEl;
      if (sel === '[role="status"]') return statusEl;
      if (sel === "[autofocus]") return previewEl;
      return null;
    },
    querySelectorAll() { return []; },
  };

  const dialog = {
    ...dialogEvents,
    open: false,
    style: { transform: "" },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      contains(c) { return classes.has(c); },
    },
    showModal() {
      openCalls++;
      this.open = true;
    },
    close() {
      closeCalls++;
      this.open = false;
      this.dispatch("close", {});
    },
  };

  const view = { focus() {}, querySelector() { return null; } };
  const announcer = { textContent: "" };

  globalThis.document = {
    activeElement: null,
    body: {},
    documentElement: {},
    querySelector(sel) {
      if (sel === "#panel-dialog") return dialog;
      if (sel === "#panel") return panel;
      if (sel === "#view") return view;
      return null;
    },
    getElementById(id) {
      if (id === "announcer") return announcer;
      if (id === "panel-dialog") return dialog;
      if (id === "panel") return panel;
      if (id === "view") return view;
      return null;
    },
  };

  // Minimal FormData shim when submitting plain fake form objects.
  globalThis.FormData = class {
    constructor(form) { this._map = new Map(Object.entries(form._values || {})); }
    get(k) { return this._map.has(k) ? this._map.get(k) : ""; }
  };

  return {
    dialog,
    panel,
    announcer,
    makeTextarea,
    get openCalls() { return openCalls; },
    get closeCalls() { return closeCalls; },
    get previewEl() { return previewEl; },
    get statusEl() { return statusEl; },
    restore() {
      if (dialog.open) dialog.close();
      if (originalDoc === undefined) delete globalThis.document;
      else globalThis.document = originalDoc;
      if (originalFormData === undefined) delete globalThis.FormData;
      else globalThis.FormData = originalFormData;
    },
  };
}

function mockClipboard(impl) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: impl === undefined ? {} : { clipboard: impl },
  });
  return () => {
    if (desc) Object.defineProperty(globalThis, "navigator", desc);
    else delete globalThis.navigator;
  };
}

function makeCaptureForm({ title, notes = "", destination = "agent", priority = "next", project = "general" }) {
  return {
    dataset: { form: "quick-capture", destination },
    elements: {
      title: { value: title },
      notes: { value: notes },
      priority: { value: priority },
      project: { value: project },
    },
  };
}

// ---------- Flow (a): Long multiline capture & edit ----------

test("Flow (a): CSS and markup enforce >=108px multiline textareas, 55dvh/440px caps, and overflow-x clip", async (t) => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /html,\s*body\s*\{[^}]*overflow-x:\s*clip/);
  assert.match(css, /\.capture-row textarea\s*\{[^}]*min-height:\s*112px;[^}]*max-height:\s*55dvh;[^}]*overflow-y:\s*auto/);
  assert.match(css, /\.field textarea\s*\{[^}]*min-height:\s*108px;[^}]*max-height:\s*55dvh;[^}]*overflow-y:\s*auto/);
  const fieldTaIdx = css.indexOf(".field textarea {");
  const briefIdx = css.indexOf(".field textarea.brief-preview {");
  assert.ok(fieldTaIdx > -1 && briefIdx > fieldTaIdx, ".field textarea.brief-preview must follow and override .field textarea");

  const idb = createFakeIndexedDB();
  const dom = createFakePanelDom();
  t.after(async () => {
    await handleInboxClick("destination", { dataset: { v: "agent" } });
    dom.restore();
    idb.restore();
  });

  setInboxRerender(() => {});
  setTaskSheetRerender(() => {});

  // Open Notes in Quick Capture and inspect rendered markup.
  await handleInboxClick("cap-notes", {});
  const inboxHtml = await inboxView();
  assert.match(inboxHtml, /<textarea id="capture-title" name="title" rows="4" data-autogrow data-autogrow-max="440"/);
  assert.match(inboxHtml, /<textarea name="notes" rows="4" data-autogrow data-autogrow-max="360"/);
  await handleInboxClick("cap-notes", {});

  // Create a synthetic multi-paragraph task and inspect Edit Item sheet markup.
  const longText = "Paragraph one of synthetic thought.\n\nParagraph two with extra details.\n\nParagraph three.";
  await db.put("tasks", {
    id: "t_multiline",
    title: longText,
    notes: "Line 1\nLine 2\nLine 3",
    kind: "idea",
    status: "inbox",
    priority: "next",
    project: "general",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    agentNote: "",
    snoozedUntil: "",
  });
  await openTaskSheet("t_multiline");
  assert.match(dom.panel.innerHTML, /<textarea name="title" rows="4" data-autogrow data-autogrow-max="440"/);
  assert.match(dom.panel.innerHTML, /<textarea name="notes" rows="4" data-autogrow data-autogrow-max="380"/);
});

test("Flow (a): autoGrow scales up to cap and preserves scroll offsets across height reflow", (t) => {
  const origScrollX = Object.getOwnPropertyDescriptor(globalThis, "scrollX");
  const origScrollY = Object.getOwnPropertyDescriptor(globalThis, "scrollY");
  const origScrollTo = Object.getOwnPropertyDescriptor(globalThis, "scrollTo");

  let winX = 0;
  let winY = 264;
  const scrollCalls = [];

  Object.defineProperty(globalThis, "scrollX", { configurable: true, get: () => winX });
  Object.defineProperty(globalThis, "scrollY", { configurable: true, get: () => winY });
  Object.defineProperty(globalThis, "scrollTo", {
    configurable: true,
    value(x, y) {
      winX = x;
      winY = y;
      scrollCalls.push([x, y]);
    },
  });

  t.after(() => {
    if (origScrollX) Object.defineProperty(globalThis, "scrollX", origScrollX); else delete globalThis.scrollX;
    if (origScrollY) Object.defineProperty(globalThis, "scrollY", origScrollY); else delete globalThis.scrollY;
    if (origScrollTo) Object.defineProperty(globalThis, "scrollTo", origScrollTo); else delete globalThis.scrollTo;
  });

  const sheet = { scrollTop: 95 };
  let currentHeight = "312px";
  const ta = {
    tagName: "TEXTAREA",
    dataset: { autogrowMax: "440" },
    scrollHeight: 260,
    scrollTop: 80,
    closest(sel) { return sel === ".sheet" ? sheet : null; },
    style: {
      get height() { return currentHeight; },
      set height(v) {
        currentHeight = v;
        if (v === "auto") {
          // Simulate browser clamping page & sheet scroll when height collapses.
          winY = 230;
          sheet.scrollTop = 0;
          ta.scrollTop = 0;
        }
      },
    },
  };

  autoGrow(ta);
  assert.equal(ta.style.height, "260px");
  assert.equal(winY, 264, "window scrollY must be restored after autoGrow collapse");
  assert.equal(sheet.scrollTop, 95, "bottom sheet scrollTop must be restored");
  assert.equal(ta.scrollTop, 80, "textarea scrollTop must be restored");
  assert.deepEqual(scrollCalls, [[0, 264]]);

  // Exceeding cap clamps cleanly at data-autogrow-max (440px).
  ta.scrollHeight = 980;
  autoGrow(ta);
  assert.equal(ta.style.height, "440px");

  // Blur `change` event with unchanged text must not trigger redundant height collapse.
  let autoCollapseCount = 0;
  const inputTa = {
    tagName: "TEXTAREA",
    name: "title",
    value: "Synthetic multiline draft",
    dataset: { autogrowMax: "440" },
    scrollHeight: 220,
    scrollTop: 0,
    closest(sel) { return sel.includes("quick-capture") ? {} : null; },
    style: {
      set height(v) { if (v === "auto") autoCollapseCount++; },
    },
  };
  handleInboxInput({ type: "input", target: inputTa });
  assert.equal(autoCollapseCount, 1);
  handleInboxInput({ type: "change", target: inputTa });
  assert.equal(autoCollapseCount, 1, "unchanged blur change event should not re-collapse textarea height");
});

test("Flow (a): touch scroll/drag inside textarea (including Text node target) never triggers sheet drag-to-dismiss", (t) => {
  const dom = createFakePanelDom();
  t.after(() => dom.restore());

  initPanel();
  openPanel('<textarea name="title" rows="4"></textarea>');
  assert.equal(dom.dialog.open, true);

  const textarea = dom.makeTextarea("Multi-paragraph\n\ntext");
  const textNode = { parentElement: textarea }; // WebKit can emit Text node as touch target (no .closest)

  for (const target of [textarea, textNode]) {
    let prevented = false;
    dom.dialog.dispatch("touchstart", { target, touches: [{ clientY: 120 }] });
    dom.dialog.dispatch("touchmove", {
      target,
      touches: [{ clientY: 280 }],
      preventDefault() { prevented = true; },
    });
    assert.equal(dom.dialog.classList.contains("dragging"), false);
    assert.equal(dom.dialog.style.transform, "");
    assert.equal(prevented, false);
    dom.dialog.dispatch("touchend", { target, touches: [] });
    assert.equal(dom.dialog.open, true, "sheet must remain open after touch inside textarea");
    assert.equal(dom.closeCalls, 0);
  }

  // Contrast: dragging the grabber pill downward still dismisses cleanly.
  const grabber = { closest(sel) { return sel === ".sheet-grabber-wrap" ? this : null; } };
  dom.dialog.dispatch("touchstart", { target: grabber, touches: [{ clientY: 40 }] });
  dom.dialog.dispatch("touchmove", { target: grabber, touches: [{ clientY: 180 }], preventDefault() {} });
  assert.equal(dom.dialog.classList.contains("dragging"), true);
  dom.dialog.dispatch("touchend", { target: grabber, touches: [] });
  assert.equal(dom.dialog.open, false);
  assert.equal(dom.closeCalls, 1);
});

// ---------- Flow (b): Clipboard denial with recoverable text ----------

test("Flow (b): clipboard NotAllowedError and missing clipboard present recoverable selected text on both queue and single briefs", async (t) => {
  const idb = createFakeIndexedDB();
  const dom = createFakePanelDom();
  let restoreClip = mockClipboard({
    writeText: () => Promise.reject(Object.assign(new Error("Clipboard write denied"), { name: "NotAllowedError" })),
  });

  t.after(() => {
    restoreClip();
    dom.restore();
    idb.restore();
  });

  setQueueRerender(() => {});
  initPanel();

  await db.put("tasks", {
    id: "t_clip1",
    title: "Synthetic queued item for clipboard denial test",
    notes: "Paragraph one\nParagraph two",
    kind: "task",
    status: "queued",
    priority: "now",
    project: "app",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    agentNote: "",
    snoozedUntil: "",
  });

  // 1) Queue brief (`copy-brief`) under NotAllowedError.
  await handleQueueClick("copy-brief", { dataset: {} });
  assert.equal(dom.dialog.open, true);
  assert.ok(dom.previewEl, "queue brief fallback must render recoverable textarea");
  assert.match(dom.previewEl.value, /Synthetic queued item for clipboard denial test/);
  assert.match(dom.previewEl.value, /Paragraph two/);
  assert.equal(dom.previewEl.focused, true);
  assert.equal(dom.previewEl.selectionStart, 0);
  assert.equal(dom.previewEl.selectionEnd, dom.previewEl.value.length);
  assert.match(dom.statusEl.textContent, /Clipboard unavailable/i);
  closePanel();

  // 2) Single-item brief (`build-brief` -> `copy-one`) under NotAllowedError.
  await handleQueueClick("build-brief", { dataset: { id: "t_clip1" } });
  assert.equal(dom.dialog.open, true);
  assert.match(dom.previewEl.value, /Synthetic queued item for clipboard denial test/);

  const copyBtn = { dataset: { act: "copy-one" }, closest(sel) { return sel === "[data-act]" ? this : null; } };
  dom.panel.dispatch("click", { target: copyBtn });
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(dom.previewEl.focused, true);
  assert.equal(dom.previewEl.selectionStart, 0);
  assert.equal(dom.previewEl.selectionEnd, dom.previewEl.value.length);
  assert.match(dom.statusEl.textContent, /Clipboard unavailable/i);
  closePanel();

  // 3) Missing navigator.clipboard API entirely must also recover cleanly without throwing.
  restoreClip();
  restoreClip = mockClipboard(undefined);
  await handleQueueClick("copy-brief", { dataset: {} });
  assert.equal(dom.dialog.open, true);
  assert.equal(dom.previewEl.selectionEnd, dom.previewEl.value.length);
  assert.match(dom.previewEl.value, /Synthetic queued item for clipboard denial test/);
});

// ---------- Flow (c): Personal reminder isolation from agent queue ----------

test("Flow (c): personal reminders never appear in #queue, Finished tab, queue brief, or single-item brief", async (t) => {
  const idb = createFakeIndexedDB();
  const dom = createFakePanelDom();
  const copiedTexts = [];
  const restoreClip = mockClipboard({
    writeText: async (text) => { copiedTexts.push(text); },
  });

  t.after(async () => {
    await handleInboxClick("destination", { dataset: { v: "agent" } });
    await handleQueueClick("queue-tab", { dataset: { v: "active" } });
    restoreClip();
    dom.restore();
    idb.restore();
  });

  setInboxRerender(() => {});
  setQueueRerender(() => {});
  setTaskSheetRerender(() => {});

  // Create personal active reminder and checked reminder under "For me".
  await handleInboxClick("destination", { dataset: { v: "me" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_PERSONAL_ACTIVE_REMINDER", destination: "me" }), { dataset: { submitStatus: "reminder" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_PERSONAL_CHECKED_REMINDER", destination: "me" }), { dataset: { submitStatus: "reminder" } });

  const allAfterPersonal = await db.getAll("tasks");
  const activeReminder = allAfterPersonal.find((x) => x.title === "SYNTH_PERSONAL_ACTIVE_REMINDER");
  const checkedReminder = allAfterPersonal.find((x) => x.title === "SYNTH_PERSONAL_CHECKED_REMINDER");
  assert.equal(activeReminder.status, "reminder");
  await setTaskStatus(checkedReminder.id, "checked");

  // Attempting to queue a personal reminder via quick action must be blocked.
  await setTaskStatus(activeReminder.id, "queued");
  assert.equal((await db.get("tasks", activeReminder.id)).status, "reminder");

  // Create an agent-queued task under "For agent".
  await handleInboxClick("destination", { dataset: { v: "agent" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_AGENT_QUEUED_ITEM", destination: "agent" }), { dataset: { submitStatus: "queued" } });
  const agentTask = (await db.getAll("tasks")).find((x) => x.title === "SYNTH_AGENT_QUEUED_ITEM");
  assert.equal(agentTask.status, "queued");

  // Active #queue view must contain only the agent item.
  await handleQueueClick("queue-tab", { dataset: { v: "active" } });
  const activeHtml = await queueView();
  assert.match(activeHtml, /SYNTH_AGENT_QUEUED_ITEM/);
  assert.doesNotMatch(activeHtml, /SYNTH_PERSONAL_ACTIVE_REMINDER/);
  assert.doesNotMatch(activeHtml, /SYNTH_PERSONAL_CHECKED_REMINDER/);

  // Finished #queue sub-tab must not surface checked personal reminders.
  await handleQueueClick("queue-tab", { dataset: { v: "finished" } });
  const finishedHtml = await queueView();
  assert.doesNotMatch(finishedHtml, /SYNTH_PERSONAL_CHECKED_REMINDER/);
  assert.doesNotMatch(finishedHtml, /SYNTH_PERSONAL_ACTIVE_REMINDER/);

  // Queue brief handoff must never include personal reminders.
  await handleQueueClick("queue-tab", { dataset: { v: "active" } });
  await handleQueueClick("copy-brief", { dataset: {} });
  assert.equal(copiedTexts.length, 1);
  assert.match(copiedTexts[0], /SYNTH_AGENT_QUEUED_ITEM/);
  assert.doesNotMatch(copiedTexts[0], /SYNTH_PERSONAL_ACTIVE_REMINDER/);
  assert.doesNotMatch(copiedTexts[0], /SYNTH_PERSONAL_CHECKED_REMINDER/);

  // Single-item brief works for agent task and fails closed for personal reminder.
  await handleQueueClick("build-brief", { dataset: { id: agentTask.id } });
  assert.match(dom.previewEl.value, /SYNTH_AGENT_QUEUED_ITEM/);
  assert.doesNotMatch(dom.previewEl.value, /SYNTH_PERSONAL_ACTIVE_REMINDER/);
  closePanel();

  await assert.rejects(
    () => handleQueueClick("build-brief", { dataset: { id: activeReminder.id } }),
    /Select one active queued or in-progress item/
  );
});

// ---------- Flow (d): One active handoff after repeated taps ----------

test("Flow (d): repeated rapid taps produce strictly one item and one active handoff with zero uncaught errors", async (t) => {
  const idb = createFakeIndexedDB({ delayGetMs: 12, delayPutMs: 15 });
  const dom = createFakePanelDom();
  let clipboardCalls = 0;
  const restoreClip = mockClipboard({
    writeText: () => new Promise((resolve) => {
      clipboardCalls++;
      setTimeout(resolve, 20);
    }),
  });
  const alerts = [];
  const origAlert = globalThis.alert;
  globalThis.alert = (msg) => alerts.push(msg);

  t.after(async () => {
    await handleInboxClick("destination", { dataset: { v: "agent" } });
    if (origAlert === undefined) delete globalThis.alert; else globalThis.alert = origAlert;
    restoreClip();
    dom.restore();
    idb.restore();
  });

  setInboxRerender(() => {});
  setQueueRerender(() => {});
  setTaskSheetRerender(() => {});
  initPanel();

  // 1) Rapid repeated taps on "Queue for Agent" — even if background rerender replaces <form>.
  const submitter = { dataset: { submitStatus: "queued" } };
  await Promise.all([
    handleInboxSubmit(makeCaptureForm({ title: "SYNTH_SINGLE_CAPTURE" }), submitter),
    handleInboxSubmit(makeCaptureForm({ title: "SYNTH_SINGLE_CAPTURE" }), submitter),
    handleInboxSubmit(makeCaptureForm({ title: "SYNTH_SINGLE_CAPTURE" }), submitter),
    handleInboxSubmit(makeCaptureForm({ title: "SYNTH_SINGLE_CAPTURE" }), submitter),
    handleInboxSubmit(makeCaptureForm({ title: "SYNTH_SINGLE_CAPTURE" }), submitter),
  ]);
  const tasksAfterSubmit = (await db.getAll("tasks")).filter((x) => x.title === "SYNTH_SINGLE_CAPTURE");
  assert.equal(tasksAfterSubmit.length, 1, "repeated submit taps must create strictly one task");

  // 2) Rapid repeated taps on Inbox "Queue" row action write only once and never duplicate.
  await db.put("tasks", {
    id: "t_row_q",
    title: "SYNTH_ROW_QUEUE_ITEM",
    notes: "",
    kind: "task",
    status: "inbox",
    priority: "next",
    project: "general",
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    agentNote: "",
    snoozedUntil: "",
  });
  idb.putCalls = 0;
  await Promise.all([
    setTaskStatus("t_row_q", "queued"),
    setTaskStatus("t_row_q", "queued"),
    setTaskStatus("t_row_q", "queued"),
    setTaskStatus("t_row_q", "queued"),
  ]);
  assert.equal(idb.putCalls, 1, "repeated row queue taps must single-flight to one write");
  assert.equal((await db.get("tasks", "t_row_q")).status, "queued");

  // 3) Rapid repeated taps across Brief buttons & Copy queue brief open strictly ONE active handoff.
  const firstId = tasksAfterSubmit[0].id;
  await Promise.all([
    handleQueueClick("build-brief", { dataset: { id: firstId } }),
    handleQueueClick("build-brief", { dataset: { id: firstId } }),
    handleQueueClick("build-brief", { dataset: { id: "t_row_q" } }),
    handleQueueClick("copy-brief", { dataset: {} }),
  ]);
  assert.equal(dom.dialog.open, true);
  assert.equal(dom.openCalls, 1, "concurrent handoff taps must produce strictly one active brief sheet");
  assert.match(dom.previewEl.value, /SYNTH_SINGLE_CAPTURE/);

  // 4) Rapid repeated taps on Copy build brief inside panel single-flight clipboard write.
  const copyBtn = { dataset: { act: "copy-one" }, closest(sel) { return sel === "[data-act]" ? this : null; } };
  for (let i = 0; i < 5; i++) dom.panel.dispatch("click", { target: copyBtn });
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(clipboardCalls, 1, "rapid copy-one clicks while pending must invoke writeText once");
  closePanel();

  // 5) Whitespace-only edit submit inside panel is caught cleanly without unhandled rejection.
  await openTaskSheet(firstId);
  dom.panel.dispatch("submit", {
    preventDefault() {},
    target: { _values: { title: "   ", notes: "", kind: "idea", priority: "next", project: "general", status: "queued", agentNote: "", snoozedUntil: "" } },
  });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(alerts.length, 1);
  assert.match(alerts[0], /Title is required/);
});

// ---------- Flow (e): IndexedDB reload persistence ----------

test("Flow (e): created and edited synthetic items persist across IndexedDB handle close/reload", async (t) => {
  const idb = createFakeIndexedDB();
  const dom = createFakePanelDom();

  t.after(async () => {
    await handleInboxClick("destination", { dataset: { v: "agent" } });
    dom.restore();
    idb.restore();
  });

  setInboxRerender(() => {});
  setQueueRerender(() => {});
  setTaskSheetRerender(() => {});
  initPanel();

  // Create Inbox multiline task, Queued agent task, and Personal reminder.
  await handleInboxClick("destination", { dataset: { v: "agent" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_PERSIST_INBOX\n\nOriginal paragraph" }), { dataset: { submitStatus: "inbox" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_PERSIST_QUEUED" }), { dataset: { submitStatus: "queued" } });
  await handleInboxClick("destination", { dataset: { v: "me" } });
  await handleInboxSubmit(makeCaptureForm({ title: "SYNTH_PERSIST_REMINDER", destination: "me" }), { dataset: { submitStatus: "reminder" } });
  await handleInboxClick("destination", { dataset: { v: "agent" } });

  // Edit the Inbox task via Edit Item bottom sheet.
  const inboxItem = (await db.getAll("tasks")).find((x) => x.title.startsWith("SYNTH_PERSIST_INBOX"));
  await openTaskSheet(inboxItem.id);
  dom.panel.dispatch("submit", {
    preventDefault() {},
    target: {
      _values: {
        title: "SYNTH_PERSIST_INBOX_EDITED\n\nUpdated paragraph two",
        notes: "Persisted note line 1\nPersisted note line 2",
        kind: "bug",
        priority: "now",
        project: "app",
        status: "inbox",
        agentNote: "",
        snoozedUntil: "",
      },
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(dom.dialog.open, false);

  // Simulate full browser reload on the same origin: close cached IDB handles and reopen fresh.
  idb.simulateReload();
  await db.openDB();

  const reloadedTasks = await db.getAll("tasks");
  const edited = reloadedTasks.find((x) => x.id === inboxItem.id);
  assert.equal(edited.title, "SYNTH_PERSIST_INBOX_EDITED\n\nUpdated paragraph two");
  assert.equal(edited.notes, "Persisted note line 1\nPersisted note line 2");
  assert.equal(edited.kind, "bug");
  assert.equal(edited.priority, "now");
  assert.equal(edited.project, "app");

  const inboxHtml = await inboxView();
  assert.match(inboxHtml, /SYNTH_PERSIST_INBOX_EDITED/);
  assert.match(inboxHtml, /Persisted note line 2/);
  assert.doesNotMatch(inboxHtml, /SYNTH_PERSIST_REMINDER/);

  await handleInboxClick("destination", { dataset: { v: "me" } });
  const remindersHtml = await inboxView();
  assert.match(remindersHtml, /SYNTH_PERSIST_REMINDER/);

  const queueHtml = await queueView();
  assert.match(queueHtml, /SYNTH_PERSIST_QUEUED/);
  assert.doesNotMatch(queueHtml, /SYNTH_PERSIST_REMINDER/);

  const savedHtml = await savedView();
  assert.match(savedHtml, /SYNTH_PERSIST_INBOX_EDITED/);
  assert.match(savedHtml, /SYNTH_PERSIST_QUEUED/);
  assert.match(savedHtml, /SYNTH_PERSIST_REMINDER/);
});

test("handleInboxSubmit preserves text typed into the live draft while IndexedDB save is in flight", async (t) => {
  const idb = createFakeIndexedDB({ delayPutMs: 30 });
  const dom = createFakePanelDom();
  t.after(async () => {
    await handleInboxClick("destination", { dataset: { v: "agent" } });
    dom.restore();
    idb.restore();
  });

  await db.openDB();
  setInboxRerender(() => {});
  await handleInboxClick("destination", { dataset: { v: "agent" } });

  const titleEl = { name: "title", value: "SYNTH_FIRST_SAVING", style: {}, scrollHeight: 112, closest: () => form };
  const notesEl = { name: "notes", value: "", style: {}, scrollHeight: 112, closest: () => form };
  const form = {
    dataset: { form: "quick-capture", destination: "agent" },
    elements: {
      title: titleEl,
      notes: notesEl,
      project: { value: "general" },
      priority: { value: "next" },
    },
    querySelector: () => null,
  };

  handleInboxInput({ type: "input", target: titleEl });
  const submitP = handleInboxSubmit(form, { dataset: { submitStatus: "inbox" } });

  // User starts typing a second thought while db.put("tasks", task) is still pending.
  titleEl.value = "SYNTH_SECOND_TYPED_WHILE_SAVING";
  handleInboxInput({ type: "input", target: titleEl });

  await submitP;

  const rendered = await inboxView();
  assert.match(rendered, /SYNTH_FIRST_SAVING/, "first task was persisted");
  assert.match(rendered, /SYNTH_SECOND_TYPED_WHILE_SAVING/, "live draft typed during save must NOT be wiped");
});

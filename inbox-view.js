// Inbox tab: instant quick-capture card (with optional Web Speech dictation,
// expandable notes, kind pills, project picker, priority selector, Save and
// Queue for Agent) + list of Inbox items with one-tap Queue and swipe-to-delete.
import * as db from "./db.js";
import {
  KINDS, PRIORITIES, KIND_LABELS, PRIORITY_LABELS,
  createTask, inboxTasks, splitSnoozed,
} from "./tasks.js";
import { mark, esc, announce, autoGrow, syncTextareas } from "./ui.js";
import { renderTaskRow } from "./task-sheet.js";
import { syncErrorNotice } from "./sync-view.js";

let order = "newest";
let personal = false;
let submitting = false;
let rerender = () => {};
export function setInboxRerender(fn) { rerender = fn; }

// In-memory draft so toggling notes or background sync never wipes what the user typed.
const draft = {
  title: "",
  notes: "",
  notesOpen: false,
  kind: "idea",
  priority: "next",
  project: "general",
};
let draftTitleVer = 0;
let draftNotesVer = 0;

let recognition = null;
let listening = false;
let voiceMsg = "";

export function syncCaptureSizing(root = document) {
  syncTextareas(root);
}

const SpeechRec = () => globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;

export function stopVoice() {
  if (recognition) {
    const previous = recognition;
    recognition = null;
    try { previous.abort(); } catch {}
  }
  listening = false;
  voiceMsg = "";
}

export async function inboxView(tasksPromise) {
  const [tasks, projects, notice] = await Promise.all([
    tasksPromise ?? db.getAll("tasks"),
    db.getAll("projects"),
    syncErrorNotice(),
  ]);
  const sortedProjects = [...projects].sort((a, b) => (a.id === "general" ? -1 : b.id === "general" ? 1 : a.name.localeCompare(b.name)));
  if (sortedProjects.length && !sortedProjects.some((p) => p.id === draft.project)) {
    draft.project = sortedProjects[0].id;
  }
  const inbox = splitSnoozed(inboxTasks(tasks, order));
  const reminders = splitSnoozed(inboxTasks(tasks, order, true));
  const { active: items, snoozed } = personal ? reminders : inbox;
  const checked = personal ? tasks.filter(t => t.status === "checked")
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))) : [];
  const hasSpeech = !!SpeechRec();

  return `
    ${notice}
    <div class="inbox-layout">
      <section class="card capture-card" aria-label="Quick capture">
        <form class="capture-form" data-form="quick-capture" data-destination="${personal ? "me" : "agent"}">
          <div class="seg-tabs destination" role="group" aria-label="Who will act?">
            <button type="button" data-act="destination" data-v="agent" aria-pressed="${!personal}">For agent <span class="seg-count">${inbox.active.length}</span></button>
            <button type="button" data-act="destination" data-v="me" aria-pressed="${personal}">For me <span class="seg-count">${reminders.active.length}</span></button>
          </div>
          <div class="capture-controls">
            ${personal ? `<strong class="personal-label">${mark("task")}My reminders</strong>` : `
            <div class="kind-pills" role="group" aria-label="Kind">
              ${KINDS.map(k => `<button type="button" class="pill kind-${k}" data-act="cap-kind" data-v="${k}" aria-pressed="${draft.kind === k}">${mark(k)}${esc(KIND_LABELS[k])}</button>`).join("")}
            </div>`}
            ${hasSpeech ? `<button type="button" class="icon-btn mic" data-act="voice-toggle" aria-label="${listening ? "Stop dictation" : "Dictate title"}" aria-pressed="${listening}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/></svg></button>` : ""}
          </div>
          <div class="capture-row">
            <label class="visually-hidden" for="capture-title">Title</label>
            <textarea id="capture-title" name="title" rows="4" data-autogrow data-autogrow-max="440" placeholder="${personal ? "What do you need to do?" : "What’s on your mind?"}" autocomplete="off" required>${esc(draft.title)}</textarea>
          </div>
          ${voiceMsg ? `<p id="voice-msg" class="hint" role="status">${esc(voiceMsg)}</p>` : ""}
          ${draft.notesOpen ? `
            <label class="field">
              <span class="visually-hidden">Notes</span>
              <textarea name="notes" rows="4" data-autogrow data-autogrow-max="360" placeholder="Optional notes, context, links, or repro steps…">${esc(draft.notes)}</textarea>
            </label>` : ""}
          <div class="capture-selects">
            <label class="capture-option">
              <span class="visually-hidden">Project</span>
              ${mark("folder")}
              <select name="project">
                ${sortedProjects.map((p) => `<option value="${esc(p.id)}"${p.id === draft.project ? " selected" : ""}>${esc(p.name)}</option>`).join("")}
              </select>${mark("down")}
            </label>
            <label class="capture-option">
              <span class="visually-hidden">Priority</span>
              ${mark("flag")}
              <select name="priority">
                ${PRIORITIES.map((p) => `<option value="${p}"${p === draft.priority ? " selected" : ""}>${esc(PRIORITY_LABELS[p])}</option>`).join("")}
              </select>${mark("down")}
            </label>
            <button type="button" class="link-btn notes-toggle${draft.notes.trim() ? " has-notes" : ""}" aria-expanded="${draft.notesOpen}" data-act="cap-notes">${mark("note")}Notes${draft.notes.trim() ? ' <span class="visually-hidden">added</span>' : ""}</button>
          </div>
          ${personal ? `<button type="submit" class="btn" data-submit-status="reminder">${mark("task")}Add reminder</button>` : `
          <div class="capture-actions">
            <button type="submit" class="btn ghost" data-submit-status="inbox">${mark("bookmark")}Save</button>
            <button type="submit" class="btn" data-submit-status="queued">Queue for Agent${mark("arrow")}</button>
          </div>`}
        </form>
      </section>

      <section class="inbox-list" aria-labelledby="inbox-title">
        <div class="section-head">
          <h2 id="inbox-title">${personal ? "Reminders" : "Inbox"}</h2>
          <span class="count-pill">${items.length}</span>
          ${items.length > 1 ? `<button type="button" class="link-btn sort-inbox" data-act="sort-inbox" aria-label="${order === "priority" ? "Priority first. Sort by newest" : "Newest first. Sort by priority"}">${mark("sort")}${order === "priority" ? "Priority" : "Newest"}</button>` : ""}
        </div>
        ${items.length ? `
          <ul class="task-list">
            ${items.map((t) => renderTaskRow(t, sortedProjects, { mode: "inbox" })).join("")}
          </ul>
          <p class="hint list-tip">Tap to edit · Swipe left to delete</p>` : `
          ${personal ? `<p class="hint">Nothing left to do. Add a reminder above.</p>` : `
          <div class="empty paper-empty">
            <svg viewBox="0 0 180 100" aria-hidden="true">
              <ellipse cx="92" cy="89" rx="49" ry="3" fill="var(--line)" opacity=".42"/>
              <path fill="var(--accent-soft)" d="M82 54 69 7l42 47-13 22Z"/>
              <path fill="var(--surface)" d="M81 57 45 30l7-15L24 30l18-2 23 42 34 7 58-37-47 15Z"/>
              <path fill="var(--accent)" d="m66 69 33 8 16-60-37 35Z"/>
              <path fill="var(--accent-deep)" d="m99 77 16-60-20 43Z"/>
              <path d="m42 28 10-13m14 54 29-9m4 17 13-17 45-20" />
            </svg>
            <p><strong>A clear page.</strong></p>
            <p class="hint">Save a thought here or send it straight to the queue.</p>
          </div>`}`}
        ${checked.length ? `
          <details class="snoozed-fold" open>
            <summary>Checked off <span class="count-pill">${checked.length}</span></summary>
            <ul class="task-list">${checked.map(t => renderTaskRow(t, sortedProjects)).join("")}</ul>
          </details>` : ""}
        ${snoozed.length ? `
          <details class="snoozed-fold">
            <summary>Snoozed <span class="count-pill">${snoozed.length}</span></summary>
            <ul class="task-list">
              ${snoozed.map((t) => renderTaskRow(t, sortedProjects, { mode: "inbox" })).join("")}
            </ul>
          </details>` : ""}
      </section>
    </div>`;
}

export function handleInboxInput(e) {
  const form = e.target.closest('form[data-form="quick-capture"]');
  if (!form) return false;
  if (e.target.name === "title") {
    if (recognition) {
      stopVoice();
      // Keep the caret and keyboard intact while the user corrects speech.
      const mic = form.querySelector?.('[data-act="voice-toggle"]');
      mic?.setAttribute("aria-pressed", "false");
      mic?.setAttribute("aria-label", "Dictate title");
      form.querySelector?.("#voice-msg")?.remove();
    }
    const changed = draft.title !== e.target.value;
    draft.title = e.target.value;
    if (changed) draftTitleVer++;
    if (e.type !== "change" || changed) autoGrow(e.target);
  }
  if (e.target.name === "notes") {
    const changed = draft.notes !== e.target.value;
    draft.notes = e.target.value;
    if (changed) draftNotesVer++;
    if (e.type !== "change" || changed) autoGrow(e.target);
  }
  if (e.target.name === "project") draft.project = e.target.value;
  if (e.target.name === "priority") draft.priority = e.target.value;
  return true;
}

export async function handleInboxSubmit(form, submitter) {
  if (form.dataset.form !== "quick-capture") return false;
  if (submitting) return true;
  stopVoice();
  voiceMsg = "";
  const submittedTitle = form.elements.title?.value || "";
  const title = submittedTitle.trim();
  if (!title) return true;
  // Ignore a stale form while switching destinations and awaiting IndexedDB.
  if ((form.dataset.destination === "me") !== personal) return true;
  const submittedNotes = draft.notesOpen ? (form.elements.notes?.value || "") : draft.notes;
  const status = personal ? "reminder" : submitter?.dataset?.submitStatus === "queued" ? "queued" : "inbox";
  const task = createTask({
    title,
    notes: submittedNotes,
    kind: personal ? "task" : draft.kind,
    priority: form.elements.priority?.value || draft.priority,
    project: form.elements.project?.value || draft.project,
    status,
  });
  const titleVer = draftTitleVer;
  const notesVer = draftNotesVer;
  submitting = true;
  try {
    await db.put("tasks", task);
    const liveTitle = form.elements.title?.value;
    const liveNotes = draft.notesOpen ? form.elements.notes?.value : undefined;
    const titleChanged = draftTitleVer !== titleVer || (liveTitle !== undefined && liveTitle !== submittedTitle);
    const notesChanged = draftNotesVer !== notesVer || (liveNotes !== undefined && liveNotes !== submittedNotes);
    if (titleChanged) {
      if (draftTitleVer === titleVer && liveTitle !== undefined) draft.title = liveTitle;
    } else {
      draft.title = "";
    }
    if (notesChanged) {
      if (draftNotesVer === notesVer && liveNotes !== undefined) draft.notes = liveNotes;
    } else {
      draft.notes = "";
      if (!draft.title) draft.notesOpen = false;
    }
    await rerender();
    announce(status === "reminder" ? "Added to Reminders." : status === "queued" ? `Queued "${task.title}" for agent.` : `Saved "${task.title}" to Inbox.`);
    document.getElementById("capture-title")?.focus();
    return true;
  } finally {
    submitting = false;
  }
}

function toggleVoice() {
  const SR = SpeechRec();
  if (!SR) return;
  if (listening) {
    stopVoice();
    voiceMsg = "";
    rerender();
    return;
  }
  const prefix = draft.title.trimEnd();
  const rec = new SR();
  rec.lang = navigator.language || "en-US";
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  recognition = rec;
  listening = true;
  voiceMsg = "Listening…";
  rerender();

  rec.onresult = (ev) => {
    if (recognition !== rec) return;
    const speech = [...ev.results].map(r => r[0]?.transcript || "").join("").trim();
    const text = [prefix, speech].filter(Boolean).join(" ");
    if (text) {
      if (draft.title !== text) draftTitleVer++;
      draft.title = text;
      const input = document.getElementById("capture-title");
      if (input) {
        input.value = text;
        autoGrow(input);
      }
    }
  };
  rec.onerror = (ev) => {
    if (recognition !== rec) return;
    voiceMsg = ev.error === "not-allowed" ? "Microphone access was blocked." : "Could not capture speech. Try again.";
    listening = false;
    recognition = null;
    rerender();
  };
  rec.onend = () => {
    if (recognition !== rec) return;
    listening = false;
    recognition = null;
    if (voiceMsg === "Listening…") voiceMsg = "";
    rerender();
  };
  try { rec.start(); }
  catch {
    listening = false;
    recognition = null;
    voiceMsg = "Voice dictation could not start.";
    rerender();
  }
}

export async function handleInboxClick(act, el) {
  if (act === "destination") {
    personal = el.dataset.v === "me";
    await rerender();
    document.querySelector('[data-act="destination"][aria-pressed="true"]')?.focus({ preventScroll: true });
    return true;
  }
  if (act === "sort-inbox") {
    order = order === "newest" ? "priority" : "newest";
    await rerender();
    announce(order === "priority" ? "Priority first" : "Newest first");
    return true;
  }
  if (act === "cap-kind") {
    draft.kind = el.dataset.v;
    await rerender();
    return true;
  }
  if (act === "cap-notes") {
    draft.notesOpen = !draft.notesOpen;
    await rerender();
    if (draft.notesOpen) document.querySelector('form[data-form="quick-capture"] textarea[name="notes"]')?.focus();
    return true;
  }
  if (act === "voice-toggle") {
    toggleVoice();
    return true;
  }
  return false;
}

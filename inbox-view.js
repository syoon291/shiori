// Inbox tab: instant quick-capture card (with optional Web Speech dictation,
// expandable notes, kind pills, project picker, priority selector, Save and
// Queue for Agent) + list of Inbox items with one-tap Queue and swipe-to-delete.
import * as db from "./db.js";
import {
  KINDS, PRIORITIES, KIND_LABELS, PRIORITY_LABELS,
  createTask, inboxTasks, splitSnoozed,
} from "./tasks.js";
import { esc, announce, autoGrow, syncTextareas } from "./ui.js";
import { renderTaskRow } from "./task-sheet.js";
import { syncErrorNotice } from "./sync-view.js";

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
  const { active: items, snoozed } = splitSnoozed(inboxTasks(tasks));
  const hasSpeech = !!SpeechRec();

  return `
    ${notice}
    <section class="card capture-card" aria-label="Quick capture">
      <form class="capture-form" data-form="quick-capture">
        <div class="capture-row">
          <label class="visually-hidden" for="capture-title">Title</label>
          <textarea id="capture-title" name="title" rows="4" data-autogrow data-autogrow-max="440" placeholder="Capture a thought, bug, or task…" autocomplete="off" required>${esc(draft.title)}</textarea>
          ${hasSpeech ? `<button type="button" class="icon-btn mic" data-act="voice-toggle" aria-label="${listening ? "Stop dictation" : "Dictate title"}" aria-pressed="${listening}"><svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M8 21h8"/></svg></button>` : ""}
        </div>
        ${voiceMsg ? `<p id="voice-msg" class="hint" role="status">${esc(voiceMsg)}</p>` : ""}
        ${draft.notesOpen ? `
          <label class="field">
            <span class="visually-hidden">Notes</span>
            <textarea name="notes" rows="4" data-autogrow data-autogrow-max="360" placeholder="Optional notes, context, links, or repro steps…">${esc(draft.notes)}</textarea>
          </label>` : ""}
        <div class="capture-controls">
          <div class="kind-pills" role="group" aria-label="Kind">
            ${KINDS.map((k) => `<button type="button" class="pill kind-${k}" data-act="cap-kind" data-v="${k}" aria-pressed="${draft.kind === k}">${esc(KIND_LABELS[k])}</button>`).join("")}
          </div>
          <button type="button" class="link-btn notes-toggle" data-act="cap-notes">${draft.notesOpen ? "Hide notes" : "+ Notes"}</button>
        </div>
        <div class="grid2 capture-selects">
          <label class="field">
            <span>Project</span>
            <select name="project">
              ${sortedProjects.map((p) => `<option value="${esc(p.id)}"${p.id === draft.project ? " selected" : ""}>${esc(p.name)}</option>`).join("")}
            </select>
          </label>
          <label class="field">
            <span>Priority</span>
            <select name="priority">
              ${PRIORITIES.map((p) => `<option value="${p}"${p === draft.priority ? " selected" : ""}>${esc(PRIORITY_LABELS[p])}</option>`).join("")}
            </select>
          </label>
        </div>
        <div class="capture-actions">
          <button type="submit" class="btn ghost" data-submit-status="inbox">Save</button>
          <button type="submit" class="btn" data-submit-status="queued">Queue for Agent</button>
        </div>
      </form>
    </section>

    <div class="section-head">
      <h2>Inbox</h2>
      <span class="count-pill">${items.length}</span>
    </div>
    ${items.length ? `
      <ul class="task-list">
        ${items.map((t) => renderTaskRow(t, sortedProjects, { mode: "inbox" })).join("")}
      </ul>
      <p class="hint list-tip">Tap an item to edit, tap Queue to send to agents, or swipe left to delete.</p>` : `
      <div class="card empty">
        <p><strong>Inbox is clear.</strong></p>
        <p class="hint">Capture an idea, bug, or TODO above — save it for later or queue it straight for your coding agents.</p>
      </div>`}
    ${snoozed.length ? `
      <details class="snoozed-fold">
        <summary>Snoozed <span class="count-pill">${snoozed.length}</span></summary>
        <ul class="task-list">
          ${snoozed.map((t) => renderTaskRow(t, sortedProjects, { mode: "inbox" })).join("")}
        </ul>
      </details>` : ""}`;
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
    draft.title = e.target.value;
    autoGrow(e.target);
  }
  if (e.target.name === "notes") {
    draft.notes = e.target.value;
    autoGrow(e.target);
  }
  if (e.target.name === "project") draft.project = e.target.value;
  if (e.target.name === "priority") draft.priority = e.target.value;
  return true;
}

export async function handleInboxSubmit(form, submitter) {
  if (form.dataset.form !== "quick-capture") return false;
  stopVoice();
  voiceMsg = "";
  const title = (form.elements.title?.value || "").trim();
  if (!title) return true;
  const status = submitter?.dataset?.submitStatus === "queued" ? "queued" : "inbox";
  const task = createTask({
    title,
    notes: draft.notesOpen ? (form.elements.notes?.value || "") : draft.notes,
    kind: draft.kind,
    priority: form.elements.priority?.value || draft.priority,
    project: form.elements.project?.value || draft.project,
    status,
  });
  await db.put("tasks", task);
  draft.title = "";
  draft.notes = "";
  draft.notesOpen = false;
  await rerender();
  announce(status === "queued" ? `Queued "${task.title}" for agent.` : `Saved "${task.title}" to Inbox.`);
  document.getElementById("capture-title")?.focus();
  return true;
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

// Shared task row rendering, swipe-left-to-delete gesture handling,
// delete-with-undo helper, and the bottom sheet for viewing/editing a task.
import * as db from "./db.js";
import {
  KINDS, STATUSES, PRIORITIES,
  KIND_LABELS, STATUS_LABELS, PRIORITY_LABELS,
  normalizeTask, updateTask, projectName, relativeTime, isReminder, isSnoozed, snoozeDate,
} from "./tasks.js";
import { mark, esc, openPanel, closePanel, closeBtn, announce, offerUndo, singleFlight } from "./ui.js";

let rerender = () => {};
const statusBusy = new Set();
export function setTaskSheetRerender(fn) { rerender = fn; }

export function renderTaskRow(raw, projects, { mode = "inbox" } = {}) {
  const t = normalizeTask(raw);
  const pName = projectName(projects, t.project);
  const rel = relativeTime(t.updatedAt || t.createdAt);
  const snoozed = t.status !== "checked" && isSnoozed(t);
  const showStatus = mode === "saved" || mode === "done" || t.status === "in_progress";

  let actions = "";
  if (snoozed && mode !== "saved" && mode !== "done") {
    actions = `
      <div class="task-side">
        <button type="button" class="pill-action ghost" data-act="task-wake" data-id="${esc(t.id)}" aria-label="Wake ${esc(t.title)}">Wake</button>
      </div>`;
  } else if (isReminder(t)) {
    const checked = t.status === "checked";
    actions = `<div class="task-side">
      <button type="button" class="pill-action good" data-act="task-${checked ? "uncheck" : "check"}" data-id="${esc(t.id)}"
        aria-label="${checked ? "Undo" : "Done"}: ${esc(t.title)}">${checked ? "Undo" : "Done"}</button>
    </div>`;
  } else if (mode === "inbox") {
    actions = `
      <div class="task-side">
        <button type="button" class="pill-action" data-act="task-queue" data-id="${esc(t.id)}" aria-label="Queue ${esc(t.title)} for agent">Queue</button>
      </div>`;
  } else if (mode === "queue") {
    actions = `
      <div class="task-foot">
        <button type="button" class="mini-btn accent" data-act="build-brief" data-id="${esc(t.id)}" aria-label="Build brief for ${esc(t.title)}">Brief</button>
        <button type="button" class="mini-btn good" data-act="task-done" data-id="${esc(t.id)}">Done</button>
        <button type="button" class="mini-btn" data-act="task-inbox" data-id="${esc(t.id)}">To Inbox</button>
      </div>`;
  } else if (mode === "done") {
    actions = `
      <div class="task-side">
        <button type="button" class="pill-action ghost" data-act="task-inbox" data-id="${esc(t.id)}" aria-label="Reopen ${esc(t.title)}">Reopen</button>
      </div>`;
  } else if (mode === "saved") {
    if (t.status === "inbox") {
      actions = `<div class="task-side"><button type="button" class="pill-action" data-act="task-queue" data-id="${esc(t.id)}">Queue</button></div>`;
    } else if (t.status === "done") {
      actions = `<div class="task-side"><button type="button" class="pill-action ghost" data-act="task-inbox" data-id="${esc(t.id)}">Reopen</button></div>`;
    } else {
      actions = `<div class="task-side"><button type="button" class="pill-action good" data-act="task-done" data-id="${esc(t.id)}">Done</button></div>`;
    }
  }

  return `
    <li class="task-swipe" data-task-id="${esc(t.id)}">
      <div class="swipe-bg" aria-hidden="true"><span>Delete</span></div>
      <div class="task-card${(t.status === "done" || t.status === "checked") && mode !== "done" ? " is-done" : ""}${mode === "done" ? " is-finished" : ""}${t.status === "in_progress" ? " is-active" : ""}">
        <div class="task-row">
          <button type="button" class="task-main" data-act="task-edit" data-id="${esc(t.id)}">
            <span class="task-meta">
              <span class="badge kind-${esc(t.kind)}">${mark(t.kind)}${esc(KIND_LABELS[t.kind])}</span>
              <span class="chip-proj">${esc(pName)}</span>
              <span class="priority-label pri-${t.priority}">${esc(PRIORITY_LABELS[t.priority])}</span>
              ${showStatus ? `<span class="badge status-${esc(t.status)}">${esc(STATUS_LABELS[t.status])}</span>` : ""}
              ${snoozed ? `<span class="badge snoozed">Until ${esc(t.snoozedUntil)}</span>` : ""}
              ${rel ? `<span class="task-time">${esc(rel)}</span>` : ""}
            </span>
            <span class="task-title">${esc(t.title)}</span>
            ${t.notes ? `<span class="task-notes">${esc(t.notes)}</span>` : ""}
            ${t.agentNote ? `<span class="agent-note"><strong>Agent:</strong> ${esc(t.agentNote)}</span>` : ""}
          </button>
          ${mode !== "queue" || snoozed ? actions : ""}
        </div>
        ${mode === "queue" && !snoozed ? actions : ""}
      </div>
    </li>`;
}

export async function deleteTaskWithUndo(taskId) {
  const task = await db.get("tasks", taskId);
  if (!task) return;
  await db.del("tasks", taskId);
  await rerender();
  const short = task.title.length > 36 ? `${task.title.slice(0, 35)}…` : task.title;
  offerUndo(`Deleted "${short}"`, async () => {
    const restored = { ...task, updatedAt: new Date().toISOString() };
    await db.put("tasks", restored);
    await rerender();
  });
}

export async function setTaskStatus(taskId, nextStatus) {
  await singleFlight(statusBusy, taskId, async () => {
    const task = await db.get("tasks", taskId);
    if (!task) return;
    // A sync may have moved the item since this row was rendered. Only an
    // explicit edit in List / status should move it between destinations.
    if (isReminder(task) !== isReminder({ status: nextStatus })) {
      await rerender();
      announce("This item changed lists. Open it to review.");
      return;
    }
    const updated = updateTask(task, { status: nextStatus, snoozedUntil: "" });
    await db.put("tasks", updated);
    await rerender();
    announce(`Moved "${task.title}" to ${STATUS_LABELS[nextStatus]}.`);
  });
}

export async function wakeTask(taskId) {
  const task = await db.get("tasks", taskId);
  if (!task) return;
  const updated = updateTask(task, { snoozedUntil: "" });
  await db.put("tasks", updated);
  await rerender();
  announce(`Woke "${task.title}".`);
}

export async function openTaskSheet(taskId) {
  const [raw, projects] = await Promise.all([db.get("tasks", taskId), db.getAll("projects")]);
  if (!raw) return;
  const t = normalizeTask(raw);
  const sortedProjects = [...projects].sort((a, b) => (a.id === "general" ? -1 : b.id === "general" ? 1 : a.name.localeCompare(b.name)));
  const hasCurrentProject = sortedProjects.some((p) => p.id === t.project);

  const html = `
    <div class="sheet-head">
      <h2 id="panel-title">Edit item</h2>
      ${closeBtn}
    </div>
    <form class="form" data-form="edit-task">
      <label class="field">
        <span>Title</span>
        <textarea name="title" rows="4" data-autogrow data-autogrow-max="440" required autocomplete="off" autofocus>${esc(t.title)}</textarea>
      </label>
      <label class="field">
        <span>Notes</span>
        <textarea name="notes" rows="4" data-autogrow data-autogrow-max="380" placeholder="Context, links, repro steps, acceptance criteria…">${esc(t.notes)}</textarea>
      </label>
      <fieldset class="seg seg-3">
        <legend>Kind</legend>
        ${KINDS.map((k) => `<label><input type="radio" name="kind" value="${k}"${t.kind === k ? " checked" : ""}><span>${esc(KIND_LABELS[k])}</span></label>`).join("")}
      </fieldset>
      <fieldset class="seg seg-3">
        <legend>Priority</legend>
        ${PRIORITIES.map((p) => `<label><input type="radio" name="priority" value="${p}"${t.priority === p ? " checked" : ""}><span>${esc(PRIORITY_LABELS[p])}</span></label>`).join("")}
      </fieldset>
      <div class="grid2">
        <label class="field">
          <span>Project</span>
          <select name="project">
            ${!hasCurrentProject ? `<option value="${esc(t.project)}" selected>${esc(t.project)}</option>` : ""}
            ${sortedProjects.map((p) => `<option value="${esc(p.id)}"${p.id === t.project ? " selected" : ""}>${esc(p.name)}</option>`).join("")}
          </select>
        </label>
        <label class="field">
          <span>List / status</span>
          <select name="status">
            ${STATUSES.map((s) => `<option value="${s}"${t.status === s ? " selected" : ""}>${esc(STATUS_LABELS[s])}</option>`).join("")}
          </select>
        </label>
      </div>
      <label class="field">
        <span>Snooze until (optional — auto-wakes on date)</span>
        <input type="date" name="snoozedUntil" value="${esc(t.snoozedUntil)}">
      </label>
      <div class="snooze-presets" role="group" aria-label="Quick snooze">
        <button type="button" class="mini-btn" data-act="snooze-preset" data-days="1">Tomorrow</button>
        <button type="button" class="mini-btn" data-act="snooze-preset" data-days="7">+7 days</button>
        <button type="button" class="mini-btn" data-act="snooze-preset" data-days="30">+30 days</button>
        <button type="button" class="mini-btn" data-act="snooze-preset" data-days="0">Clear</button>
      </div>
      <label class="field">
        <span>Agent note</span>
        <textarea name="agentNote" rows="2" data-autogrow data-autogrow-max="240" placeholder="Written by Mac agents when updated or completed">${esc(t.agentNote)}</textarea>
      </label>
      <p class="hint">ID: <code>${esc(t.id)}</code> · Updated ${esc(relativeTime(t.updatedAt) || "just now")}</p>
      <div class="stack">
        <button type="submit" class="btn">Save changes</button>
        <button type="button" class="btn danger" data-act="sheet-delete">Delete item</button>
      </div>
    </form>`;

  openPanel(html, {
    submit: async (form) => {
      const fd = new FormData(form);
      const updated = updateTask(t, {
        title: fd.get("title"),
        notes: fd.get("notes"),
        kind: fd.get("kind"),
        priority: fd.get("priority"),
        project: fd.get("project"),
        status: fd.get("status"),
        agentNote: fd.get("agentNote"),
        snoozedUntil: fd.get("snoozedUntil"),
      });
      await db.put("tasks", updated);
      closePanel();
      await rerender();
      announce("Item saved.");
    },
    click: async (act, el) => {
      if (act === "snooze-preset") {
        const input = document.querySelector('#panel input[name="snoozedUntil"]');
        if (input) {
          const days = Number(el?.dataset?.days || 0);
          input.value = days > 0 ? snoozeDate(days) : "";
        }
        return;
      }
      if (act === "sheet-delete") {
        closePanel();
        await deleteTaskWithUndo(t.id);
      }
    },
  });
}

// ---------- swipe-left-to-delete (touch gesture delegation) ----------

export function bindSwipeDelete(root, onDelete) {
  let state = null;
  let suppressClickUntil = 0;

  root.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    const item = e.target.closest(".task-swipe");
    if (!item) return;
    const card = item.querySelector(".task-card");
    if (!card) return;
    const t = e.touches[0];
    state = { item, card, id: item.dataset.taskId, x0: t.clientX, y0: t.clientY, dx: 0, locked: false, horizontal: false };
  }, { passive: true });

  root.addEventListener("touchmove", (e) => {
    if (!state || e.touches.length !== 1) return;
    const t = e.touches[0];
    const dx = t.clientX - state.x0;
    const dy = t.clientY - state.y0;
    if (!state.locked) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      state.locked = true;
      state.horizontal = Math.abs(dx) > Math.abs(dy) * 1.2 && dx < 0;
      if (state.horizontal) state.card.classList.add("swiping");
    }
    if (!state.horizontal) return;
    state.dx = Math.max(-120, Math.min(0, dx));
    state.card.style.transform = `translateX(${state.dx}px)`;
    if (Math.abs(state.dx) > 12) e.preventDefault();
  }, { passive: false });

  const finish = () => {
    if (!state) return;
    const s = state;
    state = null;
    s.card.classList.remove("swiping");
    if (s.horizontal && s.dx <= -72) {
      suppressClickUntil = Date.now() + 350;
      s.card.style.transform = "translateX(-100%)";
      setTimeout(() => onDelete(s.id), 140);
    } else {
      if (s.horizontal && Math.abs(s.dx) > 8) suppressClickUntil = Date.now() + 250;
      s.card.style.transform = "";
    }
  };

  root.addEventListener("touchend", finish, { passive: true });
  root.addEventListener("touchcancel", finish, { passive: true });
  root.addEventListener("click", (e) => {
    if (Date.now() < suppressClickUntil) {
      e.preventDefault();
      e.stopPropagation();
    }
  }, true);
}

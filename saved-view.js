// Saved tab: search and filter across all captured ideas, tasks, bugs,
// queued items and completed history.
import * as db from "./db.js";
import { KINDS, STATUSES, KIND_LABELS, STATUS_LABELS, filterTasks } from "./tasks.js";
import { esc, mark } from "./ui.js";
import { renderTaskRow } from "./task-sheet.js";

let rerender = () => {};
export function setSavedRerender(fn) { rerender = fn; }

let filtersOpen = false;
const filters = {
  query: "",
  project: "all",
  kind: "all",
  status: "all",
};

const SEARCH_DEBOUNCE_MS = 150;
let searchTimer = null;
let searchSeq = 0;

function cancelPendingSearch() {
  clearTimeout(searchTimer);
  searchTimer = null;
  searchSeq++;
}

function resultsMarkup(tasks, projects) {
  const items = filterTasks(tasks, filters);
  const hasFilter = !!(filters.query.trim() || filters.project !== "all" || filters.kind !== "all" || filters.status !== "all");
  if (!items.length) {
    return `
      <div class="card empty">
        <p><strong>${hasFilter ? "No matching items." : "Nothing saved yet."}</strong></p>
        <p class="hint">${hasFilter ? "Try broadening your search or clearing the active filters." : "Captured thoughts, ideas, bugs and completed tasks appear here."}</p>
        ${hasFilter ? `<button type="button" class="btn ghost" data-act="saved-reset">Show all items</button>` : `<a class="btn ghost" href="#inbox">Capture an item</a>`}
      </div>`;
  }
  return `
    ${hasFilter ? `<p role="status" class="hint results-count">${items.length} matching ${items.length === 1 ? "item" : "items"}</p>` : ""}
    <ul class="task-list">
      ${items.map((t) => renderTaskRow(t, projects, { mode: "saved" })).join("")}
    </ul>`;
}

export async function savedView(tasksPromise) {
  cancelPendingSearch();
  const [tasks, projects] = await Promise.all([tasksPromise ?? db.getAll("tasks"), db.getAll("projects")]);
  const sortedProjects = [...projects].sort((a, b) => (a.id === "general" ? -1 : b.id === "general" ? 1 : a.name.localeCompare(b.name)));
  if (filters.project !== "all" && !sortedProjects.some((p) => p.id === filters.project)) {
    filters.project = "all";
  }

  const activeCount = [filters.project, filters.kind, filters.status].filter(v => v !== "all").length;
  return `
    <div class="section-head top-head">
      <h2>Saved</h2>
      <span class="count-pill">${tasks.length}</span>
      <button type="button" class="link-btn filter-toggle" data-act="saved-filters" aria-expanded="${filtersOpen}" aria-controls="saved-filters">
        ${mark("filters")} Filters${activeCount ? ` (${activeCount})` : ""}
      </button>
    </div>
    <div class="saved-controls">
      <label class="visually-hidden" for="saved-search">Search saved items</label>
      <input id="saved-search" class="search" type="search" name="saved-search" value="${esc(filters.query)}" placeholder="Search titles, notes, agent notes…" autocomplete="off">

      <div class="filter-drawer" id="saved-filters"${filtersOpen ? "" : " hidden"}>
        <div class="filter-group">
          <span class="filter-label">Status</span>
          <div class="chip-row" role="group" aria-label="Filter by status">
            <button type="button" class="chip" data-act="saved-status" data-v="all" aria-pressed="${filters.status === "all"}">All</button>
            ${STATUSES.map((s) => `<button type="button" class="chip" data-act="saved-status" data-v="${s}" aria-pressed="${filters.status === s}">${esc(STATUS_LABELS[s])}</button>`).join("")}
          </div>
        </div>

        <div class="filter-group">
          <span class="filter-label">Kind</span>
          <div class="chip-row" role="group" aria-label="Filter by kind">
            <button type="button" class="chip" data-act="saved-kind" data-v="all" aria-pressed="${filters.kind === "all"}">All</button>
            ${KINDS.map((k) => `<button type="button" class="chip" data-act="saved-kind" data-v="${k}" aria-pressed="${filters.kind === k}">${esc(KIND_LABELS[k])}</button>`).join("")}
          </div>
        </div>

        <div class="filter-group">
          <span class="filter-label">Project</span>
          <div class="chip-row" role="group" aria-label="Filter by project">
            <button type="button" class="chip" data-act="saved-project" data-v="all" aria-pressed="${filters.project === "all"}">All</button>
            ${sortedProjects.map((p) => `<button type="button" class="chip" data-act="saved-project" data-v="${esc(p.id)}" aria-pressed="${filters.project === p.id}">${esc(p.name)}</button>`).join("")}
          </div>
        </div>
        ${activeCount ? '<button type="button" class="link-btn" data-act="saved-clear">Clear filters</button>' : ""}
      </div>
    </div>
    <div id="saved-results">${resultsMarkup(tasks, sortedProjects)}</div>`;
}

export async function handleSavedInput(e) {
  if (e.target.id !== "saved-search") return false;
  filters.query = e.target.value;
  clearTimeout(searchTimer);
  const seq = ++searchSeq;
  searchTimer = setTimeout(async () => {
    searchTimer = null;
    try {
      const [tasks, projects] = await Promise.all([db.getAll("tasks"), db.getAll("projects")]);
      if (seq !== searchSeq) return;
      const box = document.getElementById("saved-results");
      if (!box) return;
      box.innerHTML = resultsMarkup(tasks, projects);
    } catch {}
  }, SEARCH_DEBOUNCE_MS);
  return true;
}

export async function handleSavedClick(act, el) {
  if (act === "saved-filters") {
    filtersOpen = !filtersOpen;
    document.getElementById("saved-filters").hidden = !filtersOpen;
    el.setAttribute("aria-expanded", String(filtersOpen));
    return true;
  }
  if (act === "saved-status") { cancelPendingSearch(); filters.status = el.dataset.v || "all"; await rerender(); return true; }
  if (act === "saved-kind") { cancelPendingSearch(); filters.kind = el.dataset.v || "all"; await rerender(); return true; }
  if (act === "saved-project") { cancelPendingSearch(); filters.project = el.dataset.v || "all"; await rerender(); return true; }
  if (act === "saved-reset" || act === "saved-clear") {
    cancelPendingSearch();
    if (act === "saved-reset") filters.query = "";
    filters.status = "all";
    filters.kind = "all";
    filters.project = "all";
    await rerender();
    const target = act === "saved-reset" ? "#saved-search" : '[data-act="saved-filters"]';
    document.querySelector(target)?.focus({ preventScroll: true });
    return true;
  }
  return false;
}

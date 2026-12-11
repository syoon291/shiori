// Sync & Settings tab: GitHub Sync (syoon291/shiori-data at app/tasks.json),
// JSON backup export/import (merge), project management, and high contrast.
// The token and sync state live in the device-only database (db.js getDevice),
// never in the stores that backups or sync carry.
import * as db from "./db.js";
import { buildBackup, backupFileName, parseBackup } from "./backup.js";
import { mergeStores, diffStores, recordCount } from "./merge.js";
import { createProject, updateTask } from "./tasks.js";
import { esc, announce, openPanel, closePanel, closeBtn } from "./ui.js";
import { contrastSection, setContrast } from "./contrast.js";
import { REPO, PATH, checkAccess, fetchRemote, mergeSync, syncDue, looksLikeToken } from "./sync.js";

let busy = false;
let syncNote = { msg: "", tone: "" };
let backupNote = { msg: "", tone: "" };
let projectNote = { msg: "", tone: "" };
let rerender = () => {};

export function setSyncHooks({ rerender: r }) {
  if (r) rerender = r;
}

export function isSyncBusy() { return busy; }

const saySync = (msg, tone = "") => { syncNote = { msg, tone }; };
const sayBackup = (msg, tone = "") => { backupNote = { msg, tone }; };
const sayProject = (msg, tone = "") => { projectNote = { msg, tone }; };

function fmt(iso) {
  return iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "never";
}

export async function syncView(tasksPromise) {
  let token = null, lastSyncedAt = null, lastError = null, linked = false, autoOn = true;
  let tasks = [], projects = [], lastExport = null, lastImport = null;
  try {
    [token, lastSyncedAt, lastError, linked, autoOn, tasks, projects, lastExport, lastImport] = await Promise.all([
      db.getDevice("syncToken", null),
      db.getDevice("lastSyncedAt", null),
      db.getDevice("lastSyncError", null),
      db.getDevice("syncSha", null).then(Boolean),
      db.getDevice("autoSyncEnabled", true),
      tasksPromise ?? db.getAll("tasks"),
      db.getAll("projects"),
      db.getMeta("lastExportAt", null),
      db.getMeta("lastImportAt", null),
    ]);
  } catch (e) {
    return `<h2>Sync &amp; Settings</h2><div class="card warn-card" role="alert">Storage is unavailable: ${esc(e.message)}</div>`;
  }

  const sortedProjects = [...projects].sort((a, b) => (a.id === "general" ? -1 : b.id === "general" ? 1 : a.name.localeCompare(b.name)));
  const countByProject = new Map();
  for (const t of tasks) countByProject.set(t.project, (countByProject.get(t.project) || 0) + 1);

  const syncStatus = `<p class="msg ${syncNote.tone}" role="status">${esc(busy ? "Working…" : syncNote.msg)}</p>`;

  const githubCard = !token ? `
    <section class="card stack" aria-labelledby="sync-title">
      <div class="card-head"><h3 id="sync-title">GitHub Sync</h3></div>
      <p class="hint">Sync your tasks with private repo <code>${esc(REPO)}</code> at <code>${esc(PATH)}</code> so your Mac coding agents can pull queued items and write back updates. Paste a fine-grained token scoped only to <code>shiori-data</code> with Contents read and write. It stays on this device only.</p>
      <form class="stack" data-form="sync-token">
        <label class="field">
          <span>Fine-grained GitHub token</span>
          <input type="password" name="token" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="github_pat_…" required>
        </label>
        <button type="submit" class="btn"${busy ? " disabled" : ""}>Check &amp; save token</button>
      </form>
      ${syncStatus}
    </section>` : `
    <section class="card stack" aria-labelledby="sync-title">
      <div class="card-head"><h3 id="sync-title">GitHub Sync</h3></div>
      <dl class="facts">
        <div><dt>Repository</dt><dd><code>${esc(REPO)}</code></dd></div>
        <div><dt>File</dt><dd><code>${esc(PATH)}</code></dd></div>
        <div><dt>Last synced</dt><dd>${esc(fmt(lastSyncedAt))}</dd></div>
      </dl>
      ${lastError ? `<p class="hint bad-text">Last automatic sync failed: ${esc(lastError)}</p>` : ""}
      <label class="check">
        <input type="checkbox" data-act="sync-autosync"${autoOn ? " checked" : ""}>
        <span>Auto-sync when opening shiori</span>
      </label>
      <p class="hint">${linked ? "Merges record by record: edits from your phone and Mac agents are both kept, newer edits win, and deletes travel cleanly." : "Sync now or pull once to link this device for auto-sync."}</p>
      <div class="stack">
        <button type="button" class="btn" data-act="sync-now"${busy ? " disabled" : ""}>Sync now</button>
        <div class="grid2">
          <button type="button" class="btn ghost" data-act="sync-check"${busy ? " disabled" : ""}>Check access</button>
          <button type="button" class="btn ghost" data-act="sync-restore"${busy ? " disabled" : ""}>Pull / Restore…</button>
        </div>
        <button type="button" class="btn danger" data-act="sync-forget"${busy ? " disabled" : ""}>Remove token</button>
      </div>
      ${syncStatus}
    </section>`;

  const backupCard = `
    <section class="card stack" aria-labelledby="backup-title">
      <div class="card-head"><h3 id="backup-title">Backup</h3></div>
      <p class="hint">Everything stays on this device unless you enable GitHub Sync. Importing a JSON backup merges records and never overwrites newer edits. Sync tokens are never exported.</p>
      <dl class="facts">
        <div><dt>Tasks</dt><dd>${tasks.length}</dd></div>
        <div><dt>Projects</dt><dd>${projects.length}</dd></div>
        <div><dt>Last export</dt><dd>${esc(fmt(lastExport))}</dd></div>
        <div><dt>Last import</dt><dd>${esc(fmt(lastImport))}</dd></div>
      </dl>
      <div class="grid2">
        <button type="button" class="btn ghost" data-act="backup-export">Export JSON</button>
        <button type="button" class="btn ghost" data-act="backup-import">Import JSON…</button>
      </div>
      ${backupNote.msg ? `<p class="msg ${backupNote.tone}" role="status">${esc(backupNote.msg)}</p>` : ""}
    </section>`;

  const projectsCard = `
    <section class="card stack" aria-labelledby="projects-title">
      <div class="card-head"><h3 id="projects-title">Projects</h3></div>
      <p class="hint">Organize thoughts and agent queues by project bucket. Deleting a project moves its items to General.</p>
      <ul class="proj-list">
        ${sortedProjects.map((p) => {
          const n = countByProject.get(p.id) || 0;
          return `
            <li class="proj-row">
              <div class="proj-info">
                <strong>${esc(p.name)}</strong>
                <span class="hint"><code>${esc(p.id)}</code> · ${n} ${n === 1 ? "item" : "items"}</span>
              </div>
              <div class="proj-acts">
                <button type="button" class="mini-btn" data-act="proj-rename" data-id="${esc(p.id)}">Rename</button>
                ${p.id !== "general" ? `<button type="button" class="mini-btn danger" data-act="proj-delete" data-id="${esc(p.id)}">Remove</button>` : ""}
              </div>
            </li>`;
        }).join("")}
      </ul>
      <form class="add-proj-row" data-form="add-project">
        <label class="visually-hidden" for="new-project-name">New project name</label>
        <input id="new-project-name" type="text" name="name" placeholder="Add a project…" autocomplete="off" required>
        <button type="submit" class="btn small-btn">Add</button>
      </form>
      ${projectNote.msg ? `<p class="msg ${projectNote.tone}" role="status">${esc(projectNote.msg)}</p>` : ""}
    </section>`;

  return `
    <div class="section-head top-head">
      <h2>Sync &amp; Settings</h2>
    </div>
    <div class="stack settings-stack">
      ${githubCard}
      ${backupCard}
      ${projectsCard}
      ${contrastSection()}
    </div>`;
}

async function run(job) {
  if (busy) return;
  busy = true;
  saySync("");
  await rerender();
  try { await job(); }
  catch (e) { saySync(e.message, "bad"); }
  finally { busy = false; await rerender(); }
}

export async function triggerSyncNow() {
  await run(() => syncNow({ interactive: true }));
}

function summary(backup) {
  const total = recordCount(backup.stores);
  const when = backup.exportedAt ? ` from ${fmt(backup.exportedAt)}` : "";
  return { total, when };
}

async function syncNow({ interactive }) {
  const token = await db.getDevice("syncToken", null);
  if (!token) throw new Error("No token saved.");
  if (!(await db.getDevice("syncSha", null))) {
    if (!interactive) return;
    const remote = await fetchRemote(token);
    if (remote) {
      const parsed = parseBackup(remote.text, await db.storeNames(), db.KEY_PATHS);
      const what = parsed.ok ? (({ total, when }) => `${when} (${total} records)`)(summary(parsed.backup)) : "";
      if (!confirm(`shiori-data already has tasks${what}. Merge them with this device? Records from both are kept; where both have the same item, the newer edit wins.`)) {
        saySync("Sync cancelled. Nothing changed.");
        return;
      }
    }
  }
  const now = new Date();
  const names = await db.storeNames();
  const local = await db.dumpAll();
  let merged = local;
  const { sha } = await mergeSync(token, (remote) => {
    merged = local;
    if (remote) {
      const parsed = parseBackup(remote.text, names, db.KEY_PATHS);
      if (!parsed.ok) throw new Error(`The copy in shiori-data cannot be used: ${parsed.error} Nothing was changed.`);
      merged = mergeStores(local, parsed.backup.stores, db.KEY_PATHS);
    }
    return JSON.stringify(buildBackup(merged, now), null, 2);
  }, { message: `shiori sync ${now.toISOString()}` });

  await db.setDevice("syncSha", sha);
  let applied, skipped;
  try {
    ({ applied, skipped } = await db.applyChanges(diffStores(local, merged, db.KEY_PATHS)));
  } catch (e) {
    throw new Error(`Saved to shiori-data, but this device could not be updated: ${e.message} Sync again to finish.`);
  }
  if (!skipped) await db.setDevice("lastSyncedAt", now.toISOString());
  await db.delDevice("lastSyncError");
  const n = `${applied} ${applied === 1 ? "record" : "records"}`;
  const msg = `Synced.${applied ? ` ${n} updated from shiori-data.` : ""}${skipped ? " Some items changed while syncing; they will go out next sync." : ""}`;
  saySync(msg, "good");
  if (interactive) announce(msg);
}

async function restore() {
  const token = await db.getDevice("syncToken", null);
  if (!token) throw new Error("No token saved.");
  const remote = await fetchRemote(token);
  if (!remote) { saySync("shiori-data has no app/tasks.json yet. Sync now to create it.", "bad"); return; }
  const parsed = parseBackup(remote.text, await db.storeNames(), db.KEY_PATHS);
  if (!parsed.ok) { saySync(`The copy in shiori-data cannot be used: ${parsed.error}`, "bad"); return; }
  const { total, when } = summary(parsed.backup);
  if (!confirm(`Replace all local data with shiori-data${when} (${total} records)? This cannot be undone.`)) {
    saySync("Restore cancelled. Nothing changed.");
    return;
  }
  await db.replaceAll(parsed.backup.stores);
  const restoredAt = new Date().toISOString();
  try { await db.setMeta("lastImportAt", restoredAt); } catch {}
  try {
    await db.setDevice("syncSha", remote.sha);
    await db.setDevice("lastSyncedAt", restoredAt);
    await db.delDevice("lastSyncError");
  } catch {}
  saySync(`Restored ${total} records from shiori-data.`, "good");
  announce(`Restored ${total} records.`);
}

export async function doExport() {
  const now = new Date();
  const backup = buildBackup(await db.dumpAll(), now);
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: backupFileName(now) });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  await db.setMeta("lastExportAt", now.toISOString());
  sayBackup("Backup downloaded.", "good");
  await rerender();
}

export async function doImport(file) {
  const parsed = parseBackup(await file.text(), await db.storeNames(), db.KEY_PATHS);
  if (!parsed.ok) { sayBackup(parsed.error, "bad"); await rerender(); return; }
  const total = recordCount(parsed.backup.stores);
  const when = parsed.backup.exportedAt ? ` from ${fmt(parsed.backup.exportedAt)}` : "";
  if (!confirm(`Merge backup${when} (${total} records) into this device? Newer edits win and nothing is overwritten.`)) {
    sayBackup("Import cancelled. Nothing changed.");
    await rerender();
    return;
  }
  const local = await db.dumpAll();
  const merged = mergeStores(local, parsed.backup.stores, db.KEY_PATHS);
  const { applied } = await db.applyChanges(diffStores(local, merged, db.KEY_PATHS));
  try { await db.setMeta("lastImportAt", new Date().toISOString()); } catch {}
  sayBackup(applied ? `Merged ${applied} ${applied === 1 ? "record" : "records"}.` : "Everything in that backup is already here.", "good");
  await rerender();
}

function openRenameProjectSheet(proj) {
  openPanel(`
    <div class="sheet-head">
      <h2 id="panel-title">Rename project</h2>
      ${closeBtn}
    </div>
    <form class="form" data-form="rename-project">
      <label class="field">
        <span>Project name</span>
        <input type="text" name="name" value="${esc(proj.name)}" required autocomplete="off" autofocus>
      </label>
      <p class="hint">Slug stays <code>${esc(proj.id)}</code> so existing task links stay intact.</p>
      <button type="submit" class="btn">Save name</button>
    </form>`, {
    submit: async (form) => {
      const name = (form.elements.name?.value || "").trim();
      if (!name) return;
      await db.put("projects", { ...proj, name, updatedAt: new Date().toISOString() });
      closePanel();
      sayProject(`Renamed to "${name}".`, "good");
      await rerender();
    },
  });
}

export async function handleSyncSubmit(form) {
  if (form.dataset.form === "sync-token") {
    const input = form.elements.token;
    const token = (input.value || "").trim();
    if (busy) return true;
    input.value = "";
    await run(async () => {
      if (!looksLikeToken(token)) {
        saySync("That does not look like a fine-grained GitHub token (github_pat_…). Classic ghp_ tokens are not accepted.", "bad");
        return;
      }
      const access = await checkAccess(token);
      if (!access.private) {
        saySync("shiori-data is not a private repo. Make it private before syncing.", "bad");
        return;
      }
      await db.setDevice("syncToken", token);
      await db.delDevice("syncSha");
      await db.delDevice("lastSyncError");
      let remote;
      try { remote = await fetchRemote(token); }
      catch (e) { saySync(`Token saved, but could not read shiori-data yet: ${e.message}`, "bad"); return; }
      saySync(remote ? "Token verified and saved. Tap Sync now to merge with shiori-data." : "Token verified and saved. Tap Sync now to create app/tasks.json.", "good");
    });
    return true;
  }
  if (form.dataset.form === "add-project") {
    const input = form.elements.name;
    const name = (input.value || "").trim();
    if (!name) return true;
    const existing = await db.getAll("projects");
    const proj = createProject(name, existing.map((p) => p.id));
    await db.put("projects", proj);
    input.value = "";
    sayProject(`Added project "${proj.name}".`, "good");
    await rerender();
    return true;
  }
  return false;
}

export async function handleSyncAct(act, el) {
  if (act === "sync-now") { await run(() => syncNow({ interactive: true })); return true; }
  if (act === "sync-check") {
    await run(async () => {
      const token = await db.getDevice("syncToken", null);
      if (!token) throw new Error("No token saved.");
      const access = await checkAccess(token);
      if (!access.private) { saySync("Warning: shiori-data is public! Make it private.", "bad"); return; }
      const remote = await fetchRemote(token);
      saySync(remote ? "Access verified (private repo, app/tasks.json found)." : "Access verified (private repo, ready to create app/tasks.json).", "good");
    });
    return true;
  }
  if (act === "sync-restore") { await run(restore); return true; }
  if (act === "sync-forget") {
    await run(async () => {
      if (!confirm("Remove the GitHub token from this device? The file in shiori-data stays.")) return;
      for (const k of ["syncToken", "syncSha", "lastSyncedAt", "lastSyncError", "syncNoticeHidden"]) await db.delDevice(k);
      saySync("Token removed.", "good");
    });
    return true;
  }
  if (act === "sync-autosync") {
    await db.setDevice("autoSyncEnabled", !!el.checked);
    announce(el.checked ? "Auto-sync turned on." : "Auto-sync turned off.");
    return true;
  }
  if (act === "backup-export") {
    try { await doExport(); } catch (err) { sayBackup(`Export failed: ${err.message}`, "bad"); await rerender(); }
    return true;
  }
  if (act === "backup-import") {
    document.getElementById("import-file")?.click();
    return true;
  }
  if (act === "proj-rename") {
    const proj = await db.get("projects", el.dataset.id);
    if (proj) openRenameProjectSheet(proj);
    return true;
  }
  if (act === "proj-delete") {
    const id = el.dataset.id;
    if (!id || id === "general") return true;
    const proj = await db.get("projects", id);
    if (!proj) return true;
    if (!confirm(`Remove project "${proj.name}"? Any items in it will move to General.`)) return true;
    const tasks = await db.getAll("tasks");
    const moved = tasks.filter((t) => t.project === id).map((t) => updateTask(t, { project: "general" }));
    if (moved.length) await db.putMany("tasks", moved);
    await db.del("projects", id);
    sayProject(`Removed "${proj.name}".`, "good");
    await rerender();
    return true;
  }
  if (act === "contrast") {
    setContrast(el.dataset.v);
    await rerender();
    return true;
  }
  return false;
}

export async function syncErrorNotice() {
  let error = null, hidden = false;
  try {
    error = await db.getDevice("lastSyncError", null);
    hidden = !!(await db.getDevice("syncNoticeHidden", false));
  } catch { return ""; }
  if (!error || hidden) return "";
  return `
    <div class="card warn-card sync-notice" role="status">
      <div>
        <strong>Sync failed.</strong> <span class="small">${esc(error)}</span>
        <a class="link-btn" href="#sync">Open Sync</a>
      </div>
      <button type="button" class="icon-btn" data-act="sync-notice-hide" aria-label="Dismiss sync notice"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button>
    </div>`;
}

export async function hideSyncNotice() {
  await db.setDevice("syncNoticeHidden", true);
}

export async function autoSync(now = new Date()) {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  try {
    const autoOn = await db.getDevice("autoSyncEnabled", true);
    if (!autoOn) return;
    const token = await db.getDevice("syncToken", null);
    const sha = await db.getDevice("syncSha", null);
    if (!token || !sha || !syncDue(await db.getDevice("lastSyncedAt", null), now)) return;
    if (busy) return;
    busy = true;
    try { await syncNow({ interactive: false }); }
    finally { busy = false; }
  } catch (e) {
    try {
      await db.setDevice("lastSyncError", e.message);
      await db.delDevice("syncNoticeHidden");
    } catch {}
  }
  syncNote = { msg: "", tone: "" };
  try { await rerender(); } catch {}
}

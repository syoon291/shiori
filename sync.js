// Sync to the owner's private GitHub repo: the backup file (backup.js format)
// is written to one path, app/tasks.json, through the GitHub Contents API.
// The only other thing ever touched is the AI news feed under radar/ (written
// by the Mac's ai-radar), and that only with GET: shiori never writes it.
// Pure functions with fetch passed in, so they run under `node --test` with a
// mocked fetch as well as in the browser.
//
// The token is passed in by the caller and only ever goes into the
// Authorization header: it is never put in a message, a URL or a log.

export const REPO = "syoon291/shiori-data";
export const PATH = "app/tasks.json";
const API = "https://api.github.com";
const FILE_URL = `${API}/repos/${REPO}/contents/${PATH}`;
const REPO_URL = `${API}/repos/${REPO}`;
export const RADAR_DIR = "radar";
const RADAR_URL = `${API}/repos/${REPO}/contents/${RADAR_DIR}`;
// radar/latest.json or radar/<YYYY-MM-DD>.json.
const RADAR_FILE = /^(latest|\d{4}-\d{2}-\d{2})$/;
const MAX_TRIES = 3;
const TIMEOUT_MS = 30000;

export class SyncError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.name = "SyncError";
    this.status = status;
  }
}

function headers(token, accept = "application/vnd.github+json") {
  return { Accept: accept, Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" };
}

// Every request goes through here: no browser cache (a cached sha would
// conflict forever), and failures become messages fit to show.
async function call(fetchFn, url, init) {
  // Hard guard: this module may only ever touch the repo itself and app/tasks.json,
  // plus read (never write) the radar/ news feed.
  const radarRead = (init?.method || "GET") === "GET" && isRadarUrl(url);
  if (url !== FILE_URL && url !== REPO_URL && !radarRead) throw new SyncError("Refusing to touch anything but app/tasks.json.");
  let res;
  // A timeout so a hung request (captive portal, dead mobile link) never leaves the buttons stuck.
  const signal = typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(TIMEOUT_MS) : undefined;
  // redirect "error": a redirect (e.g. a renamed repo) must not carry the token past the allowlist.
  try { res = await fetchFn(url, { cache: "no-store", redirect: "error", signal, ...init }); }
  catch { throw new SyncError("Could not reach GitHub. Check the connection and try again."); }
  return res;
}

async function failure(res, what) {
  let detail = "";
  try { detail = (await res.json())?.message || ""; } catch {}
  if (res.status === 401) return new SyncError("GitHub did not accept the token. It may be wrong or expired.", 401);
  if (res.status === 403) return new SyncError(`GitHub refused ${what}${detail ? `: ${detail}` : ""}. The token needs Contents read and write on shiori-data.`, 403);
  if (res.status === 404) return new SyncError("The token cannot see shiori-data. Give it access to that repo.", 404);
  return new SyncError(`GitHub could not ${what} (${res.status}${detail ? `: ${detail}` : ""}).`, res.status);
}

// UTF-8 text to base64, in chunks so a large backup does not overflow the call stack.
export function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// Check the token reaches shiori-data and may write to it.
export async function checkAccess(token, fetchFn = fetch) {
  const res = await call(fetchFn, REPO_URL, { headers: headers(token) });
  if (!res.ok) throw await failure(res, "access to shiori-data");
  const repo = await res.json().catch(() => null);
  if (!repo || typeof repo !== "object") throw new SyncError("GitHub sent an unexpected answer for shiori-data.");
  if (repo.permissions && repo.permissions.push === false) {
    throw new SyncError("The token can read shiori-data but not write to it. Give it Contents read and write.", 403);
  }
  return { private: repo.private === true };
}

// The current file's sha, or null when there is no app/tasks.json yet.
// The object media type answers for files over 1 MB too (with empty content).
export async function remoteSha(token, fetchFn = fetch) {
  const res = await call(fetchFn, FILE_URL, { headers: headers(token, "application/vnd.github.object+json") });
  if (res.status === 404) {
    // 404 means "no file" only when the repo itself is visible.
    await checkAccess(token, fetchFn);
    return null;
  }
  if (!res.ok) throw await failure(res, "read app/tasks.json");
  const meta = await res.json().catch(() => null);
  if (typeof meta?.sha !== "string") throw new SyncError("GitHub sent an unexpected answer for app/tasks.json.");
  return meta.sha;
}

// The file's text and sha, or null when there is no app/tasks.json yet.
// The raw media type works for files over 1 MB, where the JSON answer has no content.
export async function fetchRemote(token, fetchFn = fetch) {
  const sha = await remoteSha(token, fetchFn);
  if (sha === null) return null;
  const res = await call(fetchFn, FILE_URL, { headers: headers(token, "application/vnd.github.raw+json") });
  if (!res.ok) throw await failure(res, "read app/tasks.json");
  return { sha, text: await res.text() };
}

// One PUT of `text` to app/tasks.json over version `sha` (null for a new file).
// Returns { sha } on success, or { conflict: true } when the file moved on
// since (GitHub answers 409, or 422 when a sha was needed but missing).
async function putOnce(token, text, sha, fetchFn, message) {
  const body = { message, content: toBase64(text) };
  if (sha) body.sha = sha;
  const res = await call(fetchFn, FILE_URL, {
    method: "PUT",
    headers: { ...headers(token), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (res.ok) {
    const out = await res.json().catch(() => null);
    const next = out?.content?.sha;
    if (typeof next !== "string") throw new SyncError("GitHub saved the file but sent an unexpected answer.");
    return { sha: next };
  }
  // 422 means "a sha was needed" only when none was sent; otherwise it is a real refusal.
  if (res.status === 409 || (res.status === 422 && !sha)) return { conflict: true };
  throw await failure(res, "save app/tasks.json");
}

// Write `text` to app/tasks.json over whatever is there: on a conflict, fetch
// the current sha and try again. Returns the new sha. (Sync uses mergeSync,
// which never writes over a version it has not merged.)
export async function pushFile(token, text, sha, { fetchFn = fetch, message = "shiori sync" } = {}) {
  let current = sha;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const out = await putOnce(token, text, current, fetchFn, message);
    if (!out.conflict) return out.sha;
    if (attempt < MAX_TRIES) current = await remoteSha(token, fetchFn);
  }
  throw new SyncError("GitHub kept reporting a conflict. Try again in a minute.");
}

// The merging sync: fetch app/tasks.json, let `build(remote)` turn it
// ({ sha, text } or null when there is no file yet) into the text to write,
// and PUT that over exactly the version it was built from. If another write
// landed in between (a conflict), fetch and build again, up to three times, so
// nothing written elsewhere is ever overwritten unmerged. Returns
// { sha (the new version), remote (what the written text was built from) }.
export async function mergeSync(token, build, { fetchFn = fetch, message = "shiori sync" } = {}) {
  // Tasks go only to a private repo: refuse to write if shiori-data is (or became) public.
  const access = await checkAccess(token, fetchFn);
  if (access.private !== true) {
    throw new SyncError(`${REPO} is not private, so your tasks were not sent. Make the repo private on GitHub, then sync again.`);
  }
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    const remote = await fetchRemote(token, fetchFn);
    const text = await build(remote);
    const out = await putOnce(token, text, remote?.sha ?? null, fetchFn, message);
    if (!out.conflict) return { sha: out.sha, remote };
  }
  throw new SyncError("GitHub kept reporting a conflict. Try again in a minute.");
}

function isRadarUrl(url) {
  if (url === RADAR_URL) return true;
  if (!url.startsWith(`${RADAR_URL}/`)) return false;
  const name = url.slice(RADAR_URL.length + 1);
  return name.endsWith(".json") && RADAR_FILE.test(name.slice(0, -5));
}

// The AI news feed for one day ("latest" or "YYYY-MM-DD"): its text, or null
// when ai-radar has not published that day (or anything) yet. Read-only.
export async function fetchRadar(token, day = "latest", fetchFn = fetch) {
  if (!RADAR_FILE.test(day)) throw new SyncError("That is not a news day.");
  const res = await call(fetchFn, `${RADAR_URL}/${day}.json`, { headers: headers(token, "application/vnd.github.raw+json") });
  if (res.status === 404) {
    // 404 means "no feed" only when the repo itself is visible.
    await checkAccess(token, fetchFn);
    return null;
  }
  if (!res.ok) throw await failure(res, "read the AI news feed");
  return res.text();
}

// The days with a published feed, newest first ([] when there is no radar/ yet).
export async function listRadarDays(token, fetchFn = fetch) {
  const res = await call(fetchFn, RADAR_URL, { headers: headers(token) });
  if (res.status === 404) return [];
  if (!res.ok) throw await failure(res, "list the AI news days");
  const list = await res.json().catch(() => null);
  if (!Array.isArray(list)) return [];
  return list
    .map((e) => (typeof e?.name === "string" ? e.name.replace(/\.json$/, "") : ""))
    .filter((d) => d !== "latest" && RADAR_FILE.test(d))
    .sort()
    .reverse();
}

// Auto-sync on open: due when the last good sync is older than `intervalMs`
// (default 15 minutes, so Mac agent updates show up promptly on the phone).
export function syncDue(lastSyncedAt, now = new Date(), intervalMs = 15 * 60 * 1000) {
  if (!lastSyncedAt) return true;
  const last = new Date(lastSyncedAt);
  if (Number.isNaN(last.getTime())) return true;
  return now.getTime() - last.getTime() >= intervalMs;
}

// A fine-grained token looks like github_pat_... Classic tokens (ghp_...) are
// refused: they cannot be limited to shiori-data. Only a sanity check on what
// was pasted: GitHub decides if it works.
export function looksLikeToken(s) {
  return /^github_pat_[A-Za-z0-9_]{20,}$/.test(s);
}

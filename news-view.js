// News tab: the daily AI news digest that ai-radar on the Mac publishes to
// shiori-data (radar/latest.json and radar/<date>.json). Read-only: it is
// fetched with the sync token, cached in the device-only database so it shows
// offline, and refreshed on open (at most every few minutes) or with Refresh.
// "Save to Inbox" turns an item into a normal task that syncs like any other.
import * as db from "./db.js";
import { esc, announce } from "./ui.js";
import { fetchRadar, listRadarDays } from "./sync.js";
import { parseFeed, groupFeed, formatScore, savedUrls, saveNewsItem, TRY_IT } from "./news.js";

const REFRESH_MS = 5 * 60 * 1000;
const cacheKey = (day) => `newsFeed:${day}`;

let rerender = () => {};
export function setNewsRerender(fn) { rerender = fn; }

let day = "latest";
let note = { msg: "", tone: "" };
let inflight = null;
const lastTry = new Map();
let shown = null; // the feed on screen, so Save to Inbox finds its item

function fmtDay(d, opts = { weekday: "short", month: "short", day: "numeric" }) {
  const t = new Date(`${d}T12:00:00`);
  return Number.isNaN(t.getTime()) ? d : t.toLocaleDateString(undefined, opts);
}

function fmtTime(iso) {
  const t = iso ? new Date(iso) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "";
}

const online = () => typeof navigator === "undefined" || navigator.onLine !== false;

async function refresh(which, { force = false } = {}) {
  if (inflight) return inflight;
  const last = lastTry.get(which) || 0;
  if (!force && Date.now() - last < REFRESH_MS) return null;
  lastTry.set(which, Date.now());
  inflight = (async () => {
    const token = await db.getDevice("syncToken", null);
    if (!token) return;
    try {
      const [text, days] = await Promise.all([fetchRadar(token, which), listRadarDays(token).catch(() => null)]);
      if (days) await db.setDevice("newsDays", days);
      if (text === null) { note = { msg: which === "latest" ? "Your Mac has not published any AI news yet." : "No AI news for that day.", tone: "" }; return; }
      const parsed = parseFeed(text);
      if (!parsed.ok) { note = { msg: parsed.error, tone: "bad" }; return; }
      await db.setDevice(cacheKey(which), { text, fetchedAt: new Date().toISOString() });
      note = { msg: "", tone: "" };
    } catch (e) {
      note = { msg: e.message, tone: "bad" };
    }
  })().finally(() => { inflight = null; });
  await inflight;
  await rerender();
  return null;
}

function itemMarkup(item, saved) {
  const score = formatScore(item.score);
  const sources = [item.source, ...item.also].filter(Boolean).join(", ");
  const isSaved = saved.has(item.url);
  return `
    <li class="news-item">
      <a class="news-title" href="${esc(item.url)}" target="_blank" rel="noopener noreferrer">${esc(item.title)}</a>
      <p class="news-meta">
        ${score ? `<span class="news-score"><span class="visually-hidden">Score </span>${esc(score)}</span>` : ""}
        ${sources ? `<span>${esc(sources)}</span>` : ""}
        ${item.discussion ? `<a class="news-disc" href="${esc(item.discussion)}" target="_blank" rel="noopener noreferrer">Discussion<span class="visually-hidden"> of ${esc(item.title)}</span></a>` : ""}
      </p>
      ${item.plain ? `<p class="news-plain"><span class="news-label">In plain English</span>${esc(item.plain)}</p>` : ""}
      ${item.why ? `<p class="news-why">${item.plain ? `<span class="news-label why">Why it matters</span>` : ""}${esc(item.why)}</p>` : ""}
      <div class="news-acts">
        ${isSaved
          ? `<span class="news-saved">Saved to Inbox</span>`
          : `<button type="button" class="mini-btn" data-act="news-save" data-url="${esc(item.url)}" aria-label="Save ${esc(item.title)} to Inbox">Save to Inbox</button>`}
      </div>
    </li>`;
}

function sectionMarkup(id, title, items, saved, extra = "") {
  return `
    <section class="news-section${extra}" aria-labelledby="${id}">
      <h3 id="${id}">${esc(title)} <span class="news-count">${items.length}</span></h3>
      <ul class="news-list">${items.map((i) => itemMarkup(i, saved)).join("")}</ul>
    </section>`;
}

export async function newsView(tasksPromise) {
  const [token, cached, days, tasks] = await Promise.all([
    db.getDevice("syncToken", null).catch(() => null),
    db.getDevice(cacheKey(day), null).catch(() => null),
    db.getDevice("newsDays", []).catch(() => []),
    tasksPromise ?? db.getAll("tasks"),
  ]);

  if (token && online() && !inflight) refresh(day).catch(() => {});

  const parsed = cached ? parseFeed(cached.text) : null;
  const feed = parsed?.ok ? parsed.feed : null;
  shown = feed;
  const busy = !!inflight;

  const head = `
    <div class="section-head top-head">
      <h2>AI News</h2>
      ${feed ? `<span class="count-pill">${feed.items.length}</span>` : ""}
    </div>`;

  if (!token && !feed) {
    return `${head}
      <div class="card empty">
        <p><strong>Connect GitHub Sync to see AI news.</strong></p>
        <p class="hint">The daily digest from ai-radar on your Mac is read from your private shiori-data repo with the same token. Set it up in Sync &amp; Settings.</p>
        <a class="btn ghost" href="#sync">Open Sync &amp; Settings</a>
      </div>`;
  }

  const dayOptions = [`<option value="latest"${day === "latest" ? " selected" : ""}>Latest</option>`,
    ...(Array.isArray(days) ? days : []).slice(0, 30).map((d) => `<option value="${esc(d)}"${d === day ? " selected" : ""}>${esc(fmtDay(d))}</option>`)].join("");

  const controls = `
    <div class="news-tools">
      <label class="field news-day">
        <span>Day</span>
        <select data-act="news-day">${dayOptions}</select>
      </label>
      <button type="button" class="pill-action" data-act="news-refresh"${busy || !token ? " disabled" : ""}>${busy ? "Loading…" : "Refresh"}</button>
    </div>`;

  const offline = !online() ? "Offline: showing the last copy." : "";
  const status = [
    feed ? `${fmtDay(feed.date, { weekday: "long", month: "long", day: "numeric" })}${cached?.fetchedAt ? ` · fetched ${fmtTime(cached.fetchedAt)}` : ""}` : "",
    offline,
  ].filter(Boolean).join(" · ");

  const msg = `<p class="msg ${note.tone}" role="status">${esc(busy && !feed ? "Loading…" : note.msg)}</p>`;

  if (!feed) {
    return `${head}${controls}${msg}
      <div class="card empty">
        <p><strong>${busy ? "Fetching the AI news…" : "No AI news on this device yet."}</strong></p>
        <p class="hint">${!token ? "Connect GitHub Sync in Sync &amp; Settings to fetch it." : online() ? "ai-radar publishes a digest each morning. Tap Refresh to check again." : "You are offline. It will load when you are back online."}</p>
      </div>`;
  }

  const saved = savedUrls(tasks);
  const { tryIt, groups } = groupFeed(feed);
  const unscored = !feed.scored
    ? `<div class="card warn-card" role="note"><strong>Unscored day.</strong> <span class="small">Claude did not score this run${feed.note ? ` (${esc(feed.note)})` : ""}; these are the top items by the cheap pre-rank.</span></div>`
    : "";
  const body = feed.items.length
    ? [
      tryIt.length ? sectionMarkup("news-try", TRY_IT, tryIt, saved, " news-try") : "",
      ...groups.map((g, n) => sectionMarkup(`news-cat-${n}`, g.category, g.items, saved)),
    ].join("")
    : `<div class="card empty"><p><strong>Nothing made the cut that day.</strong></p></div>`;

  return `${head}${controls}
    <p class="hint news-status">${esc(status)}</p>
    ${msg}
    ${unscored}
    ${body}`;
}

export async function handleNewsClick(act, el) {
  if (act === "news-refresh") {
    note = { msg: "", tone: "" };
    const p = refresh(day, { force: true });
    await rerender();
    await p;
    if (!note.msg) announce("AI news refreshed.");
    return true;
  }
  if (act === "news-save") {
    const item = shown?.items.find((i) => i.url === el.dataset.url);
    if (!item) return true;
    const task = await saveNewsItem(item, shown.date, db.put);
    await rerender();
    announce(`Saved "${task.title}" to Inbox.`);
    return true;
  }
  return false;
}

export async function handleNewsChange(e) {
  if (e.target?.dataset?.act !== "news-day") return false;
  day = e.target.value || "latest";
  note = { msg: "", tone: "" };
  await rerender();
  return true;
}

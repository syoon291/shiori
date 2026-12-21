// Pure logic for the News tab: the AI news feed that ai-radar (on the Mac)
// publishes to shiori-data at radar/<date>.json and radar/latest.json.
// Parsing never trusts the file: every field is checked, links must be
// http(s), and anything malformed is dropped. No DOM, no IndexedDB: runs
// under `node --test` and in the browser.
import { createTask } from "./tasks.js";

export const FEED_VERSION = 1;
export const TRY_IT = "Try this in our stack";

// ai-radar's category order (its score.CATEGORIES); unknown ones sort after these.
export const CATEGORY_ORDER = [
  "Claude & Anthropic",
  "Agentic coding & dev tools",
  "Models & releases",
  "Local & on-device inference",
  "Voice & TTS",
  "Video & media generation",
  "Web apps & PWAs",
  "Research",
  "Industry & policy",
  "Other",
];

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const MAX_ITEMS = 200;

const str = (v, max = 500) => (typeof v === "string" ? v.trim().slice(0, max) : "");

export function safeUrl(v) {
  if (typeof v !== "string") return "";
  try {
    const u = new URL(v.trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch { return ""; }
}

export function hostLabel(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch { return ""; }
}

function normalizeItem(raw) {
  if (!raw || typeof raw !== "object") return null;
  const title = str(raw.title, 300);
  const url = safeUrl(raw.url);
  if (!title || !url) return null;
  const score = typeof raw.score === "number" && Number.isFinite(raw.score) ? Math.max(0, Math.min(10, raw.score)) : null;
  return {
    title,
    url,
    source: str(raw.source, 80),
    also: Array.isArray(raw.also) ? raw.also.map((s) => str(s, 80)).filter(Boolean).slice(0, 6) : [],
    discussion: safeUrl(raw.discussion) || null,
    category: str(raw.category, 60) || "Other",
    score,
    plain: str(raw.plain, 600),
    why: str(raw.why, 600),
    summary: str(raw.summary, 600),
    tryIt: raw.try_it === true,
    published: str(raw.published, 40) || null,
  };
}

// The feed file's text -> { ok: true, feed } or { ok: false, error }.
export function parseFeed(text) {
  let data;
  try { data = JSON.parse(text); }
  catch { return { ok: false, error: "The news feed is not valid JSON." }; }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, error: "The news feed has an unexpected shape." };
  if (data.version !== FEED_VERSION) return { ok: false, error: "The news feed uses a format this shiori does not know. Reload to update shiori." };
  if (!DAY.test(data.date || "")) return { ok: false, error: "The news feed has no date." };
  if (!Array.isArray(data.items)) return { ok: false, error: "The news feed has no item list." };
  const items = data.items.slice(0, MAX_ITEMS).map(normalizeItem).filter(Boolean);
  return {
    ok: true,
    feed: {
      date: data.date,
      generated: str(data.generated, 40) || null,
      scored: data.scored !== false,
      note: str(data.note, 300),
      items,
    },
  };
}

const byScore = (a, b) => (b.score ?? -1) - (a.score ?? -1);

// { tryIt: [items], groups: [{ category, items }] }: "Try this in our stack"
// first, then one group per category in ai-radar's order, best score first.
export function groupFeed(feed) {
  const items = feed?.items || [];
  const tryIt = items.filter((i) => i.tryIt).sort(byScore);
  const byCat = new Map();
  for (const i of items) {
    if (i.tryIt) continue;
    if (!byCat.has(i.category)) byCat.set(i.category, []);
    byCat.get(i.category).push(i);
  }
  const rank = (c) => {
    const n = CATEGORY_ORDER.indexOf(c);
    return n === -1 ? CATEGORY_ORDER.length - 1.5 : n; // unknown categories just before "Other"
  };
  const groups = [...byCat.entries()]
    .sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b))
    .map(([category, list]) => ({ category, items: list.sort(byScore) }));
  return { tryIt, groups };
}

export function formatScore(score) {
  if (score === null || score === undefined) return "";
  return `${Number.isInteger(score) ? score : score.toFixed(1)}/10`;
}

// The shiori task a news item becomes: an Idea in the Inbox (General), with
// why it matters, the link and where it came from in the notes.
export function newsTaskInput(item, day) {
  const meta = [`AI radar ${day || ""}`.trim(), item.source, formatScore(item.score)].filter(Boolean).join(" · ");
  const brief = item.plain || item.summary || "";
  const why = item.why && item.why !== brief ? item.why : "";
  const notes = [brief, why, item.url, item.discussion ? `Discussion: ${item.discussion}` : "", meta].filter(Boolean).join("\n");
  return { title: item.title, notes, kind: "idea", status: "inbox", priority: "next", project: "general" };
}

// Was this item already saved? (A task whose notes carry its link.)
export function savedUrls(tasks) {
  const out = new Set();
  for (const t of tasks || []) {
    for (const line of String(t?.notes || "").split("\n")) {
      const u = safeUrl(line);
      if (u) out.add(u);
    }
  }
  return out;
}

// Save to Inbox through the normal task code: createTask + the store's put,
// so the item syncs like any other. Returns the task.
export async function saveNewsItem(item, day, put, now = new Date()) {
  const task = createTask(newsTaskInput(item, day), now);
  await put("tasks", task);
  return task;
}

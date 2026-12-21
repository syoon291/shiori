// The News tab's feed parsing, grouping and Save to Inbox. Made-up feed data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseFeed, groupFeed, formatScore, hostLabel, newsTaskInput, savedUrls, saveNewsItem, safeUrl, TRY_IT } from "../news.js";

const item = (over = {}) => ({
  title: "Example item",
  url: "https://example.com/a",
  source: "Example blog",
  also: [],
  discussion: null,
  category: "Research",
  score: 7,
  why: "Why it matters.",
  try_it: false,
  published: null,
  ...over,
});

const feedText = (items, over = {}) => JSON.stringify({
  version: 1, date: "2026-04-10", generated: "2026-04-10T07:01:00+00:00", scored: true, note: "", items, ...over,
});

test("parseFeed keeps valid items and drops unsafe or broken ones", () => {
  const out = parseFeed(feedText([
    item(),
    item({ title: "", url: "https://example.com/no-title" }),
    item({ title: "Script link", url: "javascript:alert(1)" }),
    item({ title: "Data link", url: "data:text/html,hi" }),
    item({ title: "Bad discussion", discussion: "javascript:x", score: 42, try_it: "yes" }),
    "not an item",
    null,
  ]));
  assert.equal(out.ok, true);
  assert.equal(out.feed.date, "2026-04-10");
  assert.equal(out.feed.scored, true);
  assert.deepEqual(out.feed.items.map((i) => i.title), ["Example item", "Bad discussion"]);
  const bad = out.feed.items[1];
  assert.equal(bad.discussion, null);
  assert.equal(bad.score, 10, "scores are clamped to 0..10");
  assert.equal(bad.tryIt, false, "only a real true marks try_it");
});

test("parseFeed refuses what is not a version 1 feed", () => {
  assert.match(parseFeed("{nope").error, /not valid JSON/);
  assert.match(parseFeed("[]").error, /unexpected shape/);
  assert.match(parseFeed(feedText([], { version: 2 })).error, /format/);
  assert.match(parseFeed(feedText([], { date: "yesterday" })).error, /no date/);
  assert.match(parseFeed(feedText(null)).error, /no item list/);
});

test("parseFeed handles an unscored day and missing categories", () => {
  const out = parseFeed(feedText([item({ category: "", score: null, why: "" })], { scored: false, note: "usage limit" }));
  assert.equal(out.feed.scored, false);
  assert.equal(out.feed.note, "usage limit");
  assert.equal(out.feed.items[0].category, "Other");
  assert.equal(out.feed.items[0].score, null);
});

test("groupFeed puts Try this first, then categories in ai-radar order, best first", () => {
  const { feed } = parseFeed(feedText([
    item({ title: "Other low", category: "Other", score: 6 }),
    item({ title: "Research", category: "Research", score: 6 }),
    item({ title: "Claude low", category: "Claude & Anthropic", score: 6 }),
    item({ title: "Try low", try_it: true, score: 6, category: "Research" }),
    item({ title: "Mystery", category: "Robots", score: 9 }),
    item({ title: "Claude high", category: "Claude & Anthropic", score: 8.5 }),
    item({ title: "Try high", try_it: true, score: 9 }),
  ]));
  const { tryIt, groups } = groupFeed(feed);
  assert.deepEqual(tryIt.map((i) => i.title), ["Try high", "Try low"]);
  assert.deepEqual(groups.map((g) => g.category), ["Claude & Anthropic", "Research", "Robots", "Other"]);
  assert.deepEqual(groups[0].items.map((i) => i.title), ["Claude high", "Claude low"]);
  assert.ok(!groups.some((g) => g.items.some((i) => i.tryIt)), "try items appear once");
  assert.equal(TRY_IT, "Try this in our stack");
  assert.deepEqual(groupFeed(null), { tryIt: [], groups: [] });
});

test("formatScore and safeUrl", () => {
  assert.equal(formatScore(8), "8/10");
  assert.equal(formatScore(6.5), "6.5/10");
  assert.equal(formatScore(null), "");
  assert.equal(safeUrl(" https://example.com/x "), "https://example.com/x");
  assert.equal(safeUrl("ftp://example.com"), "");
  assert.equal(safeUrl(42), "");
});

test("Save to Inbox creates a normal Inbox idea through createTask and the store's put", async () => {
  const { feed } = parseFeed(feedText([item({ discussion: "https://news.example.com/item?id=1", also: ["HN"] })]));
  const puts = [];
  const now = new Date("2026-04-10T09:00:00.000Z");
  const task = await saveNewsItem(feed.items[0], feed.date, async (store, rec) => { puts.push([store, rec]); }, now);
  assert.deepEqual(puts, [["tasks", task]]);
  assert.match(task.id, /^t_[a-z0-9]+$/);
  assert.equal(task.title, "Example item");
  assert.equal(task.kind, "idea");
  assert.equal(task.status, "inbox");
  assert.equal(task.project, "general");
  assert.equal(task.createdAt, now.toISOString());
  assert.equal(task.notes, [
    "Why it matters.",
    "https://example.com/a",
    "Discussion: https://news.example.com/item?id=1",
    "AI radar 2026-04-10 · Example blog · 7/10",
  ].join("\n"));
  // the saved link is recognized, so the item shows as saved instead of offering a duplicate
  assert.ok(savedUrls([task]).has(feed.items[0].url));
  assert.ok(!savedUrls([task]).has("https://news.example.com/item?id=1"), "only whole-line links count");
});

test("newsTaskInput leaves out what the item does not have", () => {
  const input = newsTaskInput({ title: "T", url: "https://example.com/", source: "", score: null, plain: "", why: "", discussion: null }, "");
  assert.equal(input.notes, "https://example.com/\nAI radar");
});

test("parseFeed and newsTaskInput preserve plain-English descriptions and source summaries", () => {
  const { feed } = parseFeed(feedText([
    item({ plain: "A simple explanation in everyday words.", summary: "Raw RSS excerpt." }),
    item({ url: "https://www.example.com/b", plain: "", summary: "Fallback excerpt.", why: "Why it matters." }),
  ]));
  assert.equal(feed.items[0].plain, "A simple explanation in everyday words.");
  assert.equal(feed.items[0].summary, "Raw RSS excerpt.");
  assert.equal(hostLabel("https://www.example.com/b"), "example.com");
  assert.equal(hostLabel("not-a-url"), "");
  const input = newsTaskInput(feed.items[0], feed.date);
  assert.ok(input.notes.startsWith("A simple explanation in everyday words.\nWhy it matters.\n"));
  const fallback = newsTaskInput(feed.items[1], feed.date);
  assert.ok(fallback.notes.startsWith("Fallback excerpt.\nWhy it matters.\n"));
});

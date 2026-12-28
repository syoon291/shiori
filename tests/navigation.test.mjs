import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");

for (const label of ["Inbox", "Queue"]) {
  test(label + " exposes both the tab name and its dynamic count", () => {
    const tab = [...html.matchAll(/<button\b([^>]*)>([\s\S]*?)<\/button>/gi)]
      .find(([, attrs]) => attrs.includes('data-tab="' + label.toLowerCase() + '"'));
    assert.ok(tab);
    const [, attrs, content] = tab;
    assert.doesNotMatch(attrs, /\baria-label(?:ledby)?\s*=/i, "A fixed name hides the count");
    assert.match(content, /<i\b[^>]*class="tab-badge"[^>]*hidden[^>]*>0<\/i>/);
    assert.ok(content.includes(">" + label + "<"));
  });
}

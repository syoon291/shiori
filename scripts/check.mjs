// Fast check for a no-build static app: every script parses, the manifest is
// well formed, every file the service worker precaches exists and is published
// by the Pages workflow, CSP is strict, and all four themes meet WCAG contrast floors.
import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { contrastFailures } from "./contrast.mjs";

const fail = (msg) => { console.error(`check failed: ${msg}`); process.exit(1); };

// App files load as ES modules; sw.js is a classic service worker script.
const MODULES = [
  "app.js",
  "db.js",
  "tasks.js",
  "merge.js",
  "backup.js",
  "sync.js",
  "ui.js",
  "contrast.js",
  "task-sheet.js",
  "inbox-view.js",
  "queue-view.js",
  "saved-view.js",
  "sync-view.js",
  "news.js",
  "news-view.js",
];

const EXTRA_SCRIPTS = [
  "scripts/contrast.mjs",
  "scripts/check.mjs",
  "scripts/bridge-lib.mjs",
  "scripts/shiori-bridge.mjs",
];

for (const [f, args] of [...MODULES.map((m) => [m, ["--input-type=module"]]), ...EXTRA_SCRIPTS.map((s) => [s, ["--input-type=module"]]), ["sw.js", []]]) {
  try { execFileSync(process.execPath, ["--check", ...args], { input: readFileSync(f), stdio: ["pipe", "pipe", "pipe"] }); }
  catch (e) { fail(`${f} does not parse\n${e.stderr}`); }
}

let manifest;
try { manifest = JSON.parse(readFileSync("manifest.webmanifest", "utf8")); }
catch (e) { fail(`manifest.webmanifest is not valid JSON: ${e.message}`); }
for (const k of ["name", "short_name", "start_url", "display", "icons"]) {
  if (!manifest[k]) fail(`manifest.webmanifest is missing ${k}`);
}
for (const i of manifest.icons) {
  if (!existsSync(i.src)) fail(`manifest icon ${i.src} does not exist`);
}

const shellMatch = readFileSync("sw.js", "utf8").match(/const SHELL = (\[[^\]]*\])/);
if (!shellMatch) fail("could not find the SHELL list in sw.js");
const shell = JSON.parse(shellMatch[1]).filter((f) => f !== "./");
for (const f of shell) {
  if (!existsSync(f)) fail(`sw.js precaches ${f}, which does not exist`);
}

// Every module the app imports must be precached, or the app breaks offline.
for (const m of MODULES) {
  if (!shell.includes(m)) fail(`${m} is not listed in sw.js SHELL`);
  for (const [, f] of readFileSync(m, "utf8").matchAll(/from "\.\/([^"]+)"/g)) {
    if (!shell.includes(f)) fail(`${m} imports ${f}, but sw.js does not precache it`);
  }
}

// Everything index.html loads from this site must be precached too.
const html = readFileSync("index.html", "utf8");
for (const [, f] of html.matchAll(/(?:href|src)="([^":#]+)"/g)) {
  if (!shell.includes(f)) fail(`index.html loads ${f}, but sw.js does not precache it`);
}

// Strict CSP: scripts from 'self' only, network only to 'self' and https://api.github.com.
const csp = html.match(/<meta http-equiv="Content-Security-Policy" content="([^"]+)">/)?.[1];
if (!csp) fail("index.html has no Content-Security-Policy meta");
const directive = (name) => csp.split(";").map((d) => d.trim().split(/\s+/)).find((d) => d[0] === name)?.slice(1).join(" ");
if (directive("script-src") !== "'self'") fail(`CSP script-src must be exactly 'self', found ${directive("script-src")}`);
const CONNECT = "'self' https://api.github.com";
if (directive("connect-src") !== CONNECT) fail(`CSP connect-src must be exactly ${CONNECT}, found ${directive("connect-src")}`);
for (const [, tag] of html.matchAll(/<script\b([^>]*)>/g)) {
  if (!/\bsrc="[^":]+"/.test(tag)) fail("index.html has an inline or remote script");
}
for (const f of ["index.html", ...MODULES]) {
  if (/\son[a-z]+\s*=\s*["'`]/.test(readFileSync(f, "utf8"))) {
    fail(`${f} has an inline event handler, which the CSP blocks`);
  }
}
// Only sync.js talks to GitHub.
for (const m of MODULES.filter((m) => m !== "sync.js")) {
  if (readFileSync(m, "utf8").includes("api.github.com")) fail(`${m} calls the GitHub API; only sync.js may`);
}

// The Pages workflow copies an explicit file list into the site: every precached file must be in it.
const wf = readFileSync(".github/workflows/pages.yml", "utf8").match(/cp -R ([^\n]*) _site\//);
if (!wf) fail("could not find the site copy step in .github/workflows/pages.yml");
const staged = wf[1].trim().split(/\s+/);
for (const f of shell) {
  if (!staged.includes(f.split("/")[0])) fail(`sw.js precaches ${f}, but the Pages workflow does not copy it into the site`);
}

// Color tokens keep their contrast floors in all four themes (scripts/contrast.mjs).
const low = contrastFailures(readFileSync("styles.css", "utf8"));
if (low.length) fail(`contrast below the floor in styles.css:\n  ${low.join("\n  ")}`);

console.log(`ok: scripts parse, manifest valid, ${shell.length} shell files precached and published, color contrast meets its floors`);

// Sync against a mocked GitHub: no network, and only made-up tokens and data.
import { test } from "node:test";
import assert from "node:assert/strict";
import { REPO, PATH, checkAccess, remoteSha, fetchRemote, pushFile, mergeSync, syncDue, looksLikeToken, toBase64, SyncError } from "../sync.js";
import { mergeStores, tombstoneId } from "../merge.js";
import { buildBackup, parseBackup } from "../backup.js";
import { KEY_PATHS } from "../db.js";

const TOKEN = "github_pat_FAKE0000000000000000000000";
const FILE = `https://api.github.com/repos/${REPO}/contents/${PATH}`;
const REPO_URL = `https://api.github.com/repos/${REPO}`;

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function fakeGitHub({ file = null, repo = { private: true, permissions: { push: true } }, status = {} } = {}) {
  const state = { file, calls: [], shaN: 0 };
  state.fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    state.calls.push({ url, method, init });
    if (status[method]) {
      const s = status[method].shift();
      if (s) return json(s, { message: `fake ${s}` });
    }
    if (url === REPO_URL) return json(200, repo);
    assert.equal(url, FILE, "only app/tasks.json may be touched");
    if (method === "GET") {
      if (!state.file) return json(404, { message: "Not Found" });
      if (init.headers.Accept === "application/vnd.github.raw+json") return new Response(state.file.text, { status: 200 });
      return json(200, { sha: state.file.sha, path: PATH });
    }
    if (method === "PUT") {
      const body = JSON.parse(init.body);
      if (state.file && body.sha !== state.file.sha) return json(body.sha ? 409 : 422, { message: "sha mismatch" });
      if (!state.file && body.sha) return json(409, { message: "no such file" });
      const text = new TextDecoder().decode(Uint8Array.from(atob(body.content), (c) => c.charCodeAt(0)));
      state.file = { sha: `sha${++state.shaN}`, text };
      return json(state.shaN === 1 && !file ? 201 : 200, { content: { sha: state.file.sha, path: PATH } });
    }
    throw new Error(`unexpected ${method}`);
  };
  return state;
}

test("targets syoon291/shiori-data at app/tasks.json", () => {
  assert.equal(REPO, "syoon291/shiori-data");
  assert.equal(PATH, "app/tasks.json");
});

test("every request carries the token only in Authorization header, uncached, with redirect error", async () => {
  const gh = fakeGitHub({ file: { sha: "abc", text: "{}" } });
  await fetchRemote(TOKEN, gh.fetch);
  await pushFile(TOKEN, "{}", "abc", { fetchFn: gh.fetch });
  for (const c of gh.calls) {
    assert.equal(c.init.headers.Authorization, `Bearer ${TOKEN}`);
    assert.equal(c.init.cache, "no-store");
    assert.equal(c.init.redirect, "error");
    assert.ok(!c.url.includes(TOKEN));
    assert.ok(!(c.init.body || "").includes(TOKEN));
  }
  const metaCall = gh.calls.find((c) => c.method === "GET" && c.url === FILE);
  assert.equal(metaCall.init.headers.Accept, "application/vnd.github.object+json");
});

test("remoteSha and fetchRemote handle missing and existing files", async () => {
  assert.equal(await remoteSha(TOKEN, fakeGitHub().fetch), null);
  assert.equal(await remoteSha(TOKEN, fakeGitHub({ file: { sha: "s1", text: "{}" } }).fetch), "s1");
  assert.equal(await fetchRemote(TOKEN, fakeGitHub().fetch), null);
  assert.deepEqual(
    await fetchRemote(TOKEN, fakeGitHub({ file: { sha: "s1", text: '{"app":"shiori"}' } }).fetch),
    { sha: "s1", text: '{"app":"shiori"}' }
  );
});

test("pushFile creates, updates, and retries conflicts cleanly", async () => {
  const gh = fakeGitHub();
  const s1 = await pushFile(TOKEN, '{"n":1}', null, { fetchFn: gh.fetch, message: "shiori test" });
  assert.equal(gh.file.text, '{"n":1}');
  const s2 = await pushFile(TOKEN, '{"n":2}', s1, { fetchFn: gh.fetch });
  assert.notEqual(s2, s1);

  const raced = fakeGitHub({ file: { sha: "newer", text: "{}" } });
  const sha = await pushFile(TOKEN, '{"mine":true}', "stale", { fetchFn: raced.fetch });
  assert.equal(raced.file.sha, sha);
  assert.deepEqual(raced.calls.map((c) => c.method), ["PUT", "GET", "PUT"]);
});

test("errors never leak the token and checkAccess enforces write permission", async () => {
  for (const [s, re] of [[401, /did not accept the token/], [403, /Contents read and write/], [500, /could not/]]) {
    const gh = fakeGitHub({ status: { GET: [s] } });
    await assert.rejects(remoteSha(TOKEN, gh.fetch), (e) => re.test(e.message) && !e.message.includes(TOKEN));
  }
  await assert.rejects(checkAccess(TOKEN, fakeGitHub({ repo: { private: true, permissions: { push: false } } }).fetch), /not write/);
  assert.deepEqual(await checkAccess(TOKEN, fakeGitHub().fetch), { private: true });
});

test("mergeSync re-merges on concurrent conflict instead of overwriting", async () => {
  const gh = fakeGitHub({ file: { sha: "v1", text: "A" } });
  let raced = false;
  const fetchFn = async (url, init = {}) => {
    if (init.method === "PUT" && !raced) { raced = true; gh.file = { sha: "v2", text: "A+agent" }; }
    return gh.fetch(url, init);
  };
  const built = [];
  const out = await mergeSync(TOKEN, (remote) => { built.push(remote.text); return `${remote.text}+phone`; }, { fetchFn });
  assert.deepEqual(built, ["A", "A+agent"]);
  assert.equal(gh.file.text, "A+agent+phone");
  assert.equal(out.remote.sha, "v2");
});

test("phone and Mac agent syncing in turn preserve edits and deletes", async () => {
  const names = Object.keys(KEY_PATHS);
  const gh = fakeGitHub();
  const at = (h) => `2026-03-01T0${h}:00:00.000Z`;
  const sync = async (local) => {
    let merged = local;
    await mergeSync(TOKEN, (remote) => {
      merged = remote ? mergeStores(local, parseBackup(remote.text, names, KEY_PATHS).backup.stores, KEY_PATHS) : local;
      return JSON.stringify(buildBackup(merged));
    }, { fetchFn: gh.fetch });
    return merged;
  };

  let phone = await sync({
    tasks: [{ id: "t_1", title: "Build CLI", status: "queued", editedAt: at(1) }],
    projects: [{ id: "app", name: "App", updatedAt: at(1) }],
    deleted: [],
  });
  let mac = await sync({
    tasks: [{ id: "t_1", title: "Build CLI", status: "done", agentNote: "Done", updatedAt: at(2), editedAt: at(2) }],
    projects: [],
    deleted: [],
  });
  assert.equal(mac.tasks[0].status, "done");
  assert.equal(mac.projects[0].id, "app");

  phone = await sync(phone);
  assert.equal(phone.tasks[0].status, "done");
  assert.equal(phone.tasks[0].agentNote, "Done");

  phone = await sync({ ...phone, tasks: [], deleted: [{ id: tombstoneId("tasks", "t_1"), store: "tasks", key: "t_1", at: at(3) }] });
  mac = await sync(mac);
  assert.deepEqual(mac.tasks, []);
});

test("mergeSync refuses to push when repo is public", async () => {
  const gh = fakeGitHub({ repo: { private: false, permissions: { push: true } } });
  await assert.rejects(
    mergeSync(TOKEN, () => "{}", { fetchFn: gh.fetch }),
    (e) => e instanceof SyncError && /not private/i.test(e.message)
  );
  assert.equal(gh.calls.some((c) => c.method === "PUT"), false);
});

test("putOnce treats 422 as conflict only when sha was omitted, and fails fast when sha was sent", async () => {
  const racedCreate = fakeGitHub({ file: { sha: "existing", text: "{}" } });
  const sha = await pushFile(TOKEN, '{"v":2}', null, { fetchFn: racedCreate.fetch });
  assert.equal(sha, racedCreate.file.sha);
  assert.deepEqual(racedCreate.calls.map((c) => c.method), ["PUT", "GET", "PUT"]);

  const refused = fakeGitHub({ file: { sha: "s1", text: "{}" }, status: { PUT: [422] } });
  await assert.rejects(
    pushFile(TOKEN, '{"v":2}', "s1", { fetchFn: refused.fetch }),
    (e) => e instanceof SyncError && e.status === 422
  );
  assert.equal(refused.calls.length, 1);
});

test("non-JSON 200 responses produce SyncError instead of raw SyntaxError", async () => {
  const html200 = async () => new Response("<html>oops</html>", { status: 200 });
  await assert.rejects(checkAccess(TOKEN, html200), (e) => e instanceof SyncError);
  await assert.rejects(remoteSha(TOKEN, html200), (e) => e instanceof SyncError);
  await assert.rejects(pushFile(TOKEN, "{}", "s1", { fetchFn: html200 }), (e) => e instanceof SyncError);
});

test("toBase64, syncDue, and looksLikeToken behave accurately", () => {
  assert.equal(toBase64("栞"), "5qCe");
  const now = new Date("2026-03-01T12:00:00.000Z");
  assert.equal(syncDue(null, now), true);
  assert.equal(syncDue("2026-03-01T11:55:00.000Z", now), false);
  assert.equal(syncDue("2026-03-01T11:40:00.000Z", now), true);
  assert.equal(looksLikeToken(TOKEN), true);
  assert.equal(looksLikeToken("ghp_FAKE000000000000000000000000"), false);
});

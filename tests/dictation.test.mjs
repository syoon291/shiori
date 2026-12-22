import { test } from "node:test";
import assert from "node:assert/strict";
import { handleInboxClick, handleInboxInput, stopVoice } from "../inbox-view.js";

test("dictation appends once and late callbacks cannot replace a correction", async t => {
  let active;
  const input = { name: "title", value: "Keep offline.", closest: () => ({}) };
  globalThis.document = { getElementById: () => input };
  globalThis.SpeechRecognition = class {
    start() { active = this; }
    abort() {}
  };
  t.after(() => {
    stopVoice();
    delete globalThis.document;
    delete globalThis.SpeechRecognition;
  });
  handleInboxInput({ target: input });
  await handleInboxClick("voice-toggle");
  const first = active;
  first.onresult({ results: [[{ transcript: "Add" }]] });
  first.onresult({ results: [[{ transcript: "Add search." }]] });
  assert.equal(input.value, "Keep offline. Add search.");
  input.value = "Only offline search.";
  handleInboxInput({ target: input });
  await handleInboxClick("voice-toggle");
  first.onend();
  first.onresult({ results: [[{ transcript: "late" }]] });
  active.onresult({ results: [[{ transcript: "No login." }]] });
  assert.equal(input.value, "Only offline search. No login.");
});

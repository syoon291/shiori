import test from "node:test";
import assert from "node:assert/strict";
import { createTask, updateTask, inboxTasks, doneTasks, queueTasks, buildBrief, filterTasks } from "../tasks.js";
import { buildBackup } from "../backup.js";
import { KEY_PATHS } from "../db.js";
import { mergeStores } from "../merge.js";
import { parseBackupPayload, formatInboxMarkdown, formatTaskList, applyTaskUpdate } from "../scripts/bridge-lib.mjs";
import { renderTaskRow } from "../task-sheet.js";

const item = createTask({ id: "t_demo1", title: "Return demo prop", status: "reminder" });
for (const status of ["reminder", "checked"]) {
  test(status + " stays searchable but outside agent workflows", () => {
    const tasks = [updateTask(item, { status })];
    assert.equal(tasks[0].status, status);
    assert.deepEqual(filterTasks(tasks, { status }), tasks);
    for (const select of [inboxTasks, doneTasks, queueTasks]) assert.deepEqual(select(tasks), []);
    assert.throws(() => buildBrief(tasks, [], item.id));
    assert.doesNotMatch(formatInboxMarkdown({ tasks }), /Return demo prop/);
    assert.doesNotMatch(formatTaskList(tasks), /Return demo prop/);
    assert.throws(() => applyTaskUpdate({ tasks }, item.id, { status: "queued" }), /reminder/i);
    for (const mode of ["inbox", "saved"]) {
      const row = renderTaskRow(tasks[0], [], { mode });
      assert.doesNotMatch(row, /task-queue|build-brief/);
      assert.match(row, status === "checked" ? /task-uncheck/ : /task-check/);
    }
  });
}

test("a checked reminder survives backup and sync, then reopens only in For me", () => {
  const checked = updateTask(item, { status: "checked" }, new Date(Date.parse(item.updatedAt) + 1000));
  const { stores } = parseBackupPayload(JSON.stringify(buildBackup({
    tasks: [checked], projects: [], meta: [], deleted: [],
  })));
  const { tasks } = mergeStores({ tasks: [item] }, stores, KEY_PATHS);
  assert.deepEqual(tasks, [checked]);
  const reopened = updateTask(tasks[0], { status: "reminder" });
  assert.deepEqual(inboxTasks([reopened]), []);
  assert.deepEqual(inboxTasks([reopened], "newest", true), [reopened]);
});

test("a checked item with a future snooze still offers Undo", () => {
  const checked = updateTask(item, { status: "checked", snoozedUntil: "9999-12-31" });
  assert.match(renderTaskRow(checked, []), /task-uncheck/);
});

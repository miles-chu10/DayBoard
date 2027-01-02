import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const {
  planListSync,
  planPairUpdate,
  pairInLists,
  pairLinkMadeBySync,
  rekeyPairs,
  syncedPair,
  normalizeListSyncState,
  taskKey,
} = await loadTs("main/services/list-sync-plan.ts");

const task = (id, fields = {}) => ({
  id,
  listId: "L",
  listTitle: "Tasks",
  title: `Task ${id}`,
  notes: null,
  due: null,
  completed: false,
  completedAt: null,
  ...fields,
});

const reminder = (id, fields = {}) => ({
  identity: `id-${id}`,
  ref: `ref-${id}`,
  listId: "R",
  listTitle: "Reminders",
  title: `Reminder ${id}`,
  notes: null,
  dueDate: null,
  dueTime: null,
  priority: 0,
  completed: false,
  completedAt: null,
  recurring: false,
  ...fields,
});

const rKey = (item) => `reminder:${item.identity}`;
const link = (a, b, status = "accepted") => {
  const [leftKey, rightKey] = [a, b].sort();
  return { leftKey, rightKey, status };
};
const empty = { pairs: [], retired: [] };
const kinds = (actions) => actions.map((action) => action.kind);

function pairOf(t, r) {
  return syncedPair({ taskKey: taskKey(t), reminderKey: rKey(r) }, t, r);
}

test("new items on either side are copied to the other", () => {
  const actions = planListSync({
    tasks: [task("a")],
    reminders: [reminder("b")],
    state: empty,
    links: [],
  });
  assert.deepEqual(kinds(actions), ["copyToTasks", "copyToReminders"]);
  assert.equal(actions[0].reminder.ref, "ref-b");
  assert.equal(actions[1].task.id, "a");
});

test("an item that already exists on both sides is paired, never duplicated", () => {
  const t = task("a", { title: "Buy  Milk", due: "2026-12-02" });
  const r = reminder("b", { title: "buy milk", dueDate: "2026-12-02", dueTime: "09:00" });
  const actions = planListSync({ tasks: [t], reminders: [r], state: empty, links: [] });
  assert.deepEqual(kinds(actions), ["adopt"]);
});

test("a different due date is not a match, and a dismissed suggestion is not adopted", () => {
  const t = task("a", { title: "Gym", due: "2026-12-02" });
  const r = reminder("b", { title: "Gym", dueDate: "2026-12-03" });
  assert.deepEqual(kinds(planListSync({ tasks: [t], reminders: [r], state: empty, links: [] })), [
    "copyToTasks",
    "copyToReminders",
  ]);
  const same = reminder("c", { title: "Gym", dueDate: "2026-12-02" });
  const dismissed = [link(taskKey(t), rKey(same), "dismissed")];
  assert.deepEqual(
    kinds(planListSync({ tasks: [t], reminders: [same], state: empty, links: dismissed })),
    ["copyToTasks", "copyToReminders"],
  );
});

test("items the user linked in DayBoard are adopted as they are", () => {
  const t = task("a", { title: "Pay rent" });
  const r = reminder("b", { title: "Rent" });
  const actions = planListSync({
    tasks: [t],
    reminders: [r],
    state: empty,
    links: [link(taskKey(t), rKey(r))],
  });
  assert.deepEqual(kinds(actions), ["adopt"]);
  assert.equal(actions[0].userLink, true);
  // A title and date match is sync's own pairing, not the user's.
  const same = planListSync({
    tasks: [task("c", { title: "Gym" })],
    reminders: [reminder("d", { title: "Gym" })],
    state: empty,
    links: [],
  });
  assert.equal(same[0].userLink, undefined);
});

test("items linked to something outside the synced lists are not copied", () => {
  const t = task("a");
  const actions = planListSync({
    tasks: [t],
    reminders: [],
    state: empty,
    links: [link(taskKey(t), "reminder:elsewhere")],
  });
  assert.deepEqual(actions, []);
});

test("automatic matching does not give a manually linked item a second partner", () => {
  const t = task("a", { title: "Gym" });
  const r = reminder("b", { title: "Gym" });
  const actions = planListSync({
    tasks: [t],
    reminders: [r],
    state: empty,
    links: [link(taskKey(t), "reminder:elsewhere")],
    maxCopies: 0,
  });
  assert.deepEqual(actions, []);
});

test("completed and recurring items are never copied, and copies are capped per run", () => {
  const actions = planListSync({
    tasks: [task("done", { completed: true }), task("1"), task("2"), task("3")],
    reminders: [reminder("series", { recurring: true })],
    state: empty,
    links: [],
    maxCopies: 2,
  });
  assert.deepEqual(kinds(actions), ["copyToReminders", "copyToReminders"]);
});

test("finishing an item on one side finishes it on the other, and undoing works too", () => {
  const t = task("a");
  const r = reminder("b");
  const pair = pairOf(t, r);
  const links = [link(pair.taskKey, pair.reminderKey)];
  const done = planListSync({
    tasks: [{ ...t, completed: true }],
    reminders: [r],
    state: { pairs: [pair], retired: [] },
    links,
  });
  assert.deepEqual(kinds(done), ["update"]);
  assert.deepEqual(done[0].reminderWrite, { completed: true });
  assert.deepEqual(done[0].taskWrite, {});

  const finished = syncedPair(pair, { ...t, completed: true }, r, {}, { completed: true });
  const reopened = planPairUpdate(finished, { ...t, completed: true }, r);
  assert.deepEqual(reopened, { taskWrite: { completed: false }, reminderWrite: {} });
});

test("title and date edits copy across; when both sides changed, the reminder wins", () => {
  const t = task("a", { title: "Draft", due: "2026-12-02" });
  const r = reminder("b", { title: "Draft", dueDate: "2026-12-02", dueTime: "13:30" });
  const pair = pairOf(t, r);
  assert.deepEqual(planPairUpdate(pair, { ...t, title: "Final", due: "2026-12-05" }, r), {
    taskWrite: {},
    reminderWrite: { title: "Final", dueDate: "2026-12-05" },
  });
  assert.deepEqual(
    planPairUpdate(pair, { ...t, title: "From Google" }, { ...r, title: "From Mac" }),
    {
      taskWrite: { title: "From Mac" },
      reminderWrite: {},
    },
  );
  // Both changed to the same thing: nothing to write.
  assert.deepEqual(planPairUpdate(pair, { ...t, title: "Same" }, { ...r, title: "Same" }), {
    taskWrite: {},
    reminderWrite: {},
  });
  assert.equal(planPairUpdate(pair, t, r), null);
});

test("renaming and re-dating an item as it is finished copies all three changes", () => {
  const t = task("a", { title: "Old", due: "2026-12-11" });
  const r = reminder("b", { title: "Old", dueDate: "2026-12-11", dueTime: "09:00" });
  const pair = pairOf(t, r);
  assert.deepEqual(
    planPairUpdate(pair, t, { ...r, completed: true, title: "New", dueDate: "2026-12-14" }),
    { taskWrite: { completed: true, title: "New", due: "2026-12-14" }, reminderWrite: {} },
  );
  assert.deepEqual(
    planPairUpdate(pair, { ...t, completed: true, title: "New", due: "2026-12-13" }, r),
    { taskWrite: {}, reminderWrite: { completed: true, title: "New", dueDate: "2026-12-13" } },
  );
});

test("an edit made while both sides are finished still copies", () => {
  const t = task("a", { title: "Old", completed: true });
  const r = reminder("b", { title: "Old", completed: true });
  const pair = pairOf(t, r);
  assert.deepEqual(planPairUpdate(pair, t, { ...r, title: "New" }), {
    taskWrite: { title: "New" },
    reminderWrite: {},
  });
});

test("a pair belongs to the chosen lists only when both of its items do", () => {
  const lists = { taskListId: "L", reminderListId: "R" };
  const apple = (calendar) => `reminder:${JSON.stringify([calendar, "x-1"])}`;
  assert.equal(pairInLists({ taskKey: "task:L:a", reminderKey: apple("R") }, lists), true);
  assert.equal(pairInLists({ taskKey: "task:Old:a", reminderKey: apple("R") }, lists), false);
  assert.equal(pairInLists({ taskKey: "task:L:a", reminderKey: apple("Old") }, lists), false);
  // A ref-form key names no list; keep the pair.
  assert.equal(pairInLists({ taskKey: "task:L:a", reminderKey: "reminder:ref-1" }, lists), true);
  // A list ID that is a prefix of another is not a match.
  assert.equal(pairInLists({ taskKey: "task:Lx:a", reminderKey: apple("R") }, lists), false);
});

test("only a link sync made is removed with its pair", () => {
  const made = pairOf(task("a", { title: "Call  bank ", due: "2026-12-11" }), {
    ...reminder("a", { title: "call bank", dueDate: "2026-12-11" }),
  });
  assert.equal(pairLinkMadeBySync(made), true);
  assert.equal(pairLinkMadeBySync({ ...made, userLink: true }), false);
  // Sync only pairs items with the same title and date and keeps them the same, so a pair
  // saved before userLink existed whose sides differ came from a link the user made.
  const renamed = pairOf(task("b", { title: "Rent is due" }), reminder("b", { title: "Pay rent" }));
  assert.equal(pairLinkMadeBySync(renamed), false);
  const redated = pairOf(
    task("c", { title: "Same", due: "2026-12-11" }),
    reminder("c", { title: "Same", dueDate: "2026-12-12" }),
  );
  assert.equal(pairLinkMadeBySync(redated), false);
});

test("a pair whose partner was deleted is left alone and never copied again", () => {
  const t = task("a");
  const r = reminder("b");
  const pair = pairOf(t, r);
  const actions = planListSync({
    tasks: [t],
    reminders: [],
    state: { pairs: [pair], retired: [] },
    links: [link(pair.taskKey, pair.reminderKey)],
  });
  assert.deepEqual(actions, []);
});

test("unlinking a pair in DayBoard stops syncing it and its items are not copied again", () => {
  const t = task("a");
  const r = reminder("b");
  const pair = pairOf(t, r);
  const actions = planListSync({
    tasks: [t],
    reminders: [r],
    state: { pairs: [pair], retired: [] },
    links: [],
  });
  assert.deepEqual(kinds(actions), ["retire"]);
  const after = planListSync({
    tasks: [t],
    reminders: [r],
    state: { pairs: [], retired: [pair.taskKey, pair.reminderKey] },
    links: [],
  });
  assert.deepEqual(after, []);
});

test("pairs follow a reminder from its transport ref to its stable identity", () => {
  const r = reminder("b");
  const state = {
    pairs: [{ ...pairOf(task("a"), r), reminderKey: `reminder:${r.ref}` }],
    retired: [],
  };
  assert.equal(rekeyPairs(state, [r]), true);
  assert.equal(state.pairs[0].reminderKey, rKey(r));
  assert.equal(rekeyPairs(state, [r]), false);
});

test("stored state is validated", () => {
  assert.deepEqual(normalizeListSyncState(null), { pairs: [], retired: [] });
  const good = pairOf(task("a"), reminder("b"));
  const mine = { ...pairOf(task("c"), reminder("d")), userLink: true };
  const state = normalizeListSyncState({
    pairs: [good, { taskKey: 1 }, { ...good, task: null }, mine, { ...good, userLink: "yes" }],
    retired: ["x", 2],
  });
  assert.deepEqual(state, { pairs: [good, mine, good], retired: ["x"] });
});

// ── The engine, with every provider and store stubbed ──────────────────────

const world = {
  settings: { listSync: { enabled: true, taskListId: "L", reminderListId: "R" } },
  tasks: [],
  reminders: [],
  links: [],
  syncState: { pairs: [], retired: [] },
  googleReminders: [],
  calls: [],
  nextId: 1,
};
globalThis.__listSync = world;

const stubs = {
  "../platform/index.js": `
    const handlers = new Map();
    export const ipcMain = { handle: (c, f) => handlers.set(c, f), broadcast: (c, p) => { globalThis.__listSync.onBroadcast?.(c, p); globalThis.__listSync.calls.push(["broadcast", c]); } };
    export const logger = { warn: () => {}, info: () => {}, error: () => {} };
    globalThis.__listSync.handlers = handlers;`,
  "../services/agenda-store.js": `
    const w = () => globalThis.__listSync;
    export const getAgendaState = async () => ({ focusKeys: [], duplicateLinks: w().links.map(l => ({...l})), scheduledBlocks: [] });
    export const setAgendaDuplicateLink = async (scope, link) => {
      if (w().beforeLink) await w().beforeLink();
      const [leftKey, rightKey] = [link.leftKey, link.rightKey].sort();
      w().links.push({ leftKey, rightKey, status: link.status });
      w().calls.push(["link", leftKey, rightKey]);
    };
    export const removeAgendaDuplicateLink = async (scope, a, b) => {
      const [leftKey, rightKey] = [a, b].sort();
      w().links = w().links.filter((l) => l.leftKey !== leftKey || l.rightKey !== rightKey);
      w().calls.push(["unlink", leftKey, rightKey]);
    };`,
  "../services/apple-reminders.js": `
    const w = () => globalThis.__listSync;
    export const getRemindersAccess = async () => "full-access";
    export const getReminderInList = async (ref, listId, identity) => {
      const item = w().reminders.find(r => r.ref === ref && r.listId === listId && r.identity === identity);
      if (!item) throw new Error("Missing reminder");
      return {...item};
    };
    export const listReminderLists = async () => [{ id: "R", title: "Reminders" }];
    export const listRemindersInList = async (listId, since) => {
      if (w().readReminders) return w().readReminders(listId, since);
      return {
        items: w().reminders.filter(r => r.listId === listId).map(r => ({...r})),
        complete: w().remindersComplete,
      };
    };
    export const createReminderItem = async (input) => {
      const id = "new" + w().nextId++;
      const item = { identity: "id-" + id, ref: "ref-" + id, listId: input.listId, listTitle: "Reminders", title: input.title, notes: input.notes ?? null, dueDate: input.dueDate ?? null, dueTime: null, priority: 0, completed: false, completedAt: null, recurring: false };
      w().reminders.push(item);
      w().calls.push(["createReminder", input]);
      if (input.googleData) w().googleReminders.push(item.ref);
      return {...item};
    };
    export const setReminderCompleted = async (ref, completed) => {
      const item = w().reminders.find(r => r.ref === ref);
      item.completed = completed;
      w().calls.push(["completeReminder", ref, completed]);
      return {...item};
    };
    export const updateReminder = async (input) => {
      if (w().beforeUpdateReminder) await w().beforeUpdateReminder();
      const item = w().reminders.find(r => r.ref === input.ref);
      item.title = input.title;
      if (input.dueChanged) { item.dueDate = input.dueDate ?? null; item.dueTime = input.dueTime ?? null; }
      w().calls.push(["updateReminder", input]);
      return {...item};
    };`,
  "../services/demo-data.js": `export const isDemoMode = () => false;`,
  "../services/google-api.js": `
    const w = () => globalThis.__listSync;
    export class GoogleApiError extends Error { constructor(status, message) { super(message); this.status = status; } get rateLimited() { return false; } }
    export const listTasksInList = async (listId, since) => {
      if (w().beforeListTasks) await w().beforeListTasks();
      if (w().readTasks) return w().readTasks(listId, since);
      const items = w().tasks.filter(t => t.listId === listId).map(t => ({...t}));
      return { items, complete: w().tasksComplete, openCount: items.filter(t => !t.completed).length };
    };
    export const getTaskInList = async (listId, id) => {
      const item = w().tasks.find(t => t.id === id && t.listId === listId);
      if (!item) throw new Error("Missing task");
      return {...item};
    };
    export const createTask = async (input) => {
      const id = "g" + w().nextId++;
      w().tasks.push({ id, listId: input.listId, listTitle: "Tasks", title: input.title, notes: input.notes ?? null, due: input.due ?? null, completed: false, completedAt: null });
      w().calls.push(["createTask", input]);
      return { listId: input.listId, taskId: id };
    };
    export const setTaskCompleted = async (listId, taskId, completed) => {
      w().tasks.find(t => t.id === taskId).completed = completed;
      w().calls.push(["completeTask", taskId, completed]);
    };
    export const updateTask = async (input) => {
      const item = w().tasks.find(t => t.id === input.taskId);
      Object.assign(item, { title: input.title, due: input.due });
      w().calls.push(["updateTask", input]);
      w().afterUpdateTask?.();
      return {...item};
    };`,
  "../services/google-auth.js": `
    export class GoogleAuthError extends Error {}
    export const getGoogleStatus = async () => ({ connected: true, email: "me@example.com" });`,
  "../services/list-sync-store.js": `
    const w = () => globalThis.__listSync;
    export const readListSyncState = async () => structuredClone(w().syncState);
    export const updateListSyncState = async (scope, change, ids = []) => { const next = structuredClone(w().syncState); change(next); w().syncState = next; w().googleReminders.push(...ids); return structuredClone(next); };
    export const addGoogleReminders = async (ids) => {
      if (w().markFails) throw new Error("disk full");
      w().googleReminders.push(...ids);
    };`,
  "../services/pending-writes.js": `export const trackPendingWrite = (op) => Promise.resolve().then(op);`,
  "../services/settings-store.js": `
    export const getSettings = async () => globalThis.__listSync.settings;
    export const onSettingsChanged = () => () => {};`,
  "./productivity.js": `
    export const onAccountsChanged = () => () => {};
    export const reconcileReminderAgendaState = async () => {};
    export const requireAgendaScope = async () => globalThis.__listSync.scope;`,
};
const stubPlugin = {
  name: "list-sync-stubs",
  setup(build) {
    build.onResolve({ filter: /.*/ }, (args) =>
      stubs[args.path] ? { path: args.path, namespace: "list-sync-stub" } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "list-sync-stub" }, (args) => ({
      contents: stubs[args.path],
      loader: "js",
    }));
  },
};
const engine = await loadTs("main/handlers/list-sync.ts", [stubPlugin]);

const writesOnly = () => world.calls.filter(([kind]) => kind !== "broadcast");

function resetWorld() {
  Object.assign(world, {
    settings: { listSync: { enabled: true, taskListId: "L", reminderListId: "R" } },
    tasks: [],
    reminders: [],
    links: [],
    syncState: { pairs: [], retired: [] },
    googleReminders: [],
    markFails: false,
    calls: [],
    nextId: 1,
    tasksComplete: true,
    remindersComplete: true,
    beforeLink: undefined,
    beforeListTasks: undefined,
    beforeUpdateReminder: undefined,
    afterUpdateTask: undefined,
    readTasks: undefined,
    readReminders: undefined,
    scope: "google:test",
  });
}

test("engine: copies both ways, links each copy, and a second run changes nothing", async () => {
  resetWorld();
  world.tasks.push(task("a", { title: "Call bank", due: "2026-12-03" }));
  world.reminders.push(reminder("b", { title: "Gym", dueDate: "2026-12-02", dueTime: "07:00" }));
  world.reminders.push(reminder("other", { listId: "elsewhere" }));
  const status = await engine.runListSync();
  assert.equal(status.state, "ok");
  assert.equal(status.pairs, 2);
  const writes = world.calls.filter(([kind]) => kind !== "broadcast");
  assert.deepEqual(
    writes.map(([kind]) => kind),
    ["createTask", "link", "createReminder", "link"],
  );
  assert.deepEqual(writes[0][1], {
    title: "Gym",
    notes: undefined,
    due: "2026-12-02",
    listId: "L",
  });
  assert.deepEqual(writes[2][1], {
    title: "Call bank",
    notes: undefined,
    dueDate: "2026-12-03",
    listId: "R",
    googleData: true,
  });
  assert.equal(world.tasks.length, 2);
  assert.equal(world.reminders.length, 3);

  world.calls = [];
  const again = await engine.runListSync();
  assert.equal(again.state, "ok");
  assert.deepEqual(writesOnly(), []);
});

test("engine: an existing Agenda partner outside the selected lists survives repeated sync", async () => {
  resetWorld();
  world.tasks.push(task("a", { title: "Gym", due: "2026-12-02" }));
  world.reminders.push(reminder("b", { title: "Gym", dueDate: "2026-12-02" }));
  const existingLink = link("task:L:a", "reminder:elsewhere");
  world.links.push(existingLink);

  assert.equal((await engine.runListSync()).state, "ok");
  assert.deepEqual(
    world.links.filter((item) => [item.leftKey, item.rightKey].includes("task:L:a")),
    [existingLink],
  );
  assert.ok(world.syncState.pairs.every((pair) => pair.taskKey !== "task:L:a"));
  const afterFirst = structuredClone({
    tasks: world.tasks,
    reminders: world.reminders,
    links: world.links,
    syncState: world.syncState,
  });
  const firstWrites = writesOnly().length;

  assert.equal((await engine.runListSync()).state, "ok");
  assert.deepEqual(
    {
      tasks: world.tasks,
      reminders: world.reminders,
      links: world.links,
      syncState: world.syncState,
    },
    afterFirst,
  );
  assert.deepEqual(writesOnly().slice(firstWrites), []);
});

test("engine: finishing and renaming on one side reaches the other", async () => {
  resetWorld();
  world.tasks.push(task("a", { title: "Draft" }));
  await engine.runListSync();
  const copy = world.reminders[0];
  world.calls = [];

  copy.title = "Final draft";
  await engine.runListSync();
  assert.equal(world.tasks[0].title, "Final draft");
  assert.deepEqual(
    world.calls.filter(([kind]) => kind !== "broadcast").map(([kind]) => kind),
    ["updateTask"],
  );

  world.calls = [];
  world.tasks[0].completed = true;
  await engine.runListSync();
  assert.equal(copy.completed, true);
  assert.deepEqual(
    world.calls.filter(([kind]) => kind !== "broadcast"),
    [["completeReminder", copy.ref, true]],
  );

  world.calls = [];
  await engine.runListSync();
  assert.deepEqual(writesOnly(), []);
});

test("engine: finishing and renaming in the same change reaches the other side, and reopening keeps names equal", async () => {
  resetWorld();
  world.reminders.push(reminder("c", { title: "Sync C", dueDate: "2026-12-11", dueTime: "09:00" }));
  await engine.runListSync();
  const copy = world.tasks[0];
  const original = world.reminders[0];

  Object.assign(original, { title: "Sync C2", dueDate: "2026-12-14", completed: true });
  await engine.runListSync();
  assert.deepEqual(
    { title: copy.title, due: copy.due, completed: copy.completed },
    { title: "Sync C2", due: "2026-12-14", completed: true },
  );

  original.completed = false;
  await engine.runListSync();
  assert.deepEqual(
    { title: copy.title, due: copy.due, completed: copy.completed },
    { title: "Sync C2", due: "2026-12-14", completed: false },
  );
  world.calls = [];
  await engine.runListSync();
  assert.deepEqual(writesOnly(), []);
});

test("engine: after switching the Google Tasks list, items synced with the old list copy to the new one", async () => {
  resetWorld();
  world.reminders.push(reminder("a", { title: "Sync A" }));
  world.reminders.push(reminder("b", { title: "Kept link" }));
  world.reminders.push(reminder("c", { title: "Pay rent" }));
  world.tasks.push(task("t", { title: "Sync A", listId: "Gone" }));
  world.tasks.push(task("u", { title: "Mine", listId: "Gone" }));
  world.tasks.push(task("v", { title: "Rent is due", listId: "Gone" }));
  // A pair and link sync made with the old list, one from a link the user made, and one
  // DayBoard 1.3.20 or 1.3.21 adopted from the user's link before pairs recorded that.
  const synced = pairOf(world.tasks[0], world.reminders[0]);
  const userMade = { ...pairOf(world.tasks[1], world.reminders[1]), userLink: true };
  const olderUserMade = pairOf(world.tasks[2], world.reminders[2]);
  world.syncState = { pairs: [synced, userMade, olderUserMade], retired: [] };
  world.links.push(
    link(synced.taskKey, synced.reminderKey),
    link(userMade.taskKey, userMade.reminderKey),
    link(olderUserMade.taskKey, olderUserMade.reminderKey),
  );
  world.settings = { listSync: { enabled: true, taskListId: "New", reminderListId: "R" } };

  const status = await engine.runListSync();
  assert.equal(status.state, "ok");
  assert.deepEqual(
    world.tasks.filter((item) => item.listId === "New").map((item) => item.title),
    ["Sync A"],
  );
  // The user's own links stay, so those reminders still count as linked and are not copied.
  assert.deepEqual(
    world.links.filter(
      (item) => item.leftKey === synced.taskKey || item.rightKey === synced.taskKey,
    ),
    [],
  );
  for (const kept of [userMade, olderUserMade])
    assert.ok(world.links.some((item) => [item.leftKey, item.rightKey].includes(kept.taskKey)));
  assert.equal(status.pairs, 1);
  assert.ok(world.syncState.pairs.every((pair) => pair.taskKey.startsWith("task:New:")));

  world.calls = [];
  assert.equal((await engine.runListSync()).pairs, 1);
  assert.deepEqual(writesOnly(), []);
});

test("engine: after switching the Reminders list, tasks synced with the old list copy to the new one", async () => {
  resetWorld();
  const old = reminder("a", {
    identity: JSON.stringify(["OldList", "x-a"]),
    listId: "OldList",
    title: "Call bank",
  });
  world.reminders.push(old);
  world.tasks.push(task("t", { title: "Call bank" }));
  const pair = pairOf(world.tasks[0], old);
  world.syncState = { pairs: [pair], retired: [] };
  world.links.push(link(pair.taskKey, pair.reminderKey));

  const status = await engine.runListSync();
  assert.equal(status.state, "ok");
  assert.deepEqual(
    world.reminders.filter((item) => item.listId === "R").map((item) => item.title),
    ["Call bank"],
  );
  assert.equal(status.pairs, 1);
});

test("engine: stays off until turned on and asks for both lists", async () => {
  resetWorld();
  world.settings = { listSync: { enabled: false, taskListId: "L", reminderListId: "R" } };
  world.tasks.push(task("a"));
  assert.equal((await engine.runListSync()).state, "off");
  world.settings = { listSync: { enabled: true, taskListId: "", reminderListId: "R" } };
  assert.equal((await engine.runListSync()).state, "needs-setup");
  assert.deepEqual(
    world.calls.filter(([kind]) => kind !== "broadcast"),
    [],
  );
});

test("engine: a failed write is reported and retried next run without duplicates", async () => {
  resetWorld();
  world.reminders.push(reminder("b", { title: "Gym" }));
  const realPush = world.calls.push.bind(world.calls);
  let fail = true;
  // The stub records createTask after adding the task; refuse the first one instead.
  world.calls.push = (entry) => {
    if (fail && entry[0] === "createTask") {
      fail = false;
      world.tasks.pop();
      throw new Error("Google refused");
    }
    return realPush(entry);
  };
  const first = await engine.runListSync();
  assert.equal(first.state, "error");
  assert.match(first.message, /Google refused/);
  assert.equal(world.tasks.length, 0);
  const second = await engine.runListSync();
  assert.equal(second.state, "ok");
  assert.equal(world.tasks.length, 1);
  assert.equal(world.syncState.pairs.length, 1);
});

test("engine: truncation on either provider prevents new copies", async () => {
  for (const provider of ["tasksComplete", "remindersComplete"]) {
    resetWorld();
    world[provider] = false;
    world.tasks.push(task("a"));
    world.reminders.push(reminder("b"));
    const status = await engine.runListSync();
    assert.match(status.message, /too long/i);
    assert.deepEqual(writesOnly(), []);
  }
});

test("engine: disabling sync during a source read prevents subsequent writes", async () => {
  resetWorld();
  world.reminders.push(reminder("b"));
  world.beforeListTasks = () => {
    world.settings.listSync = { ...world.settings.listSync, enabled: false };
  };
  assert.equal((await engine.runListSync()).state, "off");
  assert.deepEqual(writesOnly(), []);
});

for (const [name, change, expectedState] of [
  ["disabling sync", { enabled: false }, "off"],
  ["changing the Google Tasks list", { taskListId: "other-tasks" }, "waiting"],
  ["changing the Reminders list", { reminderListId: "other-reminders" }, "waiting"],
]) {
  test(`engine: ${name} while a provider read is paused starts no stale writes`, async () => {
    resetWorld();
    world.tasks.push(task("a"));
    world.reminders.push(reminder("b"));
    const started = Promise.withResolvers();
    const resume = Promise.withResolvers();
    world.beforeListTasks = async () => {
      started.resolve();
      await resume.promise;
    };
    const run = engine.runListSync();
    try {
      await Promise.race([
        started.promise,
        run.then(() => assert.fail("Sync finished before reaching the paused provider read")),
      ]);
      assert.deepEqual(writesOnly(), []);
      world.settings.listSync = { ...world.settings.listSync, ...change };
      resume.resolve();
      const result = await run;
      assert.deepEqual(writesOnly(), []);
      assert.equal(result.state, expectedState);
      assert.deepEqual(world.syncState, { pairs: [], retired: [] });
      assert.equal(world.tasks.length, 1);
      assert.equal(world.reminders.length, 1);
    } finally {
      resume.resolve();
      await run;
    }
  });
}

test("engine: changing Google accounts during a source read discards the old plan", async () => {
  resetWorld();
  world.reminders.push(reminder("b"));
  world.beforeListTasks = () => {
    world.scope = "google:other";
  };
  assert.equal((await engine.runListSync()).state, "waiting");
  assert.deepEqual(writesOnly(), []);
});

test("engine: deleting either member of a synced pair leaves its counterpart alone", async () => {
  for (const side of ["tasks", "reminders"]) {
    resetWorld();
    world.tasks.push(task("a"));
    await engine.runListSync();
    world[side] = [];
    world.calls = [];
    assert.equal((await engine.runListSync()).state, "ok");
    assert.deepEqual(writesOnly(), []);
    assert.equal(world[side === "tasks" ? "reminders" : "tasks"].length, 1);
  }
});

test("engine: retry links the acknowledged copy by ID after an Agenda failure and source edit", async () => {
  resetWorld();
  world.reminders.push(reminder("b"));
  world.beforeLink = () => {
    world.beforeLink = undefined;
    throw new Error("Agenda save failed");
  };
  assert.equal((await engine.runListSync()).state, "error");
  assert.equal(world.tasks.length, 1);
  const copyKey = taskKey(world.tasks[0]);
  world.reminders[0].title = "Edited after copy";

  assert.equal((await engine.runListSync()).state, "ok");
  assert.equal(world.tasks.length, 1);
  assert.equal(world.reminders.length, 1);
  assert.deepEqual(world.links, [link(copyKey, rKey(world.reminders[0]))]);
  assert.equal(world.tasks[0].title, "Edited after copy");
});

test("engine: disabling sync between provider writes stops the remaining write", async () => {
  resetWorld();
  world.reminders.push(reminder("b", { dueDate: "2026-12-02" }));
  await engine.runListSync();
  world.tasks[0].title = "Edited task";
  world.reminders[0].dueDate = "2026-12-03";
  world.afterUpdateTask = () => {
    world.settings.listSync.enabled = false;
  };
  world.calls = [];

  assert.equal((await engine.runListSync()).state, "off");
  assert.deepEqual(
    writesOnly().map(([kind]) => kind),
    ["updateTask"],
  );
  assert.equal(world.tasks[0].due, "2026-12-03");
  assert.notEqual(world.reminders[0].title, "Edited task");

  world.afterUpdateTask = undefined;
  world.settings.listSync.enabled = true;
  world.calls = [];
  assert.equal((await engine.runListSync()).state, "ok");
  assert.deepEqual(
    writesOnly().map(([kind]) => kind),
    ["updateReminder"],
  );
  assert.equal(world.reminders[0].title, "Edited task");
});

test("engine: retry preserves a source date changed after a partially successful update", async () => {
  resetWorld();
  world.reminders.push(reminder("b", { dueDate: "2026-12-02" }));
  await engine.runListSync();
  world.tasks[0].title = "Edited task";
  world.reminders[0].dueDate = "2026-12-03";
  world.beforeUpdateReminder = () => {
    throw new Error("Synthetic Reminders update failure");
  };
  assert.equal((await engine.runListSync()).state, "error");
  assert.equal(world.tasks[0].due, "2026-12-03");

  world.beforeUpdateReminder = undefined;
  world.reminders[0].dueDate = "2026-12-02";
  assert.equal((await engine.runListSync()).state, "ok");
  assert.equal(world.tasks[0].due, "2026-12-02");
  assert.equal(world.reminders[0].dueDate, "2026-12-02");
  assert.equal(world.reminders[0].title, "Edited task");
});

test("engine: a partial update after a retried link does not revive a link the user removes", async () => {
  resetWorld();
  world.reminders.push(reminder("b", { dueDate: "2026-12-02" }));
  world.beforeLink = () => {
    world.beforeLink = undefined;
    throw new Error("Agenda save failed");
  };
  assert.equal((await engine.runListSync()).state, "error");
  assert.equal(world.syncState.pairs[0].pendingLink, true);

  world.tasks[0].title = "Renamed task";
  world.reminders[0].dueDate = "2026-12-03";
  world.beforeUpdateReminder = () => {
    throw new Error("Synthetic Reminders update failure");
  };
  assert.equal((await engine.runListSync()).state, "error");
  assert.equal(world.links.length, 1);
  assert.equal(world.syncState.pairs[0].pendingLink, undefined);

  world.beforeUpdateReminder = undefined;
  world.links = [];
  await engine.runListSync();
  assert.deepEqual(world.links, []);
  assert.notEqual(world.reminders[0].title, "Renamed task");
});

const fakePlatform = {
  name: "list-sync-fake-platform",
  setup(build) {
    build.onResolve({ filter: /platform\/index\.js$/ }, () => ({
      path: "platform",
      namespace: "list-sync-fake-platform",
    }));
    build.onLoad({ filter: /.*/, namespace: "list-sync-fake-platform" }, () => ({
      contents: `
        import { NoReplyError } from "./main/platform/no-reply-error.ts";
        const w = () => globalThis.__listSync;
        // The class this bundle checks for; each bundle has its own.
        w().NoReplyError = NoReplyError;
        export const app = { getPath: () => w().profile };
        export const logger = { warn: () => {} };
        export const systemPreferences = {};
        export const safeStorage = {};
        export const reminders = {
          getCalendars: () => w().native.getCalendars(),
          getReminders: (options) => w().native.getReminders(options),
          createReminder: (input) => w().native.createReminder(input),
          getReminder: (ref) => w().native.getReminder(ref),
          updateReminder: (ref, patch) => w().native.updateReminder(ref, patch),
        };`,
      loader: "js",
      resolveDir: path.resolve(import.meta.dirname, ".."),
    }));
  },
};

test("engine: Google pagination stops copies when an existing match is beyond the fetch cap", async () => {
  resetWorld();
  world.reminders.push(reminder("b", { title: "Existing match", dueDate: "2026-12-02" }));
  const adapter = await loadTs("main/services/google-api.ts", [
    {
      name: "list-sync-google-fixture-auth",
      setup(build) {
        build.onResolve({ filter: /google-auth\.js$/ }, () => ({
          path: "auth",
          namespace: "list-sync-google-fixture-auth",
        }));
        build.onLoad({ filter: /.*/, namespace: "list-sync-google-fixture-auth" }, () => ({
          contents: `export class GoogleAuthError extends Error {}
            export const getGoogleAccessToken = async () => "fixture-token";`,
          loader: "js",
        }));
      },
    },
  ]);
  const destination = [
    ...Array.from({ length: 200 }, (_, index) => ({
      id: `unrelated-${index}`,
      title: `Unrelated ${index}`,
      status: "needsAction",
    })),
    { id: "existing", title: "Existing match", due: "2026-12-02", status: "needsAction" },
  ];
  const requests = [];
  const completedTasks = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input);
    assert.equal(init.method, "GET");
    assert.equal(url.origin, "https://tasks.googleapis.com");
    let body;
    if (url.pathname === "/tasks/v1/users/@me/lists/L") {
      body = { id: "L", title: "Tasks" };
    } else if (url.pathname === "/tasks/v1/lists/L/tasks") {
      requests.push(url);
      if (url.searchParams.get("showCompleted") === "true") {
        body = { items: completedTasks };
      } else {
        const offset = Number(url.searchParams.get("pageToken") ?? 0);
        body = {
          items: destination.slice(offset, offset + 100),
          ...(offset + 100 < destination.length ? { nextPageToken: String(offset + 100) } : {}),
        };
      }
    } else {
      throw new Error(`Unexpected fixture request ${url.pathname}`);
    }
    return new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  };
  world.readTasks = async (...args) => {
    const result = await adapter.listTasksInList(...args);
    assert.equal(result.complete, false);
    assert.equal(result.items.length, 200);
    assert.ok(result.items.every((item) => item.id !== "existing"));
    return result;
  };
  try {
    for (let run = 0; run < 2; run += 1) {
      assert.match((await engine.runListSync()).message, /too long/i);
      assert.deepEqual(writesOnly(), []);
      assert.deepEqual(world.syncState, { pairs: [], retired: [] });
    }
    assert.deepEqual(
      requests
        .filter((url) => url.searchParams.get("showCompleted") === "false")
        .map((url) => url.searchParams.get("pageToken")),
      [null, "100", null, "100"],
    );
    assert.equal(world.reminders.length, 1);

    // A raw open record still uses a slot when the item mapper filters it out.
    resetWorld();
    destination.pop();
    destination[0].title = "";
    const t = task("paired", { completed: true });
    const r = reminder("paired", { completed: true });
    completedTasks.push({ id: t.id, title: t.title, status: "completed" });
    world.tasks.push(t);
    world.reminders.push({ ...r, completed: false });
    world.syncState.pairs.push(pairOf(t, r));
    world.links.push(link(taskKey(t), rKey(r)));
    world.readTasks = async (...args) => {
      const result = await adapter.listTasksInList(...args);
      assert.equal(result.complete, true);
      assert.equal(result.items.filter((item) => !item.completed).length, 199);
      return result;
    };
    const result = await engine.runListSync();
    assert.equal(t.completed, true);
    assert.match(result.message, /reopen.*Google Tasks/i);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("engine: unrelated Reminders lists cannot hide an existing match behind the native cap", async () => {
  resetWorld();
  world.tasks.push(task("a", { title: "Existing match", due: "2026-12-02" }));
  const nativeItem = (id, calendarId, title) => ({
    ref: { value: id },
    externalId: id,
    calendarId,
    title,
    notes: null,
    due: { kind: "date", date: "2026-12-02" },
    priority: 0,
    isCompleted: false,
    completionDate: null,
    recurrenceRules: [],
  });
  const allReminders = [
    ...Array.from({ length: 201 }, (_, index) =>
      nativeItem(`other-${index}`, "elsewhere", `Unrelated ${index}`),
    ),
    nativeItem("existing", "R", "Existing match"),
  ];
  const reads = [];
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Reminders" }],
    getReminders: async (options) => {
      reads.push(options);
      const selected = allReminders.filter(
        (item) =>
          (!options.calendarId || item.calendarId === options.calendarId) &&
          item.isCompleted === options.completed,
      );
      return {
        reminders: selected.slice(0, options.limit),
        truncated: selected.length > options.limit,
      };
    },
  };
  const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
  world.readReminders = service.listRemindersInList;

  assert.equal((await engine.runListSync()).state, "ok");
  assert.deepEqual(world.links, [link("task:L:a", 'reminder:["R","existing"]')]);
  assert.equal(world.syncState.pairs.length, 1);
  assert.equal(world.tasks.length, 1);
  assert.deepEqual(
    writesOnly().filter(([kind]) => kind.startsWith("create")),
    [],
  );
  assert.ok(reads.every((options) => options.calendarId === "R"));
});

test("store: confirmed copies pending an Agenda link survive reload in their own account scope", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-store-"));
  try {
    const store = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    const pair = { ...pairOf(task("a"), reminder("b")), pendingLink: true };
    await store.updateListSyncState("google:one", (state) => state.pairs.push(pair));
    await store.updateListSyncState("google:two", (state) => state.retired.push("task:L:other"));
    const reopened = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    assert.deepEqual(await reopened.readListSyncState("google:one"), {
      pairs: [pair],
      retired: [],
    });
    assert.deepEqual(await reopened.readListSyncState("google:two"), {
      pairs: [],
      retired: ["task:L:other"],
    });
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Reminders adapter returns a successful create even when a follow-up fetch would fail", async () => {
  let wrote = false;
  world.native = {
    getCalendars: async () => {
      assert.equal(wrote, false, "read display metadata before creating the item");
      return [{ id: "R", title: "Test list" }];
    },
    createReminder: async (input) => {
      wrote = true;
      return {
        ref: { value: "new-ref" },
        externalId: "new-external-id",
        calendarId: input.calendarId,
        title: input.title,
        notes: null,
        due: null,
        priority: 0,
        isCompleted: false,
        completionDate: null,
        recurrenceRules: [],
      };
    },
    getReminder: async () => {
      throw new Error("synthetic read-back failure");
    },
  };
  const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
  const item = await service.createReminderItem({ title: "QA item", listId: "R" });
  assert.equal(wrote, true);
  assert.equal(item.ref, "new-ref");
  assert.equal(item.listTitle, "Test list");
});

test("Reminders adapter sends the selected list and completion window before native pagination", async () => {
  const since = new Date("2026-12-01T12:00:00.000Z");
  const reads = [];
  world.native = {
    getCalendars: async () => [],
    getReminders: async (options) => {
      reads.push(options);
      return { reminders: [], truncated: options.completed };
    },
  };
  const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
  assert.deepEqual(await service.listRemindersInList("R", since), { items: [], complete: false });
  assert.deepEqual(reads, [
    { calendarId: "R", completed: false, limit: 200 },
    { calendarId: "R", completed: true, limit: 400, completedSince: since.getTime() },
  ]);
});

test("settings: both fresh and legacy profiles leave list sync off by default", async () => {
  const settings = await loadTs("main/services/settings-store.ts", [fakePlatform]);
  const off = { enabled: false, taskListId: "", reminderListId: "" };
  assert.deepEqual(settings.normalizeSettings({}).listSync, off);
  assert.deepEqual(settings.normalizeSettings({ general: { refreshMinutes: 10 } }).listSync, off);
});

test("an ambiguous title and date match is neither paired nor copied, in either order", () => {
  const alice = task("a", { title: "Call customer", notes: "Alice" });
  const bob = task("b", { title: "Call customer", notes: "Bob" });
  const r = reminder("c", { title: "call customer" });
  for (const tasks of [
    [alice, bob],
    [bob, alice],
  ]) {
    assert.deepEqual(planListSync({ tasks, reminders: [r], state: empty, links: [] }), []);
  }
  const r2 = reminder("d", { title: "Call customer" });
  assert.deepEqual(
    planListSync({ tasks: [alice, bob], reminders: [r2, r], state: empty, links: [] }),
    [],
  );
  const unique = task("e", { title: "Call supplier" });
  const match = reminder("f", { title: "Call supplier" });
  assert.deepEqual(
    kinds(planListSync({ tasks: [alice, unique], reminders: [match], state: empty, links: [] })),
    ["adopt", "copyToReminders"],
  );
});

test("a link whose item is already finished still becomes a pair", () => {
  const t = task("a", { completed: true, completedAt: "2026-12-01T10:00:00Z" });
  const r = reminder("b");
  const actions = planListSync({
    tasks: [t],
    reminders: [r],
    state: empty,
    links: [link(taskKey(t), rKey(r))],
  });
  assert.deepEqual(kinds(actions), ["adopt"]);
  assert.equal(actions[0].task.completed, true);
});

test("copies stop when a destination list would grow past what DayBoard can read", () => {
  const actions = planListSync({
    tasks: [task("a"), task("b")],
    reminders: [reminder("c"), reminder("d")],
    state: empty,
    links: [],
    taskRoom: 1,
    reminderRoom: 0,
  });
  assert.deepEqual(kinds(actions), ["copyToTasks"]);
});

test("engine: a list near the read cap is filled only up to the cap, and later runs still copy", async () => {
  resetWorld();
  for (let i = 0; i < 190; i += 1) world.tasks.push(task(`t${i}`));
  for (let i = 0; i < 30; i += 1) world.reminders.push(reminder(`r${i}`));
  world.readTasks = (listId) => {
    const items = world.tasks.filter((t) => t.listId === listId).map((t) => ({ ...t }));
    const openCount = items.filter((t) => !t.completed).length;
    return { items, complete: openCount <= 200, openCount };
  };
  await engine.runListSync();
  assert.equal(world.tasks.filter((t) => !t.completed).length, 200);
  world.calls = [];
  await engine.runListSync();
  assert.ok(writesOnly().some(([kind]) => kind === "createReminder"));
  assert.equal(world.tasks.filter((t) => !t.completed).length, 200);
});

for (const destination of ["Google Tasks", "Reminders"]) {
  for (const openCount of [198, 199, 200]) {
    test(`engine: reopening into ${destination} with ${openCount} open items respects capacity`, async () => {
      resetWorld();
      const completed = { completed: true, completedAt: new Date().toISOString() };
      const t = task("paired", completed);
      const r = reminder("paired", completed);
      const toTasks = destination === "Google Tasks";
      const target = toTasks ? t : r;
      const source = toTasks ? r : t;
      const items = toTasks ? world.tasks : world.reminders;
      const fill = toTasks ? task : reminder;
      const fillKey = toTasks ? taskKey : rKey;
      world.tasks.push(t);
      world.reminders.push(r);
      world.links.push(link(taskKey(t), rKey(r)));
      for (let i = 0; i < openCount; i += 1) {
        const item = fill(`filler-${i}`);
        items.push(item);
        world.syncState.retired.push(fillKey(item));
      }
      await engine.runListSync();
      const before = structuredClone(world.syncState.pairs);
      const linksBefore = structuredClone(world.links);
      assert.equal(before.length, 1);

      source.completed = false;
      const newItem = toTasks ? reminder("new") : task("new");
      (toTasks ? world.reminders : world.tasks).push(newItem);
      world.calls = [];
      const result = await engine.runListSync();

      assert.equal(items.filter((item) => !item.completed).length, 200);
      assert.equal(source.completed, false);
      assert.equal(target.completed, openCount === 200);
      assert.equal(
        items.some((item) => item.title === newItem.title),
        openCount === 198,
      );
      assert.equal(world.syncState.pairs.length, openCount === 198 ? 2 : 1);

      if (openCount === 200) {
        assert.match(result.message, /reopen/i);
        assert.ok(result.message.includes(destination));
        assert.deepEqual(
          world.syncState.pairs.map(({ deferredReopen: _deferredReopen, ...pair }) => pair),
          before,
        );
        assert.deepEqual(world.links, linksBefore);
        assert.deepEqual(writesOnly(), []);
        const repeated = await engine.runListSync();
        assert.equal(repeated.message, result.message);
        assert.deepEqual(writesOnly(), []);

        items.pop();
        const retried = await engine.runListSync();
        assert.doesNotMatch(retried.message, /reopen/i);
        assert.equal(target.completed, false);
        assert.equal(items.filter((item) => !item.completed).length, 200);
        assert.equal(
          items.some((item) => item.title === newItem.title),
          false,
        );
        assert.deepEqual(world.links, linksBefore);
        assert.equal(world.syncState.pairs.length, 1);
        assert.equal(world.syncState.pairs[0].task.completed, false);
        assert.equal(world.syncState.pairs[0].reminder.completed, false);
      }
    });
  }
}

for (const destination of ["tasks", "reminders"]) {
  test(`engine: deferred reopen into ${destination} survives restart and the completion cutoff`, async (t) => {
    resetWorld();
    const now = Date.UTC(2026, 11, 6);
    t.mock.method(Date, "now", () => now);
    const done = {
      completed: true,
      completedAt: new Date(now - 14 * 86400000 + 60000).toISOString(),
    };
    const taskItem = task("linked", done);
    const reminderItem = reminder("linked", done);
    world.tasks.push(taskItem);
    world.reminders.push(reminderItem);
    world.syncState.pairs.push(pairOf(taskItem, reminderItem));
    world.links.push(link(taskKey(taskItem), rKey(reminderItem)));
    const toTasks = destination === "tasks";
    const source = toTasks ? reminderItem : taskItem;
    const target = toTasks ? taskItem : reminderItem;
    const items = toTasks ? world.tasks : world.reminders;
    const fixture = toTasks ? task : reminder;
    const key = toTasks ? taskKey : rKey;
    for (let i = 0; i < 200; i++) {
      const item = fixture(`filler-${i}`);
      items.push(item);
      world.syncState.retired.push(key(item));
    }
    const page = (all, since) => ({
      items: all
        .filter((item) => !item.completed || Date.parse(item.completedAt) >= since.getTime())
        .map((item) => ({ ...item })),
      complete: true,
      openCount: all.filter((item) => !item.completed).length,
    });
    world.readTasks = (_, since) => page(world.tasks, since);
    world.readReminders = (_, since) => page(world.reminders, since);
    source.completed = false;
    assert.match((await engine.runListSync()).message, /waiting to reopen/);
    world.syncState = normalizeListSyncState(JSON.parse(JSON.stringify(world.syncState)));
    Date.now.mock.mockImplementation(() => now + 120000);
    items.pop();
    const restarted = await loadTs("main/handlers/list-sync.ts", [stubPlugin]);

    const originalLink = world.links.pop();
    assert.equal((await restarted.runListSync()).message, "");
    assert.equal(target.completed, true);
    assert.deepEqual(writesOnly(), []);
    world.links.push(originalLink);

    const listId = target.listId;
    target.listId = "outside";
    assert.match((await restarted.runListSync()).message, /could not find its original pair/);
    assert.deepEqual(writesOnly(), []);
    target.listId = listId;

    source.completed = true;
    source.completedAt = new Date(Date.now()).toISOString();
    assert.equal((await restarted.runListSync()).message, "");
    assert.equal(target.completed, true);
    assert.deepEqual(writesOnly(), []);
    assert.equal(world.syncState.pairs[0].deferredReopen, undefined);

    // Defer once more with the original target visible, then prove the successful retry after expiry.
    Date.now.mock.mockImplementation(() => now);
    items.push(fixture("filler-199"));
    source.completed = false;
    assert.match((await restarted.runListSync()).message, /waiting to reopen/);
    Date.now.mock.mockImplementation(() => now + 120000);
    items.pop();
    assert.equal((await restarted.runListSync()).message, "");
    assert.equal(target.completed, false);
    assert.equal(items.filter((item) => !item.completed).length, 200);
    await restarted.runListSync();
    assert.equal(writesOnly().length, 1);
    assert.equal(world.links.length, 1);
  });
}

test("a planned completion does not create room for an immediate reopen", () => {
  const tClose = task("close");
  const rClose = reminder("close");
  const tReopen = task("reopen", { completed: true });
  const rReopen = reminder("reopen", { completed: true });
  const actions = planListSync({
    tasks: [tClose, tReopen],
    reminders: [
      { ...rClose, completed: true },
      { ...rReopen, completed: false },
    ],
    state: { pairs: [pairOf(tClose, rClose), pairOf(tReopen, rReopen)], retired: [] },
    links: [link(taskKey(tClose), rKey(rClose)), link(taskKey(tReopen), rKey(rReopen))],
    taskRoom: 0,
  });
  assert.deepEqual(
    actions.filter((action) => action.kind === "update").map((action) => action.taskWrite),
    [{ completed: true }],
  );
});

test("engine: title and date writes leave notes alone and keep the reminder's time", async () => {
  resetWorld();
  world.tasks.push(task("a", { title: "Draft", notes: "  indented" }));
  await engine.runListSync();
  const copy = world.reminders[0];
  copy.title = "Final draft";
  world.calls = [];
  await engine.runListSync();
  const [, taskInput] = writesOnly().find(([kind]) => kind === "updateTask");
  assert.equal("notes" in taskInput, false);
  world.tasks[0].due = "2026-12-09";
  world.calls = [];
  await engine.runListSync();
  const [, reminderInput] = writesOnly().find(([kind]) => kind === "updateReminder");
  assert.equal("notes" in reminderInput, false);
  assert.equal(reminderInput.keepDueTime, true);
  assert.equal(reminderInput.dueDate, "2026-12-09");
});

test("Reminders adapter asks the helper to move only the date, and leaves notes", async () => {
  const patches = [];
  const native = (due) => ({
    ref: { value: "ref-1" },
    externalId: "ext-1",
    calendarId: "R",
    title: "Call",
    notes: "  keep",
    due,
    priority: 0,
    isCompleted: false,
    completionDate: null,
    recurrenceRules: [],
  });
  let current;
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Test list" }],
    getReminder: async () => current,
    updateReminder: async (_ref, patch) => {
      patches.push(patch);
      return current;
    },
  };
  const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
  const input = { ref: "ref-1", title: "Call", dueChanged: true, priority: 0, keepDueTime: true };
  for (const due of [
    { kind: "date-time", dateTime: "2026-12-01T09:00:00", timeZone: "America/New_York" },
    { kind: "date-time", dateTime: "2026-12-01T09:30:00", timeZone: null },
    { kind: "date", date: "2026-12-01" },
  ]) {
    current = native(due);
    await service.updateReminder({ ...input, dueDate: "2026-12-09" });
    const patch = patches.at(-1);
    assert.equal(patch.dueDate, "2026-12-09");
    assert.equal("due" in patch, false);
    assert.equal("notes" in patch, false);
    assert.deepEqual(patch.clearFields, []);
  }
  await service.updateReminder({ ...input, dueDate: null });
  assert.deepEqual(patches.at(-1).clearFields, ["due"]);
});

// ── Which reminders hold a Google task's data ──────────────────────────────

const inList = (listId, ...ids) => JSON.stringify([listId, ...ids]);

test("Google data: a reminder is recorded when sync copies a Google task into it or matches it to one", async () => {
  resetWorld();
  world.tasks.push(
    task("a", { title: "Call bank" }),
    task("m", { title: "Same", due: "2026-12-02" }),
  );
  world.reminders.push(
    reminder("mine", { title: "Gym" }),
    reminder("match", { title: "Same", dueDate: "2026-12-02" }),
  );
  assert.equal((await engine.runListSync()).state, "ok");
  const copy = world.reminders.find((item) => item.title === "Call bank");
  const match = world.reminders.find((item) => item.title === "Same");
  const mine = world.reminders.find((item) => item.title === "Gym");
  for (const item of [copy, match]) assert.ok(world.googleReminders.includes(item.ref), item.title);
  // DayBoard copied this one the other way, so it still holds only the user's own text.
  assert.ok(!world.googleReminders.includes(mine.ref));

  // Until the Google side changes it.
  world.calls = [];
  const googleCopy = world.tasks.find((item) => item.title === "Gym");
  googleCopy.title = "Gym with Sam";
  let markedFirst;
  world.beforeUpdateReminder = () => (markedFirst = world.googleReminders.includes(mine.ref));
  assert.equal((await engine.runListSync()).state, "ok");
  assert.equal(mine.title, "Gym with Sam");
  assert.equal(markedFirst, true);
});

test("Google data: windows reload reminders when sync only matches one", async () => {
  resetWorld();
  world.tasks.push(task("m", { title: "Same", due: "2026-12-02" }));
  world.reminders.push(reminder("match", { title: "Same", dueDate: "2026-12-02" }));
  const sources = [];
  world.onBroadcast = (channel, payload) => sources.push([channel, payload?.source]);
  assert.equal((await engine.runListSync()).state, "ok");
  world.onBroadcast = undefined;
  assert.deepEqual(
    writesOnly().map(([kind]) => kind),
    ["link"],
  );
  assert.ok(
    sources.some(([channel, source]) => channel === "data:changed" && source === "reminders"),
  );
});

test("Google data: a change that can't be recorded isn't written to the reminder", async () => {
  resetWorld();
  world.reminders.push(reminder("mine", { title: "Gym" }));
  assert.equal((await engine.runListSync()).state, "ok");
  world.calls = [];
  world.tasks[0].title = "Secret from Google";
  world.markFails = true;
  await engine.runListSync();
  assert.deepEqual(writesOnly(), []);
  assert.equal(world.reminders[0].title, "Gym");
});

test("Google data: a file from an older version counts every pair's reminder, in every account", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-older-"));
  const file = path.join(world.profile, "list-sync.json");
  const pairWith = (reminderKey) => ({ ...pairOf(task("a"), reminder("b")), reminderKey });
  try {
    await writeFile(
      file,
      JSON.stringify({
        version: 1,
        accounts: {
          "google:one": { pairs: [pairWith(`reminder:${inList("R", "ext-1")}`)], retired: [] },
          "google:two": {
            pairs: [pairWith("reminder:ref-2")],
            retired: ["task:L:x", `reminder:${inList("Old", "ext-3")}`],
          },
        },
      }),
    );
    const store = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    assert.deepEqual(await store.readGoogleReminders(), {
      ids: new Set(["ext-1", "ref-2", "ext-3"]),
      lostAt: null,
    });

    // Dropping the pairs doesn't forget what was copied.
    await store.updateListSyncState("google:one", (state) => void (state.pairs = []), ["new"]);
    await store.updateListSyncState("google:two", (state) => void (state.retired = []));
    const reopened = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    assert.deepEqual(
      [...(await reopened.readGoogleReminders()).ids],
      ["ext-1", "ref-2", "ext-3", "new"],
    );
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Google data: the Reminders adapter marks recorded reminders by either ID and follows a changed one", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-adapter-"));
  const native = (ref, externalId, calendarId = "R") => ({
    ref: { value: ref },
    externalId,
    calendarId,
    title: ref,
    notes: null,
    due: null,
    priority: 0,
    isCompleted: false,
    completionDate: null,
    recurrenceRules: [],
  });
  const open = [
    native("ref-1", "ext-1", "moved"),
    native("ref-2", "ext-2"),
    native("own", "ext-own"),
  ];
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Reminders" }],
    getReminders: async () => ({ reminders: open, truncated: false }),
    updateReminder: async (ref) => native(`${ref.value}-again`, null),
  };
  try {
    const store = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    await store.addGoogleReminders(["ext-1", "ref-2"]);
    const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
    const marks = async () =>
      Object.fromEntries((await service.listReminders()).map((i) => [i.title, i.googleData]));
    assert.deepEqual(await marks(), { "ref-1": true, "ref-2": true, own: undefined });

    // Plan asks about one reminder before it puts it on a calendar.
    world.native.getReminder = async ({ value }) => open.find((item) => item.ref.value === value);
    assert.deepEqual(await service.getReminder("ref-1"), { googleData: true });
    assert.deepEqual(await service.getReminder("own"), { googleData: false });

    assert.equal((await service.setReminderCompleted("ref-1", true)).googleData, true);
    assert.equal((await service.setReminderCompleted("own", true)).googleData, undefined);
    const reopened = await loadTs("main/services/list-sync-store.ts", [fakePlatform]);
    const { ids } = await reopened.readGoogleReminders();
    for (const id of ["ref-1", "ext-2", "ref-1-again"]) assert.ok(ids.has(id), id);
    assert.ok(!ids.has("own") && !ids.has("own-again"));
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

const nativeReminder = (ref, more = {}) => ({
  ref: { value: ref },
  externalId: null,
  calendarId: "R",
  title: ref,
  notes: null,
  due: null,
  priority: 0,
  isCompleted: false,
  completionDate: null,
  creationDate: null,
  recurrenceRules: [],
  ...more,
});

for (const [name, content] of [
  ["cut short", '{"version":1,"accounts":{"google:one":{"pairs":[{"task'],
  ["emptied", ""],
  ["not an object", "[]"],
  ["missing its accounts", "{}"],
  ["holding a wrong list", '{"version":1,"accounts":{},"googleReminders":{}}'],
  ["holding a wrong ID", '{"version":1,"accounts":{},"googleReminders":["a",1]}'],
  ["holding wrong pairs", '{"version":1,"accounts":{"google:one":{"pairs":{}}}}'],
])
  test(`Google data: reminders made before a record was ${name} count, newer ones don't`, async () => {
    world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-damaged-"));
    const older = nativeReminder("older", { creationDate: "2026-01-01T00:00:00.000Z" });
    const undated = nativeReminder("undated");
    const newer = nativeReminder("newer", {
      creationDate: new Date(Date.now() + 60_000).toISOString(),
    });
    world.native = {
      getCalendars: async () => [{ id: "R", title: "Reminders" }],
      getReminders: async () => ({ reminders: [older, undated, newer], truncated: false }),
    };
    try {
      await writeFile(path.join(world.profile, "list-sync.json"), content);
      // The second load is the next launch, when the file has been repaired.
      const lostAt = [];
      for (let launch = 0; launch < 2; launch++) {
        const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
        assert.deepEqual(
          (await service.listReminders()).map((item) => [item.title, item.googleData]),
          [
            ["older", true],
            ["undated", true],
            ["newer", undefined],
          ],
        );
        const saved = await readFile(path.join(world.profile, "list-sync.json"), "utf8");
        lostAt.push(JSON.parse(saved).googleRemindersLostAt);
      }
      assert.ok(lostAt[0] > 0);
      assert.equal(lostAt[1], lostAt[0]);
    } finally {
      await rm(world.profile, { recursive: true, force: true });
    }
  });

test("Google data: a sync run that saves first keeps the time a damaged record was lost", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-lost-"));
  const open = () => loadTs("main/services/list-sync-store.ts", [fakePlatform]);
  try {
    await writeFile(path.join(world.profile, "list-sync.json"), "{");
    const before = Date.now();
    const store = await open();
    await store.updateListSyncState("google:one", () => {});
    const { lostAt } = await store.readGoogleReminders();
    assert.ok(lostAt >= before);
    await store.updateListSyncState("google:one", () => {});
    assert.equal((await (await open()).readGoogleReminders()).lostAt, lostAt);
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Google data: a sync run's save includes reminders that couldn't be recorded before", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-unsaved-"));
  const file = path.join(world.profile, "list-sync.json");
  const open = () => loadTs("main/services/list-sync-store.ts", [fakePlatform]);
  try {
    const store = await open();
    await store.readGoogleReminders();
    await mkdir(file);
    await assert.rejects(store.addGoogleReminders(["unsaved"]));
    await rm(file, { recursive: true });
    await store.updateListSyncState("google:one", () => {});
    assert.ok((await (await open()).readGoogleReminders()).ids.has("unsaved"));

    // Without another save, a normal quit writes it.
    await rm(file);
    await mkdir(file);
    await assert.rejects(store.addGoogleReminders(["at quit"]));
    await rm(file, { recursive: true });
    await store.drainListSyncStore();
    assert.ok((await (await open()).readGoogleReminders()).ids.has("at quit"));
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Google data: a new reminder is recorded by both IDs, and counts even if that can't be saved", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-create-"));
  const made = [];
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Reminders" }],
    getReminders: async () => ({ reminders: made, truncated: false }),
    createReminder: async ({ title }) => {
      const item = nativeReminder(`ref-${title}`, { externalId: `ext-${title}`, title });
      made.push(item);
      return item;
    },
  };
  const file = path.join(world.profile, "list-sync.json");
  try {
    const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
    await service.createReminder({ title: "own" });
    await service.createReminder({ title: "google", googleData: true });
    assert.deepEqual(JSON.parse(await readFile(file, "utf8")).googleReminders, [
      "ref-google",
      "ext-google",
    ]);

    // A folder in the file's place makes the save fail.
    await rm(file);
    await mkdir(file);
    await service.createReminderItem({ title: "unsaved", googleData: true });
    const marks = async () =>
      (await service.listReminders()).map((item) => [item.title, item.googleData]);
    const expected = [
      ["own", undefined],
      ["google", true],
      ["unsaved", true],
    ];
    assert.deepEqual(await marks(), expected);

    // The next save that works includes it.
    await rm(file, { recursive: true });
    await service.createReminder({ title: "later", googleData: true });
    const saved = JSON.parse(await readFile(file, "utf8")).googleReminders;
    for (const id of ["ref-unsaved", "ext-unsaved", "ext-later"]) assert.ok(saved.includes(id), id);
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Google data: a new reminder whose save was never confirmed counts by its title", async () => {
  world.profile = await mkdtemp(path.join(tmpdir(), "dayboard-list-sync-unconfirmed-"));
  const made = [];
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Reminders" }],
    getReminders: async () => ({ reminders: made, truncated: false }),
    createReminder: async ({ title }) => {
      if (title === "refused") throw new Error("this list can't be changed");
      made.push(nativeReminder(`ref-${title}`, { title }));
      throw new world.NoReplyError(new Error("the reply was lost"));
    },
  };
  try {
    const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
    await assert.rejects(service.createReminder({ title: "own" }), /reply was lost/);
    await assert.rejects(
      service.createReminder({ title: "google", googleData: true }),
      /reply was lost/,
    );
    const marks = async () => {
      const reopened = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
      return (await reopened.listReminders()).map((item) => item.googleData);
    };
    assert.deepEqual(await marks(), [undefined, true]);
    // A refused add saved nothing, so the user's own reminder with that title stays ordinary.
    await assert.rejects(
      service.createReminder({ title: "refused", googleData: true }),
      /can't be changed/,
    );
    made.push(nativeReminder("ref-refused", { title: "refused" }));
    assert.deepEqual(await marks(), [undefined, true, undefined]);
    made.pop();
    // Once seen it is known by its ID, so a new title doesn't unmark it.
    made[1].title = "renamed";
    assert.deepEqual(await marks(), [undefined, true]);
  } finally {
    await rm(world.profile, { recursive: true, force: true });
  }
});

test("Google data: every reminder counts while the record can't be read", async () => {
  world.profile = undefined;
  world.native = {
    getCalendars: async () => [{ id: "R", title: "Reminders" }],
    getReminders: async () => ({
      reminders: [
        {
          ref: { value: "own" },
          externalId: null,
          calendarId: "R",
          title: "Own",
          notes: null,
          due: null,
          priority: 0,
          isCompleted: false,
          completionDate: null,
          recurrenceRules: [],
        },
      ],
      truncated: false,
    }),
  };
  const service = await loadTs("main/services/apple-reminders.ts", [fakePlatform]);
  assert.equal((await service.listReminders())[0].googleData, true);
});

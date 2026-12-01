import assert from "node:assert/strict";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const { planListSync, planPairUpdate, rekeyPairs, syncedPair, normalizeListSyncState, taskKey } =
  await loadTs("main/services/list-sync-plan.ts");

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

test("a finished pair's title and date are left alone", () => {
  const t = task("a", { title: "Old" });
  const r = reminder("b", { title: "Old" });
  const pair = pairOf(t, r);
  assert.deepEqual(planPairUpdate(pair, { ...t, completed: true, title: "New" }, r), {
    taskWrite: {},
    reminderWrite: { completed: true },
  });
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
  const state = normalizeListSyncState({
    pairs: [good, { taskKey: 1 }, { ...good, task: null }],
    retired: ["x", 2],
  });
  assert.deepEqual(state, { pairs: [good], retired: ["x"] });
});

// ── The engine, with every provider and store stubbed ──────────────────────

const world = {
  settings: { listSync: { enabled: true, taskListId: "L", reminderListId: "R" } },
  tasks: [],
  reminders: [],
  links: [],
  syncState: { pairs: [], retired: [] },
  calls: [],
  nextId: 1,
};
globalThis.__listSync = world;

const stubs = {
  "../platform/index.js": `
    const handlers = new Map();
    export const ipcMain = { handle: (c, f) => handlers.set(c, f), broadcast: (c, p) => globalThis.__listSync.calls.push(["broadcast", c]) };
    export const logger = { warn: () => {}, info: () => {}, error: () => {} };
    globalThis.__listSync.handlers = handlers;`,
  "../services/agenda-store.js": `
    const w = () => globalThis.__listSync;
    export const getAgendaState = async () => ({ focusKeys: [], duplicateLinks: w().links.map(l => ({...l})), scheduledBlocks: [] });
    export const setAgendaDuplicateLink = async (scope, link) => {
      const [leftKey, rightKey] = [link.leftKey, link.rightKey].sort();
      w().links.push({ leftKey, rightKey, status: link.status });
      w().calls.push(["link", leftKey, rightKey]);
    };`,
  "../services/apple-reminders.js": `
    const w = () => globalThis.__listSync;
    export const getRemindersAccess = async () => "full-access";
    export const listReminderLists = async () => [{ id: "R", title: "Reminders" }];
    export const listReminders = async () => w().reminders.filter(r => !r.completed).map(r => ({...r}));
    export const listCompletedReminders = async () => w().reminders.filter(r => r.completed).map(r => ({...r}));
    export const createReminderItem = async (input) => {
      const id = "new" + w().nextId++;
      const item = { identity: "id-" + id, ref: "ref-" + id, listId: input.listId, listTitle: "Reminders", title: input.title, notes: input.notes ?? null, dueDate: input.dueDate ?? null, dueTime: null, priority: 0, completed: false, completedAt: null, recurring: false };
      w().reminders.push(item);
      w().calls.push(["createReminder", input]);
      return {...item};
    };
    export const setReminderCompleted = async (ref, completed) => {
      const item = w().reminders.find(r => r.ref === ref);
      item.completed = completed;
      w().calls.push(["completeReminder", ref, completed]);
      return {...item};
    };
    export const updateReminder = async (input) => {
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
    export const listTasksInList = async (listId) => ({ items: w().tasks.filter(t => t.listId === listId).map(t => ({...t})), complete: true });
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
      return {...item};
    };`,
  "../services/google-auth.js": `
    export class GoogleAuthError extends Error {}
    export const getGoogleStatus = async () => ({ connected: true, email: "me@example.com" });`,
  "../services/list-sync-store.js": `
    const w = () => globalThis.__listSync;
    export const readListSyncState = async () => structuredClone(w().syncState);
    export const updateListSyncState = async (scope, change) => { const next = structuredClone(w().syncState); change(next); w().syncState = next; return structuredClone(next); };`,
  "../services/pending-writes.js": `export const trackPendingWrite = (op) => Promise.resolve().then(op);`,
  "../services/settings-store.js": `
    export const getSettings = async () => globalThis.__listSync.settings;
    export const onSettingsChanged = () => () => {};`,
  "./productivity.js": `
    export const onAccountsChanged = () => () => {};
    export const reconcileReminderAgendaState = async () => {};
    export const requireAgendaScope = async () => "google:test";`,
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
    calls: [],
    nextId: 1,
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
  });
  assert.equal(world.tasks.length, 2);
  assert.equal(world.reminders.length, 3);

  world.calls = [];
  const again = await engine.runListSync();
  assert.equal(again.state, "ok");
  assert.deepEqual(writesOnly(), []);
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

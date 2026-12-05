import assert from "node:assert/strict";
import test from "node:test";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { loadTs } from "./helpers/load-ts.mjs";

let client;
const adapter = Symbol.for("dayboard.test.query-fallback");
globalThis[adapter] = {
  useQueryClient: () => client,
  useQuery: (options) =>
    options.queryKey[0] === "settings"
      ? new QueryObserver(client, options).getCurrentResult()
      : options,
};

// Drive the hooks' query options with TanStack's real observer without a DOM.
const { queryKeys, useTasks, useCalendarRange } = await loadTs("renderer/lib/queries.ts", [
  {
    name: "query-test-adapter",
    setup(build) {
      build.onResolve({ filter: /^(@tanstack\/react-query|@renderer\/ui)$/ }, ({ path }) => ({
        path,
        namespace: "query-test",
      }));
      build.onLoad({ filter: /.*/, namespace: "query-test" }, ({ path }) => ({
        contents:
          path === "@renderer/ui"
            ? "export const toast = {};"
            : `
              export const { useQueryClient, useQuery } =
                globalThis[Symbol.for("dayboard.test.query-fallback")];
              export const useMutation = () => {};
            `,
      }));
    },
  },
]);

const startDate = "2026-11-30";
const nextDate = "2026-12-07";
const good = { state: "ok", items: [{ id: "last-good" }] };

function observe(t, hook, invoke) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  client.setQueryData(queryKeys.settings, {
    general: { refreshMinutes: 0 },
    sources: { tasks: { enabled: true }, calendar: { enabled: true } },
  });
  const oldWindow = globalThis.window;
  globalThis.window = { dayboard: { ipc: { invoke } } };
  const observer = new QueryObserver(client, hook());
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => {
    unsubscribe();
    client.clear();
    globalThis.window = oldWindow;
  });
  return { observer, unsubscribe };
}

for (const [name, hook] of [
  ["source list", useTasks],
  ["calendar range", () => useCalendarRange(startDate, 7)],
]) {
  test(`${name}: a refresh error keeps the last successful data and timestamp`, async (t) => {
    const failure = "Offline ".repeat(40);
    const invoke = t.mock.fn(async () => good);
    const { observer } = observe(t, hook, invoke);
    const { data: previous } = await observer.refetch();
    assert.equal(invoke.mock.callCount(), 1);
    assert.deepEqual(previous.items, good.items);
    assert.equal(new Date(previous.refreshedAt).toISOString(), previous.refreshedAt);

    invoke.mock.mockImplementation(async () => {
      throw new Error(failure);
    });
    const result = await observer.refetch({ throwOnError: true });
    assert.equal(result.status, "success");
    assert.deepEqual(result.data, { ...previous, refreshError: failure.slice(0, 240) });

    invoke.mock.mockImplementation(async () => good);
    assert.equal((await observer.refetch()).data.refreshError, undefined);
  });

  test(`${name}: unmount cancels an in-flight fetch and ignores the late IPC result`, async (t) => {
    const pending = Promise.withResolvers();
    const invoke = t.mock.fn(() => pending.promise);
    const { observer, unsubscribe } = observe(t, hook, invoke);
    const { queryKey } = observer.options;
    assert.equal(invoke.mock.callCount(), 1);
    assert.equal(client.getQueryState(queryKey).fetchStatus, "fetching");

    unsubscribe();
    assert.equal(client.getQueryState(queryKey).fetchStatus, "idle");
    pending.resolve(good);
    await new Promise(setImmediate);
    assert.equal(client.getQueryData(queryKey), undefined);
  });
}

test("calendar range: changing the arguments cancels the old fetch", async (t) => {
  const first = Promise.withResolvers();
  const next = { state: "ok", items: [{ id: "next-range" }] };
  const invoke = t.mock.fn((_channel, { startDate }) =>
    startDate === nextDate ? Promise.resolve(next) : first.promise,
  );
  const { observer } = observe(t, () => useCalendarRange(startDate, 7), invoke);
  const oldKey = queryKeys.calendarRange(startDate, 7);
  assert.equal(client.getQueryState(oldKey).fetchStatus, "fetching");

  observer.setOptions(useCalendarRange(nextDate, 7));
  assert.equal(client.getQueryState(oldKey).fetchStatus, "idle");
  const { data } = await observer.refetch();
  assert.deepEqual(data.items, next.items);
  assert.deepEqual(
    invoke.mock.calls.map(({ arguments: args }) => args),
    [
      ["calendar:listRange", { startDate, days: 7 }],
      ["calendar:listRange", { startDate: nextDate, days: 7 }],
    ],
  );

  first.resolve(good);
  await new Promise(setImmediate);
  assert.equal(client.getQueryData(oldKey), undefined);
  assert.deepEqual(observer.getCurrentResult().data.items, next.items);
});

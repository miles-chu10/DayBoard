import assert from "node:assert/strict";
import test from "node:test";

import type { AccountsStatus, MacCalendarInfo } from "@main/shared-types";

import { newEventPlace } from "./new-events";

const accounts = (connected: boolean, calendar: AccountsStatus["calendar"]) => ({
  google: { connected } as AccountsStatus["google"],
  calendar,
});
const calendars = [
  { id: "apple:home", name: "Home", writable: true },
  { id: "apple:holidays", name: "US Holidays", writable: false },
] as MacCalendarInfo[];

test("the place new events go is named from the setting, as the app will resolve it", () => {
  const google = { kind: "google", label: "your primary Google Calendar" };
  assert.deepEqual(newEventPlace("", accounts(true, "full-access"), calendars), google);
  assert.deepEqual(newEventPlace("google", accounts(true, "not-determined"), undefined), google);
  assert.deepEqual(newEventPlace("", accounts(false, "full-access"), undefined), {
    kind: "apple",
    label: "the Calendar app's default calendar",
  });
  assert.deepEqual(newEventPlace("apple:home", accounts(true, "full-access"), calendars), {
    kind: "apple",
    label: "your “Home” calendar",
  });
  assert.deepEqual(newEventPlace("apple:home", accounts(true, "full-access"), undefined), {
    kind: "apple",
    label: "your chosen iCloud calendar",
  });
});

test("a place that can't take new events says why", () => {
  const problem = (...input: Parameters<typeof newEventPlace>) => {
    const place = newEventPlace(...input);
    assert.equal(place.kind, null);
    return place.kind === null ? place.problem : "";
  };
  assert.match(problem("google", accounts(false, "full-access"), calendars), /isn't connected/);
  assert.match(problem("apple:home", accounts(true, "denied"), undefined), /needs access/);
  assert.match(problem("apple:gone", accounts(true, "full-access"), calendars), /no longer avail/);
  assert.match(
    problem("apple:holidays", accounts(true, "full-access"), calendars),
    /no longer avail/,
  );
});

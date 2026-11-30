import { createDemoState, demoMeetings, reduceDemo } from "./demo-state.js";

// The homepage's hands-on sample of DayBoard's menu bar panel. It follows the app's panel
// (renderer/panel/menubar-panel.tsx and catch-up.tsx): Day, Lists and Month views, the next
// meeting, mail waiting on you, Catch up for overdue to-dos and one bar that adds or searches.
// It uses the same fictional day as the sample above, frozen at 2:02 PM, and nothing leaves the tab.
const root = document.querySelector("[data-menubar-demo]");
if (root) startMenuBar(root);

function startMenuBar(root) {
  let state = createDemoState();
  let open = true;
  let view = "day";
  let selected = 0;
  let catchUp = null;
  let expandedMail = null;
  let prepared = false;
  let query = "";
  let focusAfter = null;

  const NOW = 14 * 60 + 2;
  const today = new Date();
  const dateAt = (offset) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset);
  const format = (offset, options) => dateAt(offset).toLocaleDateString("en-US", options);
  const svg = "http://www.w3.org/2000/svg";
  const paths = {
    Refresh: "M20 11a8 8 0 0 0-14.9-3M4 4v4h4m-4 5a8 8 0 0 0 14.9 3M20 20v-4h-4",
    Gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm7.4-3a7.4 7.4 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7.5 7.5 0 0 0-2-1.2L14.5 3h-4l-.4 2.6a7.5 7.5 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6a7.4 7.4 0 0 0 0 2.4l-2 1.6 2 3.4 2.4-1a7.5 7.5 0 0 0 2 1.2l.4 2.6h4l.4-2.6a7.5 7.5 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2Z",
    Video: "m15 10 5-3v10l-5-3M3 7h12v10H3V7Z",
    Sparkles:
      "M11 3l1.7 4.3L17 9l-4.3 1.7L11 15l-1.7-4.3L5 9l4.3-1.7L11 3Zm7 11 .8 1.7 1.7.8-1.7.8L18 19l-.8-1.7-1.7-.8 1.7-.8L18 14Z",
    Chevron: "m9 18 6-6-6-6",
    Plus: "M12 5v14M5 12h14",
  };

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function icon(name) {
    const node = document.createElementNS(svg, "svg");
    for (const [key, value] of Object.entries({
      viewBox: "0 0 24 24",
      fill: "none",
      stroke: "currentColor",
      "stroke-width": "1.8",
      "stroke-linecap": "round",
      "stroke-linejoin": "round",
      "aria-hidden": "true",
      focusable: "false",
    }))
      node.setAttribute(key, value);
    const path = document.createElementNS(svg, "path");
    path.setAttribute("d", paths[name]);
    node.append(path);
    return node;
  }

  function button(label, onClick, className = "mb-button", key) {
    const node = el("button", className);
    node.type = "button";
    if (label) node.append(el("span", "", label));
    if (key) node.dataset.key = key;
    node.addEventListener("click", onClick);
    return node;
  }

  function kbd(text) {
    return el("kbd", "mb-kbd", text);
  }

  const live = el("p", "visually-hidden");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  function announce(text) {
    live.textContent = "";
    requestAnimationFrame(() => (live.textContent = text));
  }

  function change(action, text, key) {
    state = reduceDemo(state, action);
    focusAfter = key ?? null;
    if (text) announce(text);
    render();
  }

  function minutes(time) {
    const match = /^(\d{1,2}):(\d{2}) (AM|PM)$/.exec(time ?? "");
    if (!match) return -1;
    return ((Number(match[1]) % 12) + (match[3] === "PM" ? 12 : 0)) * 60 + Number(match[2]);
  }

  const openTasks = () => state.tasks.filter((item) => !item.done);
  const overdue = () =>
    openTasks()
      .filter((item) => item.day !== null && item.day < 0)
      .sort((a, b) => a.day - b.day);
  const eventsOn = (day) =>
    demoMeetings
      .filter((meeting) => meeting.day === day)
      .sort((a, b) => (a.allDay ? -1 : b.allDay ? 1 : minutes(a.time) - minutes(b.time)));
  const todosOn = (day) => state.tasks.filter((item) => item.day === day);
  const matches = (text) => !query || text.toLowerCase().includes(query.toLowerCase());
  const waiting = () =>
    state.mail.filter((mail) => mail.triage === "Needs reply" && mail.status === "inbox").reverse();

  function ago(day) {
    if (day === -1) return "yesterday";
    if (day >= -6) return `${-day} days ago`;
    return day >= -13 ? "a week ago" : `${Math.round(-day / 7)} weeks ago`;
  }

  function checkRow(item, showDue = false) {
    const row = el("label", `mb-todo${item.done ? " is-done" : ""}`);
    const box = el("input");
    box.type = "checkbox";
    box.checked = item.done;
    box.dataset.key = item.id;
    box.addEventListener("change", () =>
      change(
        { type: "toggle-task", id: item.id },
        item.done ? `${item.title} reopened.` : `${item.title} checked off.`,
        item.id,
      ),
    );
    row.append(box, el("span", "mb-todo-title", item.title));
    const meta = el("span", "mb-todo-meta");
    if (item.time) meta.append(el("span", "", item.time));
    if (showDue && item.day !== null) {
      const due =
        item.day < 0
          ? ago(item.day)
          : item.day === 0
            ? "Today"
            : item.day === 1
              ? "Tomorrow"
              : format(item.day, { weekday: "short" });
      meta.append(el("span", item.day < 0 ? "is-overdue" : "", due));
    }
    meta.append(el("span", `mb-source is-${item.source.toLowerCase()}`, item.list));
    row.append(meta);
    return row;
  }

  function segments() {
    const bar = el("div", "mb-segments");
    bar.setAttribute("role", "group");
    bar.setAttribute("aria-label", "Panel view");
    for (const [id, label, key] of [
      ["day", "Day", "1"],
      ["lists", "Lists", "2"],
      ["month", "Month", "3"],
    ]) {
      const node = button(
        label,
        () => {
          view = id;
          catchUp = null;
          focusAfter = `view-${id}`;
          render();
        },
        "mb-segment",
        `view-${id}`,
      );
      node.setAttribute("aria-pressed", String(view === id && !catchUp));
      node.title = `${label} (${key})`;
      bar.append(node);
    }
    return bar;
  }

  function header() {
    const top = el("div", "mb-top");
    const tools = el("div", "mb-tools");
    const refresh = button("", () => announce("Refreshed. Everything is up to date."), "mb-icon");
    refresh.append(icon("Refresh"));
    refresh.setAttribute("aria-label", "Refresh");
    const settings = button(
      "",
      () => announce("In the app, this opens the menu bar settings."),
      "mb-icon",
    );
    settings.append(icon("Gear"));
    settings.setAttribute("aria-label", "Settings");
    tools.append(refresh, settings);
    top.append(segments(), tools);
    return top;
  }

  function weekStrip() {
    const strip = el("div", "mb-week");
    strip.setAttribute("role", "group");
    strip.setAttribute("aria-label", "This week");
    for (let offset = 0; offset < 7; offset++) {
      const day = button(
        "",
        () => {
          selected = offset;
          focusAfter = `day-${offset}`;
          render();
        },
        `mb-day${offset === selected ? " is-selected" : ""}${offset === 0 ? " is-today" : ""}`,
        `day-${offset}`,
      );
      day.setAttribute("aria-pressed", String(offset === selected));
      day.setAttribute(
        "aria-label",
        format(offset, { weekday: "long", month: "long", day: "numeric" }),
      );
      const dots = el("span", "mb-dots");
      if (eventsOn(offset).length) dots.append(el("i", "is-event"));
      if (todosOn(offset).some((item) => !item.done)) dots.append(el("i", "is-todo"));
      day.append(
        el("span", "mb-day-name", format(offset, { weekday: "short" })),
        el("span", "mb-day-number", String(dateAt(offset).getDate())),
        dots,
      );
      strip.append(day);
    }
    return strip;
  }

  function nextMeeting() {
    const meeting = eventsOn(0).find((item) => !item.allDay && minutes(item.time) > NOW);
    if (!meeting) return null;
    const card = el("section", "mb-next");
    card.setAttribute("aria-label", "Next meeting");
    const head = el("div", "mb-next-head");
    const text = el("div", "");
    const wait = minutes(meeting.time) - NOW;
    text.append(
      el(
        "p",
        "mb-next-when",
        `Starts in ${wait >= 60 ? `${Math.floor(wait / 60)} hr ${wait % 60} min` : `${wait} min`} · ${meeting.time} – ${meeting.end}`,
      ),
      el("p", "mb-next-title", meeting.title),
      el("p", "mb-muted", "1 other attendee"),
    );
    head.append(text);
    if (meeting.meet) {
      const join = button(
        "Join",
        () => announce("In the app, Join opens the meeting link."),
        "mb-button is-accent",
      );
      join.prepend(icon("Video"));
      head.append(join);
    }
    card.append(head);
    if (prepared) {
      const prep = el("div", "mb-prep");
      prep.append(el("p", "mb-prep-label", "Sample AI notes"));
      const list = el("ul", "");
      for (const line of [
        "Goal: agree on launch plans, owners and the next milestone.",
        "Priya is waiting on your final launch copy (email, 30 min ago).",
        "Still open: Prep slides for roadmap sync, due tomorrow.",
      ])
        list.append(el("li", "", line));
      prep.append(
        list,
        el(
          "p",
          "mb-muted",
          "Prepare runs on your own AI provider. It's free for 14 days, then part of DayBoard Pro.",
        ),
      );
      card.append(prep);
    }
    const prepare = button(
      prepared ? "Prepare Again" : "Prepare",
      () => {
        prepared = true;
        focusAfter = "prepare";
        announce("Sample meeting notes added.");
        render();
      },
      "mb-button",
      "prepare",
    );
    prepare.prepend(icon("Sparkles"));
    card.append(prepare);
    return card;
  }

  function waitingOnYou() {
    const items = waiting();
    if (!items.length) return null;
    const section = el("section", "mb-waiting");
    section.setAttribute("aria-label", "Waiting on you");
    const head = el("h4", "mb-heading", "Waiting on you ");
    head.append(el("span", "mb-count", String(items.length)));
    section.append(head);
    for (const mail of items) {
      const row = button(
        "",
        () => {
          expandedMail = expandedMail === mail.id ? null : mail.id;
          focusAfter = mail.id;
          render();
        },
        "mb-mail",
        mail.id,
      );
      row.setAttribute("aria-expanded", String(expandedMail === mail.id));
      row.append(
        el("i", "mb-unread"),
        el("span", "mb-mail-text", `${mail.from} · ${mail.subject}`),
        el("span", mail.stale ? "mb-age is-stale" : "mb-age", mail.age ?? mail.time),
      );
      section.append(row);
      if (expandedMail === mail.id) {
        const detail = el("div", "mb-mail-detail");
        detail.append(el("p", "", mail.snippet));
        const actions = el("div", "mb-actions");
        actions.append(
          button(
            "Snooze",
            () =>
              change(
                { type: "mail-status", id: mail.id, status: "snoozed" },
                "Snoozed until tomorrow morning.",
              ),
            "mb-button",
          ),
          button(
            "Done",
            () =>
              change(
                { type: "mail-status", id: mail.id, status: "archived" },
                "Archived. It's no longer waiting on you.",
              ),
            "mb-button",
          ),
        );
        detail.append(actions);
        section.append(detail);
      }
    }
    return section;
  }

  function overdueCard() {
    const items = overdue();
    if (!items.length) return null;
    const card = el("section", "mb-overdue");
    card.setAttribute("aria-label", "Overdue");
    const text = el("p", "");
    text.append(
      el("strong", "", "Overdue "),
      el("span", "mb-count is-red", String(items.length)),
      document.createTextNode(` · oldest ${ago(items[0].day)}`),
    );
    card.append(
      text,
      button(
        "Catch up",
        () => {
          catchUp = { queue: items.map((item) => item.id), index: 0 };
          focusAfter = "catch-done";
          render();
        },
        "mb-button is-accent",
        "catch-up",
      ),
    );
    return card;
  }

  function timeline(day) {
    const events = eventsOn(day).filter((meeting) => matches(meeting.title));
    const todos = todosOn(day).filter((item) => matches(item.title));
    const timed = todos.filter((item) => item.time);
    const loose = todos.filter((item) => !item.time);
    const list = el("ol", "mb-timeline");
    list.setAttribute("aria-label", "Schedule");
    const rows = [
      ...events.map((meeting) => ({
        at: meeting.allDay ? -1 : minutes(meeting.time),
        node: (() => {
          const past = day < 0 || (day === 0 && !meeting.allDay && minutes(meeting.end) <= NOW);
          const row = el(
            "li",
            `mb-event is-${meeting.calendar.toLowerCase()}${past ? " is-past" : ""}`,
          );
          const body = el("div", "");
          body.append(el("strong", "", meeting.title));
          if (!meeting.allDay)
            body.append(
              el(
                "span",
                "mb-muted",
                `Until ${meeting.end}${meeting.location ? ` · ${meeting.location}` : ""}`,
              ),
            );
          row.append(
            el("span", "mb-when", meeting.allDay ? "All day" : meeting.time),
            el("i", "mb-dot"),
            body,
          );
          return row;
        })(),
      })),
      ...timed.map((item) => ({
        at: minutes(item.time),
        node: (() => {
          const row = el("li", "mb-event is-todo");
          row.append(el("span", "mb-when", item.time), el("i", "mb-dot"), checkRow(item));
          return row;
        })(),
      })),
    ].sort((a, b) => a.at - b.at);
    let nowShown = day !== 0;
    for (const row of rows) {
      if (!nowShown && row.at > NOW) {
        const now = el("li", "mb-now");
        now.append(el("span", "mb-when", "2:02 PM"), el("i", ""));
        now.setAttribute("aria-label", "Now, 2:02 PM");
        list.append(now);
        nowShown = true;
      }
      list.append(row.node);
    }
    const wrap = el("div", "mb-schedule");
    if (rows.length) wrap.append(list);
    if (loose.length) {
      const group = el("section", "mb-group");
      group.setAttribute("aria-label", "To do");
      group.append(el("h4", "mb-heading", "To do"));
      for (const item of loose) group.append(checkRow(item));
      wrap.append(group);
    }
    if (!rows.length && !loose.length)
      wrap.append(
        el("p", "mb-empty", query ? `Nothing matches “${query}”.` : "Nothing scheduled."),
      );
    return wrap;
  }

  function dayView() {
    const body = el("div", "mb-body");
    const events = eventsOn(selected).length;
    const todos = todosOn(selected).filter((item) => !item.done).length;
    const title = el("div", "mb-title");
    title.append(
      el(
        "h3",
        "",
        selected === 0
          ? `Today, ${format(0, { month: "long", day: "numeric" })}`
          : format(selected, { weekday: "long", month: "long", day: "numeric" }),
      ),
      el(
        "span",
        "mb-muted",
        [events ? `${events} event${events === 1 ? "" : "s"}` : "", todos ? `${todos} to do` : ""]
          .filter(Boolean)
          .join(" · ") || "Clear",
      ),
    );
    body.append(title, weekStrip());
    if (selected === 0 && !query) {
      for (const part of [nextMeeting(), waitingOnYou(), overdueCard()])
        if (part) body.append(part);
    }
    body.append(timeline(selected));
    return body;
  }

  function listsView() {
    const body = el("div", "mb-body");
    const open = openTasks().filter((item) => matches(item.title));
    const title = el("div", "mb-title");
    title.append(el("h3", "", "Lists"), el("span", "mb-muted", `${open.length} open`));
    body.append(title);
    const groups = new Map();
    for (const item of state.tasks.filter((entry) => matches(entry.title))) {
      const name = `${item.source === "Tasks" ? "Google Tasks" : "Apple Reminders"} · ${item.list}`;
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(item);
    }
    for (const [name, items] of groups) {
      const group = el("section", "mb-group");
      group.setAttribute("aria-label", name);
      const head = el("h4", "mb-heading", `${name} `);
      head.append(el("span", "mb-count", String(items.filter((item) => !item.done).length)));
      group.append(head);
      for (const item of items) group.append(checkRow(item, true));
      body.append(group);
    }
    if (!groups.size) body.append(el("p", "mb-empty", `Nothing matches “${query}”.`));
    return body;
  }

  function monthView() {
    const body = el("div", "mb-body");
    const first = new Date(today.getFullYear(), today.getMonth(), 1);
    const title = el("div", "mb-title");
    title.append(
      el("h3", "", first.toLocaleDateString("en-US", { month: "long", year: "numeric" })),
      el("span", "mb-muted", "Pick a day"),
    );
    const grid = el("div", "mb-month");
    grid.setAttribute("role", "group");
    grid.setAttribute("aria-label", "Month");
    for (const name of ["S", "M", "T", "W", "T", "F", "S"])
      grid.append(el("span", "mb-month-name", name));
    for (let i = 0; i < first.getDay(); i++) grid.append(el("span", ""));
    const last = new Date(today.getFullYear(), today.getMonth() + 1, 0).getDate();
    for (let date = 1; date <= last; date++) {
      const offset = Math.round(
        (new Date(today.getFullYear(), today.getMonth(), date) - dateAt(0)) / 86_400_000,
      );
      const cell = button(
        "",
        () => {
          selected = offset;
          view = "day";
          focusAfter = offset >= 0 && offset < 7 ? `day-${offset}` : "view-day";
          render();
        },
        `mb-month-day${offset === 0 ? " is-today" : ""}`,
        `month-${date}`,
      );
      cell.setAttribute(
        "aria-label",
        format(offset, { weekday: "long", month: "long", day: "numeric" }),
      );
      const dots = el("span", "mb-dots");
      if (eventsOn(offset).length) dots.append(el("i", "is-event"));
      if (todosOn(offset).some((item) => !item.done))
        dots.append(el("i", offset < 0 ? "is-overdue" : "is-todo"));
      cell.append(el("span", "", String(date)), dots);
      grid.append(cell);
    }
    body.append(title, grid);
    return body;
  }

  function catchUpView() {
    const body = el("div", "mb-body");
    const byId = new Map(openTasks().map((item) => [item.id, item]));
    let position = catchUp.index;
    while (position < catchUp.queue.length && !byId.has(catchUp.queue[position])) position += 1;
    const item = position < catchUp.queue.length ? byId.get(catchUp.queue[position]) : null;
    const exit = () => {
      catchUp = null;
      focusAfter = "view-day";
      render();
    };
    const next = (text) => {
      catchUp.index = position + 1;
      focusAfter = "catch-done";
      if (text) announce(text);
      render();
    };
    if (!item) {
      const done = el("section", "mb-caught-up");
      done.setAttribute("aria-label", "Catch up");
      done.append(
        el("h3", "", "All Caught Up"),
        el(
          "p",
          "mb-muted",
          catchUp.queue.length === 1
            ? "You went through the one overdue item."
            : `You went through all ${catchUp.queue.length} overdue items.`,
        ),
        button("Back to today", exit, "mb-button is-accent", "catch-done"),
      );
      body.append(done);
      return body;
    }
    const head = el("div", "mb-catch-head");
    head.append(
      el("h3", "", "Catch up"),
      el("span", "mb-muted", `${position + 1} of ${catchUp.queue.length}`),
      button("Done for now", exit, "mb-link"),
    );
    const progress = el("div", "mb-progress");
    progress.setAttribute("role", "progressbar");
    progress.setAttribute("aria-label", "Overdue items handled");
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", String(catchUp.queue.length));
    progress.setAttribute("aria-valuenow", String(position));
    const fill = el("span", "");
    fill.style.width = `${(position / catchUp.queue.length) * 100}%`;
    progress.append(fill);
    const card = el("article", "mb-catch-card");
    card.append(
      el("p", "mb-red", `Due ${ago(item.day)}`),
      el("h4", "", item.title),
      el(
        "p",
        "mb-muted",
        `${item.source === "Tasks" ? "Google Tasks" : "Apple Reminders"} · ${item.list}`,
      ),
    );
    if (item.notes) card.append(el("p", "", item.notes));
    const weekday = today.getDay();
    const toSaturday = (6 - weekday + 7) % 7 || 7;
    const toMonday = (1 - weekday + 7) % 7 || 7;
    const choices = [
      ["Today", 0, "1"],
      ["Tomorrow", 1, "2"],
      [
        weekday === 0 || weekday === 6 ? "Next weekend" : "This weekend",
        weekday === 0 ? 6 : toSaturday,
        "3",
      ],
      ["Next week", toMonday, "4"],
      ["No date", null, "0"],
    ].filter(([, day], index, all) => all.findIndex((other) => other[1] === day) === index);
    const grid = el("div", "mb-choices");
    const done = button(
      "Done",
      () => {
        state = reduceDemo(state, { type: "toggle-task", id: item.id });
        next(`${item.title} checked off.`);
      },
      "mb-button is-accent is-wide",
      "catch-done",
    );
    done.append(kbd("D"));
    grid.append(done);
    for (const [label, day, key] of choices) {
      const move = button(
        label,
        () => {
          state = reduceDemo(state, { type: "move-task", id: item.id, day });
          next(`Moved to ${label.toLowerCase()}.`);
        },
        "mb-button",
        `catch-${key}`,
      );
      move.dataset.shortcut = key;
      move.append(kbd(key));
      grid.append(move);
    }
    const skip = button("Skip", () => next("Skipped."), "mb-link", "catch-skip");
    skip.append(kbd("S"));
    const foot = el("div", "mb-catch-foot");
    foot.append(skip);
    body.append(head, progress, card, grid, foot);
    return body;
  }

  function bar() {
    const form = el("form", "mb-bar");
    form.setAttribute("role", "search");
    const input = el("input");
    input.type = "text";
    input.maxLength = 120;
    input.placeholder = "Add or search…";
    input.setAttribute("aria-label", "Add or search");
    input.setAttribute("autocomplete", "off");
    input.addEventListener("input", () => {
      query = input.value.trim();
      render();
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const title = input.value.trim();
      if (!title) return;
      input.value = "";
      query = "";
      catchUp = null;
      view = "day";
      selected = 0;
      change({ type: "add-task", title }, `Added “${title}” to today.`);
    });
    form.append(icon("Plus"), input);
    return { form, input };
  }

  function onKey(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.target === search.input) {
      if (event.key === "Escape" && search.input.value) {
        search.input.value = "";
        query = "";
        render();
      }
      return;
    }
    const key = event.key.toLowerCase();
    let target = null;
    if (catchUp) target = key === "d" ? "catch-done" : key === "s" ? "catch-skip" : `catch-${key}`;
    else if (["1", "2", "3"].includes(key))
      target = `view-${["day", "lists", "month"][Number(key) - 1]}`;
    const node = target && root.querySelector(`[data-key="${target}"]`);
    if (!node) return;
    event.preventDefault();
    node.click();
  }

  const shell = el("div", "mb-shell");
  const menubar = el("div", "mb-menubar");
  const status = button(
    "",
    () => {
      open = !open;
      render();
    },
    "mb-status",
  );
  status.setAttribute("aria-label", "DayBoard in the menu bar");
  const glyph = el("img");
  glyph.src = "assets/icon-32.png";
  glyph.alt = "";
  glyph.width = 16;
  glyph.height = 16;
  status.append(glyph);
  menubar.append(
    status,
    el(
      "span",
      "mb-clock",
      `${format(0, { weekday: "short", month: "short", day: "numeric" })}  2:02 PM`,
    ),
  );
  const panel = el("div", "mb-panel");
  panel.id = "menubar-demo-panel";
  panel.setAttribute("role", "region");
  panel.setAttribute("aria-label", "DayBoard menu bar panel (sample)");
  panel.addEventListener("keydown", onKey);
  status.setAttribute("aria-controls", panel.id);
  const top = el("div", "");
  const content = el("div", "mb-content");
  const search = bar();
  panel.append(top, content, search.form);
  const closed = el("p", "mb-closed", "Click the DayBoard icon to open the panel again.");
  shell.append(menubar, panel, closed);
  root.append(shell, live);

  function render() {
    status.setAttribute("aria-expanded", String(open));
    panel.hidden = !open;
    closed.hidden = open;
    if (!open) return;
    top.replaceChildren(header());
    content.replaceChildren(
      catchUp
        ? catchUpView()
        : view === "lists"
          ? listsView()
          : view === "month"
            ? monthView()
            : dayView(),
    );
    if (focusAfter) {
      root.querySelector(`[data-key="${focusAfter}"]`)?.focus({ preventScroll: true });
      focusAfter = null;
    }
  }

  root.hidden = false;
  render();
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import {
  createDemoState,
  demoMeetings,
  demoWeek,
  reduceDemo,
} from "../website/assets/demo-state.js";

class DemoElement {
  constructor(tagName, namespaceURI) {
    this.tagName = tagName;
    this.namespaceURI = namespaceURI;
    this.children = [];
    this.className = "";
    this.dataset = {};
    this.attributes = new Map();
    this.listeners = new Map();
    this.scrollTop = 0;
    this.text = "";
  }
  set textContent(value) {
    this.text = value;
    this.children = [];
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  append(...children) {
    this.children.push(...children);
  }
  replaceChildren(...children) {
    this.text = "";
    this.children = children;
  }
  setAttribute(name, value) {
    this.attributes.set(name, value);
  }
  removeAttribute(name) {
    this.attributes.delete(name);
  }
  addEventListener(name, listener) {
    const listeners = this.listeners.get(name) ?? [];
    listeners.push(listener);
    this.listeners.set(name, listeners);
  }
  querySelectorAll(selector) {
    assert.equal(selector, "[data-key]");
    return descendants(this).filter((node) => node.dataset.key !== undefined);
  }
  focus() {}
  click() {
    for (const listener of this.listeners.get("click") ?? []) listener({ target: this });
  }
}

function descendants(root) {
  return root.children.flatMap((child) => [child, ...descendants(child)]);
}

function find(root, className, text) {
  const node = descendants(root).find(
    (item) => item.className.split(" ").includes(className) && item.textContent.includes(text),
  );
  assert.ok(node, `Missing ${className}: ${text}`);
  return node;
}

function renderDemo(source) {
  const root = new DemoElement("div");
  const document = {
    querySelector: (selector) => (selector === "[data-demo]" ? root : null),
    createElement: (tag) => new DemoElement(tag),
    createElementNS: (namespace, tag) => new DemoElement(tag, namespace),
  };
  runInNewContext(source.replace(/^import[^\n]+\n/, ""), {
    document,
    createDemoState,
    demoMeetings,
    demoWeek,
    reduceDemo,
  });
  return root;
}

const source = readFileSync(new URL("../website/assets/demo.js", import.meta.url), "utf8");
const navRows = (root) =>
  descendants(root).filter((item) => item.className.split(" ").includes("demo-nav-button"));
const labels = (root) => navRows(root).map((row) => row.attributes.get("aria-label"));

test("the sample's sidebar follows the app: sources under Agenda, one line and a count each", () => {
  const root = renderDemo(source);
  assert.deepEqual(labels(root), [
    "Home, 2 waiting on you",
    "Agenda, 3 overdue items",
    "Calendar, 3 events left today",
    "Tasks, 8 open tasks",
    "Reminders, 4 open reminders",
    "Inbox, 3 unread messages",
    "Notes, 1 note",
    "Assistant, sample answers with no live AI",
    "Weekly Review",
  ]);
  assert.deepEqual(
    navRows(root)
      .filter((row) => row.className.includes("is-nested"))
      .map((row) => row.dataset.key),
    ["nav-Calendar", "nav-Tasks", "nav-Reminders"],
  );
});

test("a finished sample task leaves the sidebar counts and joins Weekly Review", () => {
  const root = renderDemo(source);
  find(root, "demo-nav-button", "Tasks").click();
  const checkbox = descendants(root).find((item) => item.dataset.key === "t4");
  for (const listener of checkbox.listeners.get("change")) listener({ target: checkbox });
  assert.ok(labels(root).includes("Agenda, 2 overdue items"));
  assert.ok(labels(root).includes("Tasks, 7 open tasks"));
  find(root, "demo-nav-button", "Weekly Review").click();
  const review = find(root, "demo-nav-button", "Weekly Review");
  assert.equal(review.attributes.get("aria-current"), "page");
  assert.ok(find(root, "demo-tile", "Tasks Done4"));
  assert.ok(find(root, "demo-tile", "Overdue2"));
  assert.ok(find(root, "demo-done-row", "Send Q4 budget to finance"));
});

test("Weekly Review labels its written review as an example", () => {
  const root = renderDemo(source);
  find(root, "demo-nav-button", "Weekly Review").click();
  find(root, "demo-accent-button", "Write Review").click();
  assert.ok(find(root, "demo-review-text", "Example response"));
  assert.ok(find(root, "demo-feedback", "no live AI requests"));
});

test("Home opens an inbox message after visiting the Later folder", () => {
  const root = renderDemo(source);
  find(root, "demo-nav-button", "Inbox").click();
  find(root, "demo-segment", "Later").click();
  assert.equal(find(root, "demo-segment", "Later").attributes.get("aria-pressed"), "true");
  find(root, "demo-nav-button", "Home").click();
  find(root, "demo-needs-row", "Priya Shah").click();
  assert.equal(find(root, "demo-segment", "Inbox").attributes.get("aria-pressed"), "true");
  assert.ok(find(root, "demo-mail-detail", "Launch announcement — final copy?"));
  assert.ok(find(root, "demo-mail-detail", "The launch copy is ready for a final pass."));
});

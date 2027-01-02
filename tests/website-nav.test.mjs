import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import vm from "node:vm";

const dir = new URL("../website/", import.meta.url);
const pages = readdirSync(dir).filter((name) => name.endsWith(".html"));

// Normalizes each page's own link prefix ("#x" or "/#x") so the menus compare equal.
function menuItems(html) {
  return [
    ...html.matchAll(/<a class="nav-item"[^>]*href="([^"]+)"[\s\S]*?class="nav-title">([^<]+)</g),
  ].map(
    ([, href, title]) => `${title.trim()} -> ${href.replace(/^\/(?=#)/, "").replace(/^\//, "")}`,
  );
}

test("every page has the same Product and Resources menus", () => {
  const reference = menuItems(readFileSync(new URL("index.html", dir), "utf8"));
  assert.equal(reference.length, 15);
  for (const page of pages) {
    const html = readFileSync(new URL(page, dir), "utf8");
    assert.deepEqual(menuItems(html), reference, page);
    for (const id of ["nav-product", "nav-resources"]) {
      assert.match(html, new RegExp(`aria-controls="${id}"`), `${page} ${id} trigger`);
      assert.match(html, new RegExp(`id="${id}"`), `${page} ${id} panel`);
    }
  }
});

test("menu links point at sections that exist on the homepage", () => {
  const home = readFileSync(new URL("index.html", dir), "utf8");
  for (const item of menuItems(home)) {
    const hash = item.split(" -> ")[1].match(/^#(.+)$/)?.[1];
    if (hash) assert.match(home, new RegExp(`id="${hash}"`), item);
  }
});

test("the homepage shows the interactive sample without a toggle", () => {
  const home = readFileSync(new URL("index.html", dir), "utf8");
  assert.match(home, /data-demo/);
  assert.doesNotMatch(home, /See the actual Mac app/);
  assert.match(home, /<noscript>[\s\S]*light-home\.png[\s\S]*<\/noscript>/);
});

// Runs the real menu script against one stand-in header menu, with a mouse or a touch screen.
function headerMenu({ mouse = true } = {}) {
  const timers = new Map();
  let nextTimer = 1;
  const element = () => {
    const listeners = {};
    const classes = new Set();
    return {
      classList: {
        contains: (name) => classes.has(name),
        toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)),
      },
      setAttribute() {},
      focus() {},
      contains: () => true,
      addEventListener: (type, listener) => (listeners[type] ??= []).push(listener),
      dispatchEvent: (event) => listeners[event.type]?.forEach((listener) => listener(event)),
    };
  };
  const trigger = element();
  const menu = { ...element(), querySelector: () => trigger };
  vm.runInNewContext(readFileSync(new URL("assets/navigation.js", dir), "utf8"), {
    document: {
      querySelectorAll: (selector) => (selector === "[data-nav-menu]" ? [menu] : []),
      addEventListener() {},
    },
    window: { matchMedia: () => ({ matches: mouse, addEventListener() {} }) },
    Event,
    setTimeout: (callback) => (timers.set(nextTimer, callback), nextTimer++),
    clearTimeout: (id) => timers.delete(id),
  });
  return {
    open: () => menu.classList.contains("is-open"),
    enter: () => menu.dispatchEvent({ type: "mouseenter" }),
    leave: () => menu.dispatchEvent({ type: "mouseleave" }),
    wait: () => {
      for (const callback of timers.values()) callback();
      timers.clear();
    },
    // detail is the click count: 1 for a mouse or a finger, 0 for Enter and Space.
    click: (detail = 1) => trigger.dispatchEvent({ type: "click", detail }),
  };
}

test("clicking a header menu that hover opened keeps it open, and the next click closes it", () => {
  const menu = headerMenu();
  menu.enter();
  assert.equal(menu.open(), true);
  menu.click();
  assert.equal(menu.open(), true);
  menu.click();
  assert.equal(menu.open(), false);
  menu.click();
  assert.equal(menu.open(), true);
  menu.leave();
  menu.wait();
  assert.equal(menu.open(), false);
});

test("a menu reached again before it closes still survives the click", () => {
  const menu = headerMenu();
  menu.enter();
  menu.leave();
  menu.enter();
  menu.wait();
  menu.click();
  assert.equal(menu.open(), true);
});

test("taps and the keyboard switch a header menu each time", () => {
  for (const [mouse, detail] of [
    [false, 1],
    [true, 0],
  ]) {
    const menu = headerMenu({ mouse });
    menu.click(detail);
    assert.equal(menu.open(), true);
    menu.click(detail);
    assert.equal(menu.open(), false);
  }
});

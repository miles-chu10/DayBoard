import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const read = (name) => readFile(new URL(`../website/${name}`, import.meta.url), "utf8");
const source = await read("assets/site.js");
const dmg = (version) =>
  `https://github.com/miles-chu10/DayBoard/releases/download/v${version}/DayBoard-${version}-arm64.dmg`;

// Runs the real site script against a stand-in page: download buttons with the given hrefs, and
// optionally the thanks page's parts with the given URL fragment.
function page({ hrefs = [], hash, thanks = false, navigator } = {}) {
  const assigned = [];
  const timers = [];
  const note = { hidden: true };
  const macNote = { hidden: true };
  const status = { textContent: "" };
  const buttons = hrefs.map((href) => {
    const button = {
      href,
      textContent: "Download for Mac",
      closest: () => ({ querySelector: () => status }),
      parentElement: { querySelector: () => note, parentElement: null },
      addEventListener: (type, listener) => {
        if (type === "click") button.click = listener;
      },
    };
    return button;
  });
  const link = { href: "/download" };
  const start = { hidden: true, querySelector: () => link };
  const idle = { hidden: false };
  vm.runInNewContext(source, {
    document: {
      querySelector: (selector) =>
        !thanks
          ? null
          : selector === "[data-download-start]"
            ? start
            : selector === "[data-download-idle]"
              ? idle
              : null,
      querySelectorAll: (selector) =>
        selector === "a[data-download]" ? buttons : selector === "[data-mac-only]" ? [macNote] : [],
    },
    navigator,
    window: { scrollY: 0, addEventListener() {} },
    location: { hostname: "getdayboard.com", hash, assign: (url) => assigned.push(url) },
    setTimeout: (callback, ms) => timers.push({ callback, ms }),
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
    },
    URL,
  });
  return { assigned, timers, note, macNote, status, buttons, link, start, idle };
}
const click = (button, keys = {}) => {
  let prevented = false;
  button.click({ preventDefault: () => (prevented = true), ...keys });
  return prevented;
};

test("a download button opens the thanks page with only the version", () => {
  const view = page({ hrefs: [dmg("1.3.13"), dmg("1.4.0-beta.2")] });
  assert.equal(click(view.buttons[0]), true);
  assert.equal(click(view.buttons[1]), true);
  assert.deepEqual(view.assigned, ["/thanks#1.3.13", "/thanks#1.4.0-beta.2"]);
  assert.equal(view.note.hidden, true);
});

test("a modified click or an unexpected link downloads directly and shows the next step", () => {
  for (const key of ["metaKey", "ctrlKey", "shiftKey", "altKey"]) {
    const view = page({ hrefs: [dmg("1.3.13")] });
    assert.equal(click(view.buttons[0], { [key]: true }), false, key);
    assert.deepEqual(view.assigned, []);
    assert.equal(view.note.hidden, false);
  }
  for (const href of [
    "https://example.test/releases/download/v1.3.13/DayBoard-1.3.13-arm64.dmg",
    "https://github.com/miles-chu10/DayBoard/releases/download/v1.3.13/Other-1.3.13-arm64.dmg",
    "https://github.com/miles-chu10/DayBoard/releases/download/v1.3.13/DayBoard-1.3.12-arm64.dmg",
  ]) {
    const view = page({ hrefs: [href] });
    assert.equal(click(view.buttons[0]), false, href);
    assert.deepEqual(view.assigned, []);
  }
});

test("the thanks page starts the release DMG named by its fragment, and nothing else", () => {
  const view = page({ thanks: true, hash: "#1.3.13" });
  assert.equal(view.start.hidden, false);
  assert.equal(view.idle.hidden, true);
  assert.equal(view.link.href, dmg("1.3.13"));
  assert.deepEqual(view.assigned, []);
  assert.equal(view.timers.length, 1);
  view.timers[0].callback();
  assert.deepEqual(view.assigned, [dmg("1.3.13")]);

  for (const hash of [
    "",
    "#",
    "#https://example.test/x.dmg",
    "#1.3",
    "#1.3.13/../../x",
    "#v1.3.13",
  ]) {
    const other = page({ thanks: true, hash });
    assert.equal(other.start.hidden, true, hash);
    assert.equal(other.idle.hidden, false, hash);
    assert.equal(other.link.href, "/download", hash);
    assert.equal(other.timers.length, 0, hash);
  }
});

const UA = {
  mac: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/19.0 Safari/605.1.15",
  iphone:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1",
  android:
    "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/144.0.0.0 Mobile Safari/537.36",
  windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/144.0.0.0 Safari/537.36",
};
const DOWNLOAD_PAGE = "https://getdayboard.com/download";
const settle = () => new Promise((resolve) => setImmediate(resolve));
function visitor(userAgent, maxTouchPoints, { share, copy = true } = {}) {
  const shared = [];
  const copied = [];
  return {
    shared,
    copied,
    userAgent,
    maxTouchPoints,
    share:
      share &&
      (async (data) => {
        shared.push(data.url);
        if (share !== "ok") throw Object.assign(new Error(share), { name: share });
      }),
    clipboard: {
      writeText: async (text) => {
        if (!copy) throw new Error("denied");
        copied.push(text);
      },
    },
  };
}

test("a Mac still gets the file", () => {
  const view = page({ hrefs: [dmg("1.3.13")], navigator: visitor(UA.mac, 0, { share: "ok" }) });
  assert.equal(view.macNote.hidden, true);
  assert.equal(view.buttons[0].textContent, "Download for Mac");
  click(view.buttons[0]);
  assert.deepEqual(view.assigned, ["/thanks#1.3.13"]);
});

test("phones, iPads and Windows get the link for their Mac, never the file", async () => {
  for (const [name, navigator, used] of [
    ["iPhone", visitor(UA.iphone, 5, { share: "ok" }), "shared"],
    ["Android", visitor(UA.android, 5, { share: "ok" }), "shared"],
    ["iPad asking for the desktop site", visitor(UA.mac, 5, { share: "ok" }), "shared"],
    ["Windows", visitor(UA.windows, 0, { share: "ok" }), "copied"],
    ["Windows with a touchscreen", visitor(UA.windows, 10, { share: "ok" }), "copied"],
    ["a phone without a share sheet", visitor(UA.android, 5), "copied"],
    ["a share sheet that fails", visitor(UA.android, 5, { share: "NotAllowedError" }), "copied"],
  ]) {
    const view = page({ hrefs: [dmg("1.3.13")], navigator });
    const [button] = view.buttons;
    assert.equal(view.macNote.hidden, false, name);
    assert.equal(button.href, DOWNLOAD_PAGE, name);
    assert.equal(button.textContent, "Send the link to my Mac", name);
    for (const keys of [{}, { metaKey: true }])
      assert.equal(click(button, { ...keys }), true, name);
    await settle();
    assert.deepEqual(view.assigned, [], name);
    assert.ok(navigator[used].includes(DOWNLOAD_PAGE), name);
    assert.equal(view.status.textContent, used === "copied" ? "Link copied" : "", name);
  }
});

test("closing the share sheet does nothing, and a blocked copy shows the address", async () => {
  const closed = visitor(UA.iphone, 5, { share: "AbortError" });
  const quiet = page({ hrefs: [dmg("1.3.13")], navigator: closed });
  click(quiet.buttons[0]);
  await settle();
  assert.deepEqual(closed.copied, []);
  assert.equal(quiet.status.textContent, "");

  const blocked = page({
    hrefs: [dmg("1.3.13")],
    navigator: visitor(UA.windows, 0, { copy: false }),
  });
  click(blocked.buttons[0]);
  await settle();
  assert.equal(blocked.status.textContent, "Open getdayboard.com/download");
  blocked.timers[0].callback();
  assert.equal(blocked.buttons[0].textContent, "Send the link to my Mac");
});

test("the thanks page starts no download off a Mac", () => {
  const view = page({ thanks: true, hash: "#1.3.13", navigator: visitor(UA.iphone, 5) });
  assert.equal(view.start.hidden, true);
  assert.equal(view.idle.hidden, false);
  assert.equal(view.timers.length, 0);
});

test("pages with a download button say DayBoard is for a Mac, hidden until the script shows it", async () => {
  for (const name of ["index.html", "download.html"])
    assert.match(
      (await read(name)).replace(/\s+/g, " "),
      /<p class="mac-only" data-mac-only hidden> DayBoard is for Apple silicon Macs\./,
      name,
    );
});

test("every download button has a Mac note and a spoken status in its section", async () => {
  for (const name of ["index.html", "download.html"]) {
    const buttons = (await read(name))
      .split(/<section\b/)
      .filter((part) => /\sdata-download\s/.test(part));
    assert.ok(buttons.length, name);
    for (const section of buttons) {
      assert.match(section, /data-mac-only hidden/, name);
      assert.match(section, /<span data-mac-status role="status"><\/span>/, name);
    }
  }
  const card = (await read("index.html")).split('id="price-free-title"')[1].split("</article>")[0];
  assert.match(card, /data-mac-only hidden[\s\S]*data-mac-status role="status"/);
  assert.match(
    await read("thanks.html"),
    /data-mac-only hidden>[\s\S]*?nothing was downloaded here/,
  );
});

test("the thanks page is not indexed, names no version and works without scripts", async () => {
  const html = await read("thanks.html");
  assert.match(html, /<meta name="robots" content="noindex" \/>/);
  assert.doesNotMatch(html, /releases\/download/);
  assert.match(html, /<p data-download-start hidden>/);
  assert.match(html, /<p data-download-idle>[\s\S]*?href="\/download"/);
  assert.doesNotMatch(await read("sitemap.xml"), /thanks/);
});

test("the privacy page says download starts are counted", async () => {
  assert.match(
    (await read("privacy.html")).replace(/\s+/g, " "),
    /A download button opens a thanks page first, so those totals include how many downloads were started\./,
  );
});

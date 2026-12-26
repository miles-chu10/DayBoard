import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../website/assets/site.js", import.meta.url), "utf8");

const launchPriceEnds = Date.UTC(2027, 0, 1, 7, 59);

// Runs the real site script with a given buyUrl against stand-ins for the buy button, a buy
// button that sits beside a stated price and the "checkout isn't open yet" note, and returns
// them after the script ran.
function run(buyUrl, now = launchPriceEnds - 60_000) {
  assert.equal(source.match(/buyUrl: "[^"]*"/g)?.length, 1);
  const script = source.replace(/buyUrl: "[^"]*"/, `buyUrl: ${JSON.stringify(buyUrl)}`);
  const button = { hidden: true, href: undefined, dataset: { buy: "pricing" } };
  const untagged = { hidden: true, href: undefined, dataset: { buy: "" } };
  const priced = { hidden: true, href: undefined, dataset: { buy: "home-pricing" } };
  const note = { hidden: false };
  const lists = {
    "a[data-buy]": [button, untagged, priced],
    "a[data-buy][data-buy-quoted]": [priced],
    "[data-buy-pending]": [note],
  };
  class FixedDate extends Date {
    static now() {
      return now;
    }
  }
  vm.runInNewContext(script, {
    Date: FixedDate,
    document: {
      querySelector: () => null,
      querySelectorAll: (selector) => lists[selector] ?? [],
    },
    window: { scrollY: 0, addEventListener() {} },
    location: { hostname: "getdayboard.com" },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
    },
    URL,
  });
  return { button, untagged, priced, note };
}

test("the shipped site points its buy buttons at the live checkout page", () => {
  assert.match(source, /buyUrl: "https:\/\/api\.getdayboard\.com\/buy"/);
});

test("an empty checkout address keeps the buy button hidden and says checkout isn't open", () => {
  const { button, note } = run("");
  assert.equal(button.hidden, true);
  assert.equal(button.href, undefined);
  assert.equal(note.hidden, false);
});

test("an HTTPS checkout address shows the buy button, keeps its tag and hides the note", () => {
  const { button, untagged, note } = run("https://api.getdayboard.com/buy");
  assert.equal(button.hidden, false);
  assert.equal(button.href, "https://api.getdayboard.com/buy?from=pricing");
  assert.equal(untagged.href, "https://api.getdayboard.com/buy");
  assert.equal(note.hidden, true);
});

test("a buy link beside a stated price quotes that price in cents, and follows the cutoff", () => {
  const before = run("https://api.getdayboard.com/buy");
  assert.equal(before.priced.href, "https://api.getdayboard.com/buy?from=home-pricing&quoted=500");
  // A link with no price beside it quotes none, so checkout shows its page.
  assert.equal(before.button.href, "https://api.getdayboard.com/buy?from=pricing");
  for (const now of [launchPriceEnds, launchPriceEnds + 86_400_000 * 30]) {
    const { priced, button } = run("https://api.getdayboard.com/buy", now);
    assert.equal(priced.href, "https://api.getdayboard.com/buy?from=home-pricing&quoted=900");
    assert.equal(button.href, "https://api.getdayboard.com/buy?from=pricing");
  }
  const closed = run("");
  assert.equal(closed.priced.href, undefined);
  assert.equal(closed.priced.hidden, true);
});

test("a non-HTTPS or malformed checkout address keeps the button hidden", () => {
  for (const url of ["http://api.getdayboard.com/buy", "javascript:alert(1)", "not a url"]) {
    const { button, priced, note } = run(url);
    assert.equal(button.hidden, true, url);
    assert.equal(priced.href, undefined, url);
    assert.equal(note.hidden, false, url);
  }
});

test("the pricing page links to checkout in its HTML, so buying works without scripts", async () => {
  const page = await readFile(new URL("../website/pricing.html", import.meta.url), "utf8");
  const address = source.match(/buyUrl: "([^"]*)"/)[1];
  assert.match(
    page,
    new RegExp(`<a\\s+class="button"\\s+data-buy="pricing"\\s+href="${address}\\?from=pricing"`),
  );
  assert.match(
    flatten(page),
    /AI is free for 14 days from the first time you use it\. Pro is <span data-price>\$5<\/span> once/,
  );
});

test("no page says checkout isn't open, since checkout is live", async () => {
  for (const name of [
    "index.html",
    "download.html",
    "pricing.html",
    "thanks.html",
    "compare.html",
  ]) {
    const page = await readFile(new URL(`../website/${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(page, /Checkout isn't open yet/, name);
  }
});

test("the download page offers DayBoard Pro beside the download, in its HTML", async () => {
  const page = await readFile(new URL("../website/download.html", import.meta.url), "utf8");
  const address = source.match(/buyUrl: "([^"]*)"/)[1];
  const buyLinks = [
    ...page.matchAll(/<a\s+class="button[^"]*"\s+data-buy="([^"]*)"\s+href="([^"]*)"/g),
  ];
  assert.deepEqual(
    buyLinks.map(([, tag]) => tag),
    ["download-started", "download-page"],
    "the download-started note and the Pro offer",
  );
  for (const [, tag, href] of buyLinks) assert.equal(href, `${address}?from=${tag}`);
  assert.match(page, /<a\s+class="button"\s+data-download\s+href="[^"]+\.dmg"/);
  assert.match(page, /<div class="download-started" data-download-started role="status" hidden>/);
});

test("every site buy link names where it sits, and its HTML link carries that tag", async () => {
  const address = source.match(/buyUrl: "([^"]*)"/)[1];
  const tags = new Set();
  for (const name of [
    "index.html",
    "download.html",
    "pricing.html",
    "thanks.html",
    "compare.html",
  ]) {
    const page = await readFile(new URL(`../website/${name}`, import.meta.url), "utf8");
    const links = [...page.matchAll(/<a\b[^>]*\bdata-buy\b[^>]*>/g)].map(([tag]) => tag);
    assert.ok(links.length > 0, name);
    for (const link of links) {
      const [, tag, href] = link.match(/data-buy="([a-z0-9-]{1,32})"\s+href="([^"]*)"/) ?? [];
      assert.ok(tag, `${name}: ${link}`);
      assert.equal(href, `${address}?from=${tag}`, name);
      tags.add(tag);
    }
  }
  assert.deepEqual([...tags].sort(), [
    "compare",
    "download-page",
    "download-started",
    "download-thanks",
    "home-download-started",
    "home-pricing",
    "pricing",
  ]);
});

test("only buy links that sit beside a stated price ask checkout to skip its price page", async () => {
  const quoted = new Set();
  const plain = new Set();
  for (const name of [
    "index.html",
    "download.html",
    "pricing.html",
    "thanks.html",
    "compare.html",
  ]) {
    const page = await readFile(new URL(`../website/${name}`, import.meta.url), "utf8");
    for (const [link] of page.matchAll(/<a\b[^>]*\bdata-buy\b[^>]*>/g)) {
      const tag = link.match(/data-buy="([a-z0-9-]{1,32})"/)[1];
      if (/\sdata-buy-quoted[\s>]/.test(link)) {
        quoted.add(tag);
        assert.match(page, /<span data-price>\$5<\/span>/, `${name}: ${tag} has a price to quote`);
      } else plain.add(tag);
    }
  }
  assert.deepEqual([...quoted].sort(), [
    "compare",
    "download-page",
    "download-started",
    "home-download-started",
    "home-pricing",
    "pricing",
  ]);
  // The thanks page states no price beside its button, so checkout shows it there.
  assert.deepEqual([...plain], ["download-thanks"]);
});

// The formatter wraps tags across lines, so compare markup with runs of whitespace collapsed.
const flatten = (html) => html.replace(/\s+/g, " ").replace(/ >/g, ">");
const pricedPages = [
  "index.html",
  "download.html",
  "pricing.html",
  "compare.html",
  "license.html",
  "support.html",
  "google-tasks-mac.html",
];

// Runs the real site script at a given time against stand-ins for a price, a launch note and the
// countdown, and returns them after the script ran.
function runAt(now) {
  const price = { textContent: "$5", removed: false };
  const note = {
    removed: false,
    remove() {
      this.removed = true;
    },
  };
  const countdown = { textContent: "$5 until December 31, 2026, then $9.", removed: false };
  countdown.remove = () => (countdown.removed = true);
  const lists = {
    "[data-price]": [price],
    "[data-launch-note], [data-launch-countdown]": [note, countdown],
    "[data-launch-countdown]": [countdown],
  };
  class FixedDate extends Date {
    static now() {
      return now;
    }
  }
  vm.runInNewContext(source, {
    Date: FixedDate,
    document: {
      querySelector: () => null,
      querySelectorAll: (selector) => lists[selector] ?? [],
    },
    window: { scrollY: 0, addEventListener() {} },
    location: { hostname: "getdayboard.com" },
    IntersectionObserver: class {
      observe() {}
      unobserve() {}
    },
    URL,
  });
  return { price, note, countdown };
}

test("the site and the billing cutover end the launch price at the same moment", () => {
  assert.match(source, /const launchPriceEnds = Date\.UTC\(2027, 0, 1, 7, 59\);/);
  assert.equal(new Date(launchPriceEnds).toISOString(), "2027-01-01T07:59:00.000Z");
});

test("before the cutoff prices stay $5 and launch wording stays", () => {
  const { price, note, countdown } = runAt(launchPriceEnds - 60_000);
  assert.equal(price.textContent, "$5");
  assert.equal(note.removed, false);
  assert.equal(countdown.removed, false);
  assert.equal(countdown.textContent, "Last day at the $5 launch price, then $9.");
});

test("from the cutoff every marked price reads $9 and launch wording is removed", () => {
  for (const now of [launchPriceEnds, launchPriceEnds + 86_400_000 * 30]) {
    const { price, note, countdown } = runAt(now);
    assert.equal(price.textContent, "$9");
    assert.equal(note.removed, true);
    assert.equal(countdown.removed, true);
  }
});

test("every public price is marked, so the cutoff can't leave a stale $5 behind", async () => {
  for (const name of pricedPages) {
    const page = flatten(await readFile(new URL(`../website/${name}`, import.meta.url), "utf8"));
    assert.match(page, /<span data-price>\$5<\/span>/, name);
    const unmarked = page
      .replace(/<span\b[^>]*\bdata-launch-(?:note|countdown)\b[^>]*>[\s\S]*?<\/span>/g, "")
      .replaceAll("<span data-price>$5</span>", "");
    assert.doesNotMatch(unmarked, /\$[59]\b/, name);
  }
});

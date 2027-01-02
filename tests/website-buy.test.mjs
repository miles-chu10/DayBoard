import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import vm from "node:vm";

const source = await readFile(new URL("../website/assets/site.js", import.meta.url), "utf8");

// Runs the real site script with a given buyUrl against stand-ins for the buy button, a buy
// button that sits beside a stated price and the "checkout isn't open yet" note, and returns
// them after the script ran.
function run(buyUrl) {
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
  vm.runInNewContext(script, {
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

test("a buy link beside a stated price quotes that price in cents", () => {
  const { priced, button } = run("https://api.getdayboard.com/buy");
  assert.equal(priced.href, "https://api.getdayboard.com/buy?from=home-pricing&quoted=900");
  // A link with no price beside it quotes none, so checkout shows its page.
  assert.equal(button.href, "https://api.getdayboard.com/buy?from=pricing");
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
    /AI is free for 14 days from the first time you use it\. Pro is <span data-price>\$9<\/span> once/,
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
    ["header", "download-started", "download-page"],
    "the header, the download-started note and the Pro offer",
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
    "header",
    "home-download-started",
    "home-pricing",
    "pricing",
  ]);
});

test("every page's header offers Pro at its price as the filled button, before a quiet Download", async () => {
  const address = source.match(/buyUrl: "([^"]*)"/)[1];
  const pages = (await readdir(new URL("../website/", import.meta.url))).filter((name) =>
    name.endsWith(".html"),
  );
  assert.equal(pages.length, 15);
  for (const name of pages) {
    const page = flatten(await readFile(new URL(`../website/${name}`, import.meta.url), "utf8"));
    const nav = page.slice(page.indexOf('<nav class="nav wrap"'), page.indexOf("</nav>"));
    const link = nav.match(/<a class="button nav-buy".*?<\/a>/)?.[0];
    assert.ok(link, name);
    assert.ok(
      link.includes(`data-buy="header" href="${address}?from=header" data-buy-quoted`),
      `${name}: ${link}`,
    );
    assert.equal(link.replace(/<[^>]*>/g, "").trim(), "Get Pro, $9", name);
    assert.match(link, /<span data-price>\$9<\/span>/, name);
    const download = nav.indexOf('<a class="button button-quiet" href="/download"');
    assert.ok(download > nav.indexOf("nav-buy"), name);
  }
});

test("the homepage's top line keeps its text in one flex item, so Pro and $9 stay a space apart", async () => {
  const page = flatten(await readFile(new URL("../website/index.html", import.meta.url), "utf8"));
  const badge = page.match(/<p class="c-badge.*?<\/p>/)[0];
  assert.match(
    badge,
    /<span ?>DayBoard [^<]* · Pro <span data-price>\$9<\/span><\/span ?> ?<\/p>$/,
  );
});

test("the thanks page's button states the price it charges, once", async () => {
  const page = flatten(await readFile(new URL("../website/thanks.html", import.meta.url), "utf8"));
  const main = page.slice(page.indexOf("<main"), page.indexOf("</main>"));
  assert.match(main, /data-buy="download-thanks"[^>]* data-buy-quoted/);
  assert.match(main, /Get DayBoard Pro, <span data-price>\$9<\/span> once/);
  assert.equal(main.match(/\$9/g).length, 1);
});

test("the pricing card says tax is included", async () => {
  const page = flatten(await readFile(new URL("../website/pricing.html", import.meta.url), "utf8"));
  const card = page.slice(page.indexOf('id="buy"'), page.indexOf("</aside>"));
  assert.match(card, /Tax included\./);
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
        assert.match(page, /<span data-price>\$9<\/span>/, `${name}: ${tag} has a price to quote`);
      } else plain.add(tag);
    }
  }
  assert.deepEqual([...quoted].sort(), [
    "compare",
    "download-page",
    "download-started",
    "download-thanks",
    "header",
    "home-download-started",
    "home-pricing",
    "pricing",
  ]);
  assert.deepEqual([...plain], []);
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
  "apple-reminders-google-tasks.html",
];

test("every public price is $9, with no launch wording left", async () => {
  for (const name of pricedPages) {
    const page = flatten(await readFile(new URL(`../website/${name}`, import.meta.url), "utf8"));
    assert.match(page, /<span data-price>\$9<\/span>/, name);
    const unmarked = page.replaceAll("<span data-price>$9</span>", "");
    assert.doesNotMatch(unmarked, /\$[59]\b/, name);
    assert.doesNotMatch(page, /launch price|data-launch|priceValidUntil/i, name);
  }
});

test("search engines are told the same $9 price", async () => {
  const page = await readFile(new URL("../website/index.html", import.meta.url), "utf8");
  const prices = [...page.matchAll(/"price": "([^"]*)"/g)].map(([, price]) => price);
  assert.deepEqual(prices, ["0", "9"]);
});

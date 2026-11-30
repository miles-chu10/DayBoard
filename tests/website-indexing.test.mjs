import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const site = join(import.meta.dirname, "..", "website");
const read = (name) => readFileSync(join(site, name), "utf8");
const pages = readdirSync(site).filter((name) => name.endsWith(".html"));
const pagePath = (name) => (name === "index.html" ? "/" : `/${name.slice(0, -".html".length)}`);

// Same matching as Cloudflare's asset router for _redirects: exact static rules first, then the
// first matching splat or :placeholder rule (workers-shared asset-worker/src/utils/rules-engine.ts).
function redirectsMatcher(text) {
  const rules = text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const [from, to, status = "302"] = line.split(/\s+/);
      return { from, to, status: Number(status) };
    });
  const isStatic = (rule) => !/\*|:[A-Za-z]\w*/.test(rule.from);
  const dynamic = rules
    .filter((rule) => !isStatic(rule))
    .map((rule) => {
      const source = rule.from
        .split("*")
        .map((part) => part.replace(/[-/\\^$*+?.()|[\]{}]/g, "\\$&"))
        .join("(?<splat>.*)")
        .replace(/:([A-Za-z]\w*)/g, "(?<$1>[^/]+)");
      return { ...rule, regExp: new RegExp(`^${source}$`) };
    });
  return (pathname) => {
    const exact = rules.find((rule) => isStatic(rule) && rule.from === pathname);
    if (exact) return { status: exact.status, to: exact.to };
    for (const rule of dynamic) {
      const groups = rule.regExp.exec(pathname)?.groups;
      if (!groups) continue;
      const to = Object.entries(groups).reduce(
        (url, [k, v]) => url.replaceAll(`:${k}`, v),
        rule.to,
      );
      return { status: rule.status, to };
    }
    return null;
  };
}

const sitemap = [...read("sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
const sitemapPaths = sitemap.map((url) => new URL(url).pathname);

test("every page variant reaches its canonical URL in one permanent redirect", () => {
  const redirect = redirectsMatcher(read("_redirects"));
  for (const path of sitemapPaths) {
    assert.equal(redirect(path), null, `${path} is served, not redirected`);
    const variants =
      path === "/"
        ? ["/index", "/index.html", "/index/"]
        : [`${path}/`, `${path}.html`, `${path}/index.html`];
    for (const variant of variants) {
      assert.deepEqual(redirect(variant), { status: 301, to: path }, variant);
    }
  }
});

test("redirect rules leave files other than pages alone", () => {
  const redirect = redirectsMatcher(read("_redirects"));
  const files = (dir, prefix = "") =>
    readdirSync(join(site, dir), { withFileTypes: true }).flatMap((entry) =>
      entry.isDirectory()
        ? files(join(dir, entry.name), `${prefix}/${entry.name}`)
        : [`${prefix}/${entry.name}`],
    );
  for (const file of files(".").filter((path) => !path.endsWith(".html"))) {
    assert.equal(redirect(file), null, file);
  }
});

test("the sitemap lists exactly the indexable pages, each by its own canonical URL", () => {
  const indexable = [];
  for (const name of pages) {
    const html = read(name);
    if (/<meta name="robots" content="noindex"/.test(html)) continue;
    const canonical = /<link rel="canonical" href="([^"]+)"/.exec(html)?.[1];
    assert.equal(canonical, `https://getdayboard.com${pagePath(name)}`, name);
    indexable.push(canonical);
  }
  assert.deepEqual([...sitemap].sort(), indexable.sort());
});

test("internal links use canonical URLs: no .html, index.html, trailing slash or www", () => {
  const sources = [...pages, "assets/site.js"].map((name) => [name, read(name)]);
  for (const [name, text] of sources) {
    for (const [, href] of text.matchAll(/(?:href="|location\.assign\(`)([^"`]+)/g)) {
      const internal = href.startsWith("/") || /^https?:\/\/(www\.)?getdayboard\.com/.test(href);
      if (!internal && /^[a-z]+:|^#|^assets\//.test(href)) continue;
      const path = href.replace(/^https:\/\/getdayboard\.com/, "").replace(/[#?].*$/, "");
      assert.doesNotMatch(href, /^https?:\/\/www\.|^http:/, `${name}: ${href}`);
      assert.doesNotMatch(path, /\.html$|\/index$/, `${name}: ${href}`);
      assert.ok(path === "" || path === "/" || !path.endsWith("/"), `${name}: ${href}`);
    }
  }
});

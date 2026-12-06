import assert from "node:assert/strict";
import { createServer } from "node:net";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const {
  groupSubscriptions,
  isPublicAddress,
  parseListUnsubscribe,
  parseMailto,
  pinnedLookup,
  postOneClick,
  resolveOneClickTarget,
  safeOneClickUrl,
} = await loadTs("main/services/mail-subscriptions.ts");

test("List-Unsubscribe headers become one-click, email or browser methods", () => {
  assert.deepEqual(
    parseListUnsubscribe(
      "<mailto:u@x.com?subject=bye>, <https://x.com/u/1>",
      "List-Unsubscribe=One-Click",
    ),
    { oneClick: "https://x.com/u/1", mailto: "mailto:u@x.com?subject=bye" },
  );
  assert.deepEqual(parseListUnsubscribe("<https://x.com/prefs>", ""), {
    url: "https://x.com/prefs",
  });
  // Plain HTTP is never followed.
  assert.deepEqual(parseListUnsubscribe("<http://x.com/u>", "List-Unsubscribe=One-Click"), {});
  assert.deepEqual(parseListUnsubscribe("", ""), {});
});

test("senders group by address with how many of their emails were opened", () => {
  const message = (fromEmail, unread, date, header = "<mailto:leave@list.com>") => ({
    from: "Weekly",
    fromEmail,
    listUnsubscribe: header,
    listUnsubscribePost: "",
    unread,
    date,
  });
  const groups = groupSubscriptions([
    message("news@a.com", true, 1),
    message("NEWS@a.com", false, 3),
    message("news@a.com", true, 2),
    message("solo@b.com", false, 5),
    message("friend@c.com", false, 9, ""),
  ]);
  assert.deepEqual(
    groups.map(({ email, count, opened, lastAt }) => [email, count, opened, lastAt]),
    [
      ["news@a.com", 3, 1, 3],
      ["solo@b.com", 1, 1, 5],
    ],
  );
});

test("one-click URLs must be public HTTPS", () => {
  assert.equal(safeOneClickUrl("https://list.example.com/u?x=1")?.hostname, "list.example.com");
  assert.equal(safeOneClickUrl("https://8.8.8.8/u")?.hostname, "8.8.8.8");
  assert.equal(safeOneClickUrl("https://[2606:4700::1111]/u")?.hostname, "[2606:4700::1111]");
  for (const bad of [
    "http://list.example.com/u",
    "https://localhost/u",
    "https://app.localhost/u",
    "https://127.0.0.1/u",
    "https://2130706433/u",
    "https://10.0.0.5/u",
    "https://100.100.1.1/u",
    "https://192.168.1.1/u",
    "https://172.20.0.1/u",
    "https://169.254.169.254/latest",
    "https://0.0.0.0/u",
    "https://[::1]/u",
    "https://[::ffff:7f00:1]/u",
    "https://[::ffff:808:808]/u",
    "https://[fe80::1]/u",
    "https://[fd00::1]/u",
    "https://0x7f.1/u",
    "https://printer.local/u",
    "https://user:pass@list.example.com/u",
    "not a url",
  ])
    assert.equal(safeOneClickUrl(bad), null, bad);
});

test("special-use addresses are rejected while public addresses remain allowed", () => {
  for (const address of [
    "64:ff9b::7f00:1",
    "64:ff9b:1::a00:1",
    "::7f00:1",
    "100::1",
    "2001:0:4136:e378:8000:63bf:3fff:fdd2",
    "2001:db8::1",
    "2002:7f00:1::1",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "::",
    "::1",
  ])
    assert.equal(isPublicAddress(address), false, address);
  for (const address of ["8.8.8.8", "1.1.1.1", "2606:4700:4700::1111", "2001:4860:4860::8888"])
    assert.equal(isPublicAddress(address), true, address);
  assert.equal(safeOneClickUrl("https://[64:ff9b::7f00:1]/u"), null);
});

test("one-click targets reject private DNS answers and keep public DNS answers", async () => {
  const resolve = (answers) => async () => answers;
  assert.equal(
    await resolveOneClickTarget(
      "https://list.example.com/u",
      resolve([{ address: "10.0.0.1", family: 4 }]),
    ),
    null,
  );
  assert.equal(
    await resolveOneClickTarget(
      "https://list.example.com/u",
      resolve([
        { address: "93.184.215.14", family: 4 },
        { address: "10.0.0.1", family: 4 },
      ]),
    ),
    null,
  );
  assert.equal(
    await resolveOneClickTarget(
      "https://list.example.com/u",
      resolve([{ address: "100.100.1.1", family: 4 }]),
    ),
    null,
  );
  assert.equal(
    await resolveOneClickTarget(
      "https://list.example.com/u",
      resolve([{ address: "::ffff:7f00:1", family: 6 }]),
    ),
    null,
  );
  assert.equal(
    await resolveOneClickTarget("https://list.example.com/u", async () => {
      throw new Error("DNS failed");
    }),
    null,
  );
  const target = await resolveOneClickTarget(
    "https://list.example.com/u",
    resolve([
      { address: "93.184.215.14", family: 4 },
      { address: "1.1.1.1", family: 4 },
    ]),
  );
  assert.deepEqual(
    target && {
      addresses: target.addresses,
      hostname: target.url.hostname,
    },
    {
      addresses: [
        { address: "93.184.215.14", family: 4 },
        { address: "1.1.1.1", family: 4 },
      ],
      hostname: "list.example.com",
    },
  );
  assert.deepEqual(
    await resolveOneClickTarget("https://8.8.8.8/u", async () => {
      assert.fail("IP literals must not be resolved");
    }).then(({ addresses }) => addresses),
    [{ address: "8.8.8.8", family: 4 }],
  );
});

test("pinned lookup supports both Node lookup callback shapes", () => {
  const addresses = [
    { address: "93.184.215.14", family: 4 },
    { address: "1.1.1.1", family: 4 },
  ];
  const lookup = pinnedLookup(addresses);
  lookup("ignored.example", { all: true }, (error, addresses) => {
    assert.equal(error, null);
    assert.deepEqual(addresses, [
      { address: "93.184.215.14", family: 4 },
      { address: "1.1.1.1", family: 4 },
    ]);
  });
  lookup("also-ignored.example", {}, (error, address, family) => {
    assert.equal(error, null);
    assert.equal(address, "93.184.215.14");
    assert.equal(family, 4);
  });
});

test("one-click POST connects to pinned addresses without DNS or TLS", async () => {
  let connections = 0;
  let listening = false;
  const server = createServer((socket) => {
    connections += 1;
    socket.destroy();
  });
  try {
    await new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    listening = true;
    const address = server.address();
    assert.ok(address && typeof address === "object");
    const post = (addresses) =>
      postOneClick(
        { url: new URL(`https://unsubscribe.invalid:${address.port}/u`), addresses },
        1_000,
      );
    await assert.rejects(post([{ address: "127.0.0.1", family: 4 }]));
    assert.equal(connections, 1);
    await assert.rejects(
      post([
        { address: "127.0.0.2", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ]),
    );
    assert.equal(connections, 2);
  } finally {
    if (listening) await new Promise((resolve) => server.close(resolve));
  }
});

test("mailto links use fixed text and stay on the sender's domain", () => {
  assert.deepEqual(
    parseMailto("mailto:leave@list.com?subject=Stop%20please&body=bye", "news@list.com"),
    {
      to: "leave@list.com",
      subject: "unsubscribe",
      body: "unsubscribe",
    },
  );
  assert.equal(
    parseMailto("mailto:someone@other.example?subject=x&body=y", "news@list.example"),
    null,
  );
  assert.deepEqual(parseMailto("mailto:leave@list.example", "news@mail.list.example"), {
    to: "leave@list.example",
    subject: "unsubscribe",
    body: "unsubscribe",
  });
  assert.deepEqual(parseMailto("mailto:u@unsub.list.example", "news@list.example"), {
    to: "u@unsub.list.example",
    subject: "unsubscribe",
    body: "unsubscribe",
  });
  assert.deepEqual(parseMailto("mailto:LEAVE@List.Example", "news@list.example"), {
    to: "LEAVE@List.Example",
    subject: "unsubscribe",
    body: "unsubscribe",
  });
  assert.equal(parseMailto("mailto:u@lists.acme.example", "news@mail.acme.example"), null);
  assert.equal(parseMailto("mailto:u@evillist.example", "news@list.example"), null);
  assert.equal(parseMailto("mailto:u@a.example", "news@example"), null);
  assert.equal(parseMailto("mailto:leave@list.com", ""), null);
  assert.equal(
    parseMailto("mailto:leave@list.example.", "news@list.example")?.to,
    "leave@list.example.",
  );
  assert.equal(
    parseMailto("mailto:leave@list.example", "news@list.example.")?.to,
    "leave@list.example",
  );
  assert.equal(parseMailto("mailto:not-an-address", "news@list.com"), null);
  assert.equal(parseMailto("mailto:a@b.com%0D%0ABcc:evil@x.com", "news@b.com"), null);
  assert.equal(parseMailto("https://x.com", "news@x.com"), null);
});

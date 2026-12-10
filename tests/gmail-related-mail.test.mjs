import assert from "node:assert/strict";
import test from "node:test";

import { fixtureImport } from "./fixture-imports.mjs";
import { loadTs } from "./helpers/load-ts.mjs";

const stubs = new Map([
  ["dayboard:platform", "export const logger = { warn() {} };"],
  ["nodemailer", "export default {};"],
  [
    "./gmail-account.js",
    `
    export async function readGmailCredentials() {
      return { email: "owner@example.test", password: "fixture" };
    }
    export async function clearGmailCredentials() {}
    export async function saveGmailCredentials() {}
    export function normalizeAppPassword(value) { return value; }
    `,
  ],
  [
    "./google-auth.js",
    `
    export class GoogleAuthError extends Error {}
    export async function getGoogleStatus() {
      return { connected: true, email: "owner@example.test" };
    }
    `,
  ],
  [
    "imapflow",
    `
    export class ImapFlow {
      usable = true;
      on() {}
      async connect() {}
      async list() { return [{ specialUse: "\\\\All", path: "All Mail" }]; }
      async getMailboxLock() { return { release() {} }; }
      async logout() {}
      async search(query, options) { return globalThis.__relatedMailFixture.search(query, options); }
      async *fetch(range, query) { yield* globalThis.__relatedMailFixture.fetch(range, query); }
    }
    `,
  ],
]);

const { searchRelatedMail, disconnectGmail } = await loadTs("main/services/gmail-imap.ts", [
  {
    name: "related-mail-fixtures",
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path }) => {
        const key = fixtureImport(path);
        if (stubs.has(key)) return { path: key, namespace: "related-mail-fixture" };
      });
      build.onLoad({ filter: /.*/, namespace: "related-mail-fixture" }, ({ path }) => ({
        contents: stubs.get(path),
      }));
    },
  },
]);

test("People cards get three distinct recent Gmail threads without changing meeting prep", async (t) => {
  const messages = Array.from({ length: 210 }, (_, index) => {
    const uid = index + 1;
    const threadId = String(uid < 4 ? uid : 4);
    return {
      uid,
      emailId: String(uid),
      threadId,
      internalDate: new Date(Date.UTC(2026, 10, uid === 4 ? 25 : 1, 0, index)),
      envelope: { subject: `Message ${uid}` },
    };
  });
  const metadataFetches = [];
  const detailFetches = [];
  globalThis.__relatedMailFixture = {
    search({ gmraw }, options) {
      assert.deepEqual(options, { uid: true });
      assert.equal(gmraw, "(from:contact@example.test OR to:contact@example.test) newer_than:60d");
      return messages.map(({ uid }) => uid);
    },
    fetch(range, query) {
      const uids = range.split(",").map(Number);
      (query.envelope ? detailFetches : metadataFetches).push(uids);
      // IMAP may reply in sequence order, regardless of the requested order.
      return messages.filter(({ uid }) => uids.includes(uid));
    },
  };
  t.after(async () => {
    await disconnectGmail();
    delete globalThis.__relatedMailFixture;
  });

  const threads = await searchRelatedMail(["contact@example.test"], "", true);
  assert.deepEqual(
    threads.map(({ threadId }) => threadId),
    ["4", "3", "2"],
  );
  assert.deepEqual(
    threads.map(({ subject }) => subject),
    ["Message 4", "Message 3", "Message 2"],
  );
  assert.equal(metadataFetches.flat().length, messages.length);
  assert.deepEqual(detailFetches, [[4, 3, 2]]);

  const meetingPrep = await searchRelatedMail(["contact@example.test"], "");
  assert.equal(meetingPrep.length, 8);
  assert.deepEqual([...new Set(meetingPrep.map(({ threadId }) => threadId))], ["4"]);
  assert.equal(detailFetches[1].length, 8);
});

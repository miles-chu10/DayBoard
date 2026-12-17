import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, stat, writeFile, rename, mkdir } from "node:fs/promises";
import { writeFileSync, renameSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import test from "node:test";
import { build } from "esbuild";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

const ISSUER = "https://auth.openai.com";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const keys = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(keys.publicKey)), kid: "fixture", alg: "RS256", use: "sig" };
const bundle = await build({
  entryPoints: [
    new globalThis.URL("../main/services/ai/chatgpt-auth.ts", import.meta.url).pathname,
  ],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
  logLevel: "silent",
  plugins: [
    {
      name: "no-electron-or-live-profile",
      setup(api) {
        api.onResolve({ filter: /platform\/index\.js$/ }, () => ({
          path: "platform",
          namespace: "fixture",
        }));
        api.onResolve({ filter: /demo-data\.js$/ }, () => ({ path: "demo", namespace: "fixture" }));
        api.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path }) => ({
          loader: "js",
          contents:
            path === "demo"
              ? "export const isDemoMode = () => false;"
              : `export const app = { getPath() { throw Error("Production profile access forbidden"); } };
         export const safeStorage = { encryptString() { throw Error("Real Keychain forbidden"); }, decryptString() { throw Error("Real Keychain forbidden"); } };
         export const shell = { openExternal() { throw Error("Real browser forbidden"); } };`,
        }));
      },
    },
  ],
});
const { createChatGPTAuth } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
);
const response = (data, status = 200) =>
  new globalThis.Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
const deferred = () => {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

async function fixture(t, overrides = {}) {
  const dir = await mkdtemp(join(tmpdir(), "dayboard-chatgpt-auth-"));
  const file = join(dir, "chatgpt-auth.bin");
  const key = randomBytes(32);
  const f = {
    dir,
    file,
    opened: [],
    requests: [],
    codes: new Map(),
    refreshCalls: 0,
    writes: 0,
    now: Date.now(),
    failWrites: false,
    failEncrypt: false,
    failRead: false,
    encryptHook: undefined,
    refreshHandler: undefined,
    tokenHandler: undefined,
    revokeHandler: undefined,
    discoveryHandler: undefined,
  };
  const encrypt = async (value) => {
    if (f.encryptHook) await f.encryptHook(value);
    if (f.failEncrypt) throw Error("SECRET_KEYCHAIN_ERROR");
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv);
    return Buffer.concat([iv, cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()]);
  };
  const decrypt = async (value) => {
    const decipher = createDecipheriv("aes-256-gcm", key, value.subarray(0, 12));
    decipher.setAuthTag(value.subarray(-16));
    return Buffer.concat([decipher.update(value.subarray(12, -16)), decipher.final()]).toString(
      "utf8",
    );
  };
  f.persisted = async () => JSON.parse(await decrypt(await readFile(file)));
  f.sign = async (nonce, client, claims = {}) =>
    new SignJWT({ sub: "subject-one", nonce, email: "same@example.test", ...claims })
      .setProtectedHeader({ alg: "RS256", kid: "fixture" })
      .setIssuer(ISSUER)
      .setAudience(client)
      .setIssuedAt(Math.floor(f.now / 1000))
      .setExpirationTime(Math.floor(f.now / 1000) + 3600)
      .sign(keys.privateKey);
  const deps = {
    path: () => file,
    encrypt,
    decrypt,
    now: () => f.now,
    disabled: () => false,
    attemptTimeoutMs: 5000,
    requestTimeoutMs: 1000,
    revocationBackoffMs: 1,
    read: async (path) => {
      if (f.failRead) throw Error("SECRET_READ_ERROR");
      try {
        return await readFile(path);
      } catch (error) {
        if (error.code === "ENOENT") return null;
        throw error;
      }
    },
    write: async (path, data) => {
      f.writes++;
      if (f.failWrites) throw Error("SECRET_WRITE_ERROR");
      await mkdir(dir, { recursive: true });
      await writeFile(`${path}.tmp`, data, { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    },
    commit: (path, data) => {
      if (f.failWrites) throw Error("SECRET_COMMIT_ERROR");
      writeFileSync(`${path}.tmp`, data, { mode: 0o600 });
      renameSync(`${path}.tmp`, path);
    },
    openExternal: async (url) => {
      f.opened.push(new globalThis.URL(url));
    },
    fetch: async (input, init = {}) => {
      const url = String(input);
      f.requests.push({ url, init });
      if (url === `${ISSUER}/.well-known/openid-configuration`)
        return f.discoveryHandler
          ? f.discoveryHandler()
          : response({
              issuer: ISSUER,
              authorization_endpoint: `${ISSUER}/api/accounts/authorize`,
              token_endpoint: `${ISSUER}/api/accounts/oauth/token`,
              jwks_uri: `${ISSUER}/.well-known/jwks.json`,
              revocation_endpoint: `${ISSUER}/api/accounts/oauth/revoke`,
            });
      if (url === `${ISSUER}/.well-known/jwks.json`) return response({ keys: [jwk] });
      if (url === `${ISSUER}/api/accounts/oauth/revoke`)
        return f.revokeHandler
          ? f.revokeHandler(init)
          : new globalThis.Response(null, { status: 200 });
      if (url === `${ISSUER}/api/accounts/oauth/token`) {
        const form = new globalThis.URLSearchParams(init.body);
        if (form.get("grant_type") === "refresh_token") {
          f.refreshCalls++;
          return f.refreshHandler
            ? f.refreshHandler(form)
            : response({
                access_token: "refreshed-access",
                refresh_token: "rotated-refresh",
                token_type: "Bearer",
                expires_in: 3600,
              });
        }
        if (f.tokenHandler) return f.tokenHandler(form);
        const item = f.codes.get(form.get("code"));
        assert.ok(item, "Only fixture authorization codes can be exchanged");
        assert.equal(form.get("redirect_uri"), item.url.searchParams.get("redirect_uri"));
        assert.equal(form.get("client_id"), item.client);
        assert.equal(
          createHash("sha256").update(form.get("code_verifier")).digest("base64url"),
          item.url.searchParams.get("code_challenge"),
        );
        assert.equal(form.get("resource"), "https://api.openai.com/v1");
        return response({
          access_token: `access-${item.client}`,
          refresh_token: `refresh-${item.client}`,
          token_type: "Bearer",
          expires_in: 3600,
          scope: SCOPES,
          id_token: await f.sign(item.url.searchParams.get("nonce"), item.client),
          ...item.tokens,
        });
      }
      throw Error(`Unmocked outbound request: ${url}`);
    },
    ...overrides,
  };
  f.auth = createChatGPTAuth(deps);
  const services = [f.auth];
  f.restart = () => {
    f.auth.disposeChatGPT();
    f.auth = createChatGPTAuth(deps);
    services.push(f.auth);
  };
  f.wait = async (predicate) => {
    for (let n = 0; n < 300; n++) {
      if (await predicate()) return;
      await delay(5);
    }
    throw Error("Fixture condition did not settle");
  };
  f.begin = async (options = {}) => {
    const count = f.opened.length;
    const state = await f.auth.startChatGPTSignIn(options);
    assert.equal(state.status, "connecting");
    await f.wait(() => f.opened.length > count);
    return f.opened.at(-1);
  };
  f.callback = async (url, params = {}, tokens = {}) => {
    const client =
      params.client_id ??
      (url.searchParams.get("client_id") === "dynamic_agent_client"
        ? `oaiapp_fixture${f.codes.size}`
        : url.searchParams.get("client_id"));
    const code = `fixture-code-${f.codes.size}`;
    f.codes.set(code, { url, client, tokens });
    const callback = new globalThis.URL(url.searchParams.get("redirect_uri"));
    callback.search = new globalThis.URLSearchParams({
      code,
      state: url.searchParams.get("state"),
      client_id: client,
      ...params,
    }).toString();
    assert.equal(callback.hostname, "127.0.0.1");
    await globalThis.fetch(callback); // Only the disposable local callback listener is exercised.
    await f.wait(async () => (await f.auth.getChatGPTState()).status !== "connecting");
    return f.auth.getChatGPTState();
  };
  f.connect = async (options = {}, tokens = {}) => f.callback(await f.begin(options), {}, tokens);
  t.after(async () => {
    for (const service of services) service.disposeChatGPT();
    await rm(dir, { recursive: true, force: true });
  });
  return f;
}

test("new registration uses loopback/PKCE, encrypted persistence and safe restart state", async (t) => {
  const f = await fixture(t);
  let changes = 0;
  const unsubscribe = f.auth.subscribeChatGPT(() => changes++);
  const url = await f.begin({ newAccount: true });
  assert.equal(url.searchParams.get("client_id"), "dynamic_agent_client");
  assert.equal(url.searchParams.get("agent_name_hint"), "DayBoard");
  assert.match(url.searchParams.get("ext_agent_host_id"), /^urn:uuid:/);
  assert.equal(url.searchParams.get("scope"), SCOPES);
  assert.match(url.searchParams.get("redirect_uri"), /^http:\/\/127\.0\.0\.1:\d+\/auth\/callback$/);
  const state = await f.callback(url);
  assert.equal(state.status, "connected");
  assert.equal(state.sharing, true);
  assert.ok(changes >= 3);
  unsubscribe();
  assert.equal((await stat(f.file)).mode & 0o777, 0o600);
  const raw = await readFile(f.file, "utf8");
  assert.equal(raw.includes("refresh-"), false);
  assert.equal(raw.includes("example.test"), false);
  assert.equal(JSON.stringify(state).includes("access-"), false);
  const host = (await f.persisted()).hostId;
  assert.equal(state.sessionRevision, 1);
  assert.equal("sessionRevision" in (await f.persisted()), false);
  f.restart();
  assert.deepEqual(await f.auth.getChatGPTState(), { ...state, sessionRevision: 0 });
  const returning = await f.begin();
  assert.equal(returning.searchParams.get("ext_agent_host_id"), host);
  assert.match(returning.searchParams.get("client_id"), /^oaiapp_/);
  assert.equal(returning.searchParams.has("agent_name_hint"), false);
  assert.ok(returning.searchParams.get("id_token_hint"));
  await f.auth.cancelChatGPTSignIn();
});

test("host IDs are distinct across installations", async (t) => {
  const a = await fixture(t);
  const b = await fixture(t);
  assert.notEqual(
    (await a.begin()).searchParams.get("ext_agent_host_id"),
    (await b.begin()).searchParams.get("ext_agent_host_id"),
  );
});

for (const [label, params, pattern] of [
  ["state mismatch", { state: "wrong-state" }, /could not be verified/],
  ["denied consent", { error: "access_denied" }, /declined/],
  ["missing issued client", { client_id: "" }, /registration/],
])
  test(`${label} stops before token exchange and never exposes callback values`, async (t) => {
    const f = await fixture(t);
    const state = await f.callback(await f.begin(), params);
    assert.match(state.error, pattern);
    assert.equal(state.status, "disconnected");
    assert.equal(
      f.requests.some((r) => r.url.endsWith("/oauth/token")),
      false,
    );
    assert.equal(state.profiles.length, 0);
    assert.equal(JSON.stringify(state).includes("fixture-code"), false);
  });

test("failed code exchange retains registration and retries using its issued client", async (t) => {
  const f = await fixture(t);
  f.tokenHandler = () => response({ error: "invalid_grant", error_description: "SECRET" }, 400);
  const failed = await f.callback(await f.begin());
  assert.equal(failed.profiles.length, 1);
  assert.equal(failed.profiles[0].pending, true);
  assert.equal(failed.error.includes("SECRET"), false);
  f.restart();
  assert.equal((await f.auth.getChatGPTState()).activeProfileId, undefined);
  const url = await f.begin();
  assert.equal(url.searchParams.get("client_id"), "oaiapp_fixture0");
  f.tokenHandler = undefined;
  assert.equal((await f.callback(url)).status, "connected");
});

test("returning callback rejects another client without replacing credentials", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const before = await f.persisted();
  const state = await f.callback(await f.begin(), { client_id: "oaiapp_other" });
  assert.match(state.error, /registration/);
  assert.deepEqual(await f.persisted(), before);
});

for (const [name, alter] of [
  ["nonce", async (f, url, client) => f.sign("different-nonce", client)],
  [
    "identity",
    async (f, url, client) =>
      f.sign(url.searchParams.get("nonce"), client, { sub: "other-subject" }),
  ],
  ["audience", async (f, url) => f.sign(url.searchParams.get("nonce"), "oaiapp_other")],
  [
    "signature",
    async (f, url, client) =>
      `${(await f.sign(url.searchParams.get("nonce"), client)).slice(0, -30)}XXXXXXXXXXXXXXXXXXXXXXXXXXXXXX`,
  ],
  [
    "issuer",
    async (f, url, client) =>
      new SignJWT({ sub: "subject-one", nonce: url.searchParams.get("nonce") })
        .setProtectedHeader({ alg: "RS256", kid: "fixture" })
        .setIssuer("https://wrong.example")
        .setAudience(client)
        .setIssuedAt()
        .setExpirationTime("1h")
        .sign(keys.privateKey),
  ],
  [
    "expiry",
    async (f, url, client) =>
      new SignJWT({ sub: "subject-one", nonce: url.searchParams.get("nonce") })
        .setProtectedHeader({ alg: "RS256", kid: "fixture" })
        .setIssuer(ISSUER)
        .setAudience(client)
        .setIssuedAt()
        .setExpirationTime(Math.floor(f.now / 1000) - 10)
        .sign(keys.privateKey),
  ],
])
  test(`returning ${name} mismatch preserves the selected account`, async (t) => {
    const f = await fixture(t);
    await f.connect();
    const before = await f.persisted();
    const url = await f.begin();
    const state = await f.callback(
      url,
      {},
      { id_token: await alter(f, url, url.searchParams.get("client_id")) },
    );
    assert.match(state.error, /identity/);
    assert.deepEqual(await f.persisted(), before);
  });

test("missing sharing scope retains identity and requests consent only when enabling plan use", async (t) => {
  const f = await fixture(t);
  const state = await f.connect({}, { scope: "openid email profile resource.invoke" });
  assert.equal(state.status, "connected");
  assert.equal(state.sharing, false);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /plan usage is not enabled/,
  );
  const retry = await f.begin();
  assert.equal(retry.searchParams.get("prompt"), "consent");
  assert.equal(retry.searchParams.get("scope"), SCOPES);
});

test("equal-email registrations remain distinct; switching aborts old account work", async (t) => {
  const f = await fixture(t);
  const first = await f.connect();
  const second = await f.connect({ newAccount: true });
  assert.equal(second.profiles.length, 2);
  assert.equal(new Set(second.profiles.map((p) => p.label)).size, 2);
  assert.equal(second.profiles[0].email, second.profiles[1].email);
  const started = deferred();
  const finish = deferred();
  let requestSignal;
  const request = f.auth.withChatGPTAccess(async (token, signal) => {
    requestSignal = signal;
    started.resolve();
    await finish.promise;
    return token;
  });
  await started.promise;
  await f.auth.selectChatGPTProfile(first.activeProfileId);
  assert.equal(requestSignal.aborted, true);
  finish.resolve();
  await assert.rejects(request, /account changed/);
  assert.equal(await f.auth.withChatGPTAccess(async (token) => token), "access-oaiapp_fixture0");
});

test("refresh is single flight, rotates atomically and survives restart", async (t) => {
  const f = await fixture(t);
  await f.connect();
  f.now += 3_550_000;
  const gate = deferred();
  f.refreshHandler = async (form) => {
    assert.equal(form.get("refresh_token"), "refresh-oaiapp_fixture0");
    assert.equal(form.has("scope"), false);
    await gate.promise;
    return response({
      access_token: "rotated-access",
      refresh_token: "rotated-refresh",
      token_type: "Bearer",
      expires_in: 3600,
    });
  };
  const calls = Array.from({ length: 5 }, () => f.auth.withChatGPTAccess(async (token) => token));
  await f.wait(() => f.refreshCalls === 1);
  gate.resolve();
  assert.deepEqual(await Promise.all(calls), Array(5).fill("rotated-access"));
  assert.equal(f.refreshCalls, 1);
  assert.equal((await f.persisted()).profiles[0].tokens.refresh, "rotated-refresh");
  f.restart();
  assert.equal(await f.auth.withChatGPTAccess(async (token) => token), "rotated-access");
});

test("account switch during refresh saves rotation only for the original registration", async (t) => {
  const f = await fixture(t);
  const first = await f.connect();
  await f.connect({ newAccount: true });
  f.now += 3_550_000;
  const gate = deferred();
  f.refreshHandler = async () => {
    await gate.promise;
    return response({
      access_token: "second-rotated",
      refresh_token: "second-refresh",
      token_type: "Bearer",
      expires_in: 3600,
    });
  };
  const request = f.auth.withChatGPTAccess(async () => assert.fail("Old account must not run"));
  await f.wait(() => f.refreshCalls === 1);
  await f.auth.selectChatGPTProfile(first.activeProfileId);
  gate.resolve();
  await assert.rejects(request, /account changed/);
  const stored = await f.persisted();
  assert.equal(stored.activeProfileId, first.activeProfileId);
  assert.equal(stored.profiles[0].tokens.access, "access-oaiapp_fixture0");
  assert.equal(stored.profiles[1].tokens.access, "second-rotated");
});

test("unverified refreshed identity preserves replacement encrypted and blocks inference after restart", async (t) => {
  const f = await fixture(t);
  await f.connect();
  f.now += 3_550_000;
  f.refreshHandler = async () =>
    response({
      access_token: "untrusted-access",
      refresh_token: "replacement-refresh",
      token_type: "Bearer",
      expires_in: 3600,
      id_token: await f.sign("wrong", "oaiapp_fixture0", { sub: "other-subject" }),
    });
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /identity/,
  );
  const stored = await f.persisted();
  assert.equal(stored.profiles[0].tokens.refresh, "replacement-refresh");
  assert.equal(stored.profiles[0].subject, "subject-one");
  assert.equal(stored.profiles[0].tokens.verified, false);
  f.restart();
  assert.equal((await f.auth.getChatGPTState()).status, "reauth-required");
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /Sign in/,
  );
});

test("terminal refresh clears unusable tokens while transient failure preserves them", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const before = await f.persisted();
  f.now += 3_550_000;
  f.refreshHandler = () => response({ error: "temporary", message: "SECRET" }, 503);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /could not complete/,
  );
  assert.deepEqual(await f.persisted(), before);
  f.refreshHandler = () => response({ error: "refresh_token_reused" }, 400);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /session expired/,
  );
  assert.equal((await f.auth.getChatGPTState()).status, "reauth-required");
  assert.equal((await f.persisted()).profiles[0].tokens, undefined);
});

test("cancellation and timeout close listeners, and fresh retries have fresh state", async (t) => {
  const f = await fixture(t, { attemptTimeoutMs: 250 });
  const first = await f.begin();
  await f.auth.cancelChatGPTSignIn();
  await assert.rejects(globalThis.fetch(first.searchParams.get("redirect_uri")));
  const second = await f.begin();
  assert.notEqual(first.searchParams.get("state"), second.searchParams.get("state"));
  await f.wait(async () => (await f.auth.getChatGPTState()).status !== "connecting");
  assert.match((await f.auth.getChatGPTState()).error, /timed out/);
  await assert.rejects(globalThis.fetch(second.searchParams.get("redirect_uri")));
});

test("revocation retries, clears all tokens, retains registration and reports remote failure", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const host = (await f.persisted()).hostId;
  let count = 0;
  f.revokeHandler = (init) => {
    const form = new globalThis.URLSearchParams(init.body);
    assert.equal(form.get("token_type_hint"), "refresh_token");
    assert.equal(form.get("client_id"), "oaiapp_fixture0");
    count++;
    return new globalThis.Response(null, { status: 503 });
  };
  const state = await f.auth.disconnectChatGPT();
  assert.equal(count, 2);
  assert.equal(state.sharing, false);
  assert.match(state.error, /Remote revocation was not confirmed/);
  const stored = await f.persisted();
  assert.equal(stored.hostId, host);
  assert.equal(stored.profiles[0].tokens, undefined);
  const url = await f.begin();
  assert.equal(url.searchParams.get("client_id"), "oaiapp_fixture0");
  assert.equal(url.searchParams.has("id_token_hint"), false);
});

test("disconnect blocks requests immediately and revokes the latest in-flight rotation", async (t) => {
  const f = await fixture(t);
  await f.connect();
  f.now += 3_550_000;
  const gate = deferred();
  const revoked = deferred();
  let sentToken;
  f.refreshHandler = async () => {
    await gate.promise;
    return response({
      access_token: "new-access",
      refresh_token: "new-refresh",
      token_type: "Bearer",
      expires_in: 3600,
    });
  };
  f.revokeHandler = async (init) => {
    sentToken = new globalThis.URLSearchParams(init.body).get("token");
    await revoked.promise;
    return new globalThis.Response(null, { status: 200 });
  };
  const request = f.auth.withChatGPTAccess(async () => assert.fail());
  await f.wait(() => f.refreshCalls === 1);
  const disconnect = f.auth.disconnectChatGPT();
  gate.resolve();
  await assert.rejects(request, /account changed/);
  await f.wait(() => sentToken);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /Sign in/,
  );
  f.restart();
  const recovered = await f.auth.getChatGPTState();
  assert.equal(recovered.sharing, false);
  assert.equal(recovered.canDisconnect, true);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /Sign in/,
  );
  revoked.resolve();
  await disconnect;
  assert.equal(sentToken, "new-refresh");
});

test("storage failures never open browser or overwrite encrypted prior credentials", async (t) => {
  const f = await fixture(t);
  f.failEncrypt = true;
  await assert.rejects(f.auth.startChatGPTSignIn(), /saved securely/);
  assert.equal(f.opened.length, 0);
  f.failEncrypt = false;
  await f.connect();
  const before = await readFile(f.file);
  f.failWrites = true;
  await assert.rejects(f.auth.startChatGPTSignIn(), /saved securely/);
  assert.deepEqual(await readFile(f.file), before);
  f.restart();
  f.failRead = true;
  const state = await f.auth.getChatGPTState();
  assert.match(state.error, /read securely/);
  assert.equal(state.error.includes("SECRET"), false);
  assert.equal(state.sharing, false);
});

test("rotating refresh storage failure quarantines new tokens without using them", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const before = await readFile(f.file);
  f.now += 3_550_000;
  f.failWrites = true;
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /saved securely/,
  );
  assert.deepEqual(await readFile(f.file), before);
  assert.equal((await f.auth.getChatGPTState()).sharing, false);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /Sign in/,
  );
  f.failWrites = false;
  let revoked;
  f.revokeHandler = (init) => {
    revoked = new globalThis.URLSearchParams(init.body).get("token");
    return new globalThis.Response(null, { status: 200 });
  };
  await f.auth.disconnectChatGPT();
  assert.equal(revoked, "rotated-refresh");
});

test("changed discovery fails closed before opening browser", async (t) => {
  const f = await fixture(t);
  f.discoveryHandler = () => response({ issuer: "https://attacker.invalid" });
  await f.auth.startChatGPTSignIn();
  await f.wait(async () => (await f.auth.getChatGPTState()).status !== "connecting");
  assert.equal(f.opened.length, 0);
  assert.match((await f.auth.getChatGPTState()).error, /configuration/);
});

test("provider and subscriber-validation errors preserve credentials for diagnosis", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const before = await f.persisted();
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => {
      throw Error("Provider unavailable");
    }),
    /Provider unavailable/,
  );
  assert.deepEqual(await f.persisted(), before);
  const error = Object.assign(Error("Sign in again"), {
    code: "subscription_sharing_invalid_user",
  });
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => {
      throw error;
    }),
    /Sign in again/,
  );
  assert.deepEqual(await f.persisted(), before);
  assert.equal((await f.auth.getChatGPTState()).status, "connected");
});

test("demo mode never touches storage, browser, or network", async (t) => {
  const f = await fixture(t, { disabled: () => true });
  assert.deepEqual(await f.auth.getChatGPTState(), {
    status: "disconnected",
    sharing: false,
    profiles: [],
  });
  await assert.rejects(f.auth.startChatGPTSignIn(), /unavailable/);
  assert.equal(f.requests.length, 0);
  assert.equal(f.writes, 0);
  assert.equal(f.opened.length, 0);
});

test("cancellation during final encryption cannot activate credentials even when subsequent writes fail", async (t) => {
  const f = await fixture(t);
  const url = await f.begin();
  const reached = deferred();
  const release = deferred();
  f.encryptHook = async (value) => {
    if (JSON.parse(value).profiles.some((p) => p.tokens?.verified)) {
      reached.resolve();
      await release.promise;
    }
  };
  const completion = f.callback(url);
  await reached.promise;
  const cancelled = f.auth.cancelChatGPTSignIn();
  f.failWrites = true;
  release.resolve();
  await cancelled;
  await completion;
  const state = await f.auth.getChatGPTState();
  assert.equal(state.sharing, false);
  assert.equal(state.activeProfileId, undefined);
  assert.equal((await f.persisted()).profiles[0].tokens, undefined);
  f.restart();
  assert.equal((await f.auth.getChatGPTState()).sharing, false);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /Sign in/,
  );
});

test("cancel before host storage completes prevents a delayed browser launch", async (t) => {
  const f = await fixture(t);
  const reached = deferred();
  const release = deferred();
  f.encryptHook = async () => {
    reached.resolve();
    await release.promise;
  };
  const start = f.auth.startChatGPTSignIn();
  await reached.promise;
  const cancel = f.auth.cancelChatGPTSignIn();
  release.resolve();
  await start;
  await cancel;
  await delay(10);
  assert.equal(f.opened.length, 0);
  assert.equal((await f.auth.getChatGPTState()).status, "disconnected");
});

test("captured session prevents sending preflight work after an account change", async (t) => {
  const f = await fixture(t);
  const first = await f.connect();
  await f.connect({ newAccount: true });
  const user = new globalThis.AbortController();
  const captured = f.auth.captureChatGPTSession(user.signal);
  await f.auth.selectChatGPTProfile(first.activeProfileId);
  assert.equal(captured.aborted, true);
  await assert.rejects(
    f.auth.withChatGPTAccess(
      async () => assert.fail("No account may receive stale preflight content"),
      captured,
    ),
    /account changed/,
  );
});

test("late refresh cannot quarantine or overwrite a newly authorized session", async (t) => {
  const f = await fixture(t);
  await f.connect();
  f.now += 3_550_000;
  const gate = deferred();
  f.refreshHandler = async () => {
    await gate.promise;
    return response({
      access_token: "stale-access",
      refresh_token: "stale-refresh",
      token_type: "Bearer",
      expires_in: 3600,
    });
  };
  const stale = f.auth.withChatGPTAccess(async () => assert.fail("Old session must not resume"));
  await f.wait(() => f.refreshCalls === 1);
  const next = await f.connect();
  gate.resolve();
  await assert.rejects(stale, /account changed/);
  assert.equal((await f.auth.getChatGPTState()).sharing, true);
  assert.equal(await f.auth.withChatGPTAccess(async (token) => token), "access-oaiapp_fixture0");
  assert.equal((await f.persisted()).activeProfileId, next.activeProfileId);
  assert.notEqual((await f.persisted()).profiles[0].tokens.refresh, "stale-refresh");
});

test("resource.invoke is required in addition to direct sharing", async (t) => {
  const f = await fixture(t);
  const state = await f.connect({}, { scope: "openid profile email chatgpt.tokens.use.direct" });
  assert.equal(state.sharing, false);
  await assert.rejects(
    f.auth.withChatGPTAccess(async () => assert.fail()),
    /plan usage is not enabled/,
  );
});

test("returning authorization accepts an omitted callback client_id", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const url = await f.begin();
  f.codes.set("return-code", { url, client: "oaiapp_fixture0", tokens: {} });
  const callback = new globalThis.URL(url.searchParams.get("redirect_uri"));
  callback.search = new globalThis.URLSearchParams({
    code: "return-code",
    state: url.searchParams.get("state"),
  }).toString();
  await globalThis.fetch(callback);
  await f.wait(async () => (await f.auth.getChatGPTState()).status !== "connecting");
  assert.equal((await f.auth.getChatGPTState()).sharing, true);
});

test("callback storage failure stops before exchange and final commit failure preserves prior session", async (t) => {
  const f = await fixture(t);
  const url = await f.begin();
  f.failWrites = true;
  const failed = await f.callback(url);
  assert.match(failed.error, /saved securely/);
  assert.equal(
    f.requests.some((r) => r.url.endsWith("/oauth/token")),
    false,
  );
  f.failWrites = false;
  await f.connect();
  const stored = await f.persisted();
  const returning = await f.begin();
  f.failWrites = true;
  const state = await f.callback(returning);
  assert.match(state.error, /saved securely/);
  assert.deepEqual(await f.persisted(), stored);
  assert.equal(state.sharing, true);
});

test("a completed new login survives an older pending sign-out", async (t) => {
  const f = await fixture(t);
  await f.connect();
  const gate = deferred();
  let revoking = false;
  f.revokeHandler = async () => {
    revoking = true;
    await gate.promise;
    return new globalThis.Response(null, { status: 200 });
  };
  const signout = f.auth.disconnectChatGPT();
  await f.wait(() => revoking);
  await f.connect();
  const newSession = (await f.persisted()).profiles[0].tokens.session;
  gate.resolve();
  await signout;
  assert.equal((await f.auth.getChatGPTState()).sharing, true);
  assert.equal((await f.persisted()).profiles[0].tokens.session, newSession);
});

test("a build without the preview flag refuses every direct credential operation before storage", async () => {
  const calls = [];
  const forbidden = () => {
    calls.push("boundary");
    throw Error("Forbidden boundary");
  };
  const auth = createChatGPTAuth({
    path: forbidden,
    read: forbidden,
    fetch: forbidden,
    openExternal: forbidden,
  });
  assert.equal((await auth.getChatGPTState()).sharing, false);
  for (const operation of [
    () => auth.startChatGPTSignIn(),
    () => auth.cancelChatGPTSignIn(),
    () => auth.selectChatGPTProfile("fixture"),
    () => auth.disconnectChatGPT(),
    () => auth.withChatGPTAccess(forbidden),
  ]) {
    await assert.rejects(operation, /unavailable/);
  }
  assert.deepEqual(calls, []);
});

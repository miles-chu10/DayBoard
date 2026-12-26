import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { app, safeStorage, shell } from "../../platform/index.js";
import { isDemoMode } from "../demo-data.js";
import { createSerialQueue, readFileIfExists, writeFileAtomic } from "../file-store.js";
import { chatGPTPreviewBuild, type ChatGPTState } from "../../../shared/chatgpt.js";

// Independently implemented from the public Sign in with ChatGPT protocol.
const ISSUER = "https://auth.openai.com";
const AUTHORIZATION = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const JWKS = `${ISSUER}/.well-known/jwks.json`;
const RESOURCE = "https://api.openai.com/v1";
const SCOPES = "openid profile email offline_access resource.invoke chatgpt.tokens.use.direct";
const TERMINAL_REFRESH = new Set([
  "invalid_grant",
  "invalid_refresh_token",
  "token_expired",
  "refresh_token_expired",
  "refresh_token_invalidated",
  "refresh_token_reused",
]);
const STORAGE_ERROR =
  "ChatGPT credentials could not be saved securely. Check Keychain and disk access, then retry.";
const CHANGED_ERROR = "The ChatGPT account changed or the request was cancelled. Try again.";

class AuthError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}
interface Tokens {
  access: string;
  refresh?: string;
  idToken: string;
  scopes: string[];
  expiresAt: number;
  nonce: string;
  session: string;
  verified: boolean;
}
interface Registration {
  id: string;
  clientId: string;
  label: string;
  subject?: string;
  email?: string;
  tokens?: Tokens;
  reauth?: boolean;
}
interface Store {
  version: 1;
  hostId: string;
  activeProfileId?: string;
  profiles: Registration[];
}
interface Attempt {
  profileId: string;
  clientId?: string;
  nonce: string;
  state: string;
  verifier: string;
  controller: AbortController;
  server?: Server;
  timer?: ReturnType<typeof setTimeout>;
  consumed: boolean;
  redirectUri?: string;
}
interface Dependencies {
  path: () => string;
  encrypt: (value: string) => Promise<Buffer>;
  decrypt: (value: Buffer) => Promise<string>;
  read: typeof readFileIfExists;
  write: typeof writeFileAtomic;
  commit: (path: string, data: Buffer) => void;
  openExternal: (url: string) => Promise<unknown>;
  fetch: typeof fetch;
  now: () => number;
  disabled: () => boolean;
  attemptTimeoutMs: number;
  requestTimeoutMs: number;
  revocationBackoffMs: number;
}
const defaults: Dependencies = {
  path: () => join(app.getPath("userData"), "chatgpt-auth.bin"),
  encrypt: (value) => safeStorage.encryptString(value),
  decrypt: (value) => safeStorage.decryptString(value),
  read: readFileIfExists,
  write: writeFileAtomic,
  commit: (target, data) => {
    mkdirSync(dirname(target), { recursive: true });
    const temporary = `${target}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, data, { mode: 0o600 });
      renameSync(temporary, target);
    } finally {
      try {
        rmSync(temporary, { force: true });
      } catch {
        /* A committed rename remains successful. */
      }
    }
  },
  openExternal: (url) => shell.openExternal(url),
  fetch: (...args) => fetch(...args),
  now: () => Date.now(),
  disabled: () => !chatGPTPreviewBuild || isDemoMode(),
  attemptTimeoutMs: 10 * 60_000,
  requestTimeoutMs: 20_000,
  revocationBackoffMs: 300,
};
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const text = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const clientId = (value: unknown): value is string =>
  typeof value === "string" && /^oaiapp_[A-Za-z0-9_-]{1,200}$/.test(value);
const message = (error: unknown) =>
  error instanceof AuthError
    ? error.message
    : "ChatGPT could not connect. Please try signing in again.";
const sharing = (tokens?: Tokens) =>
  Boolean(
    tokens?.verified &&
    tokens.scopes.includes("resource.invoke") &&
    tokens.scopes.includes("chatgpt.tokens.use.direct"),
  );

function validateStore(value: unknown): Store {
  const s = record(value);
  if (
    s.version !== 1 ||
    typeof s.hostId !== "string" ||
    !/^urn:uuid:[0-9a-f-]{36}$/.test(s.hostId) ||
    !Array.isArray(s.profiles)
  )
    throw new Error();
  const ids = new Set<string>();
  const clients = new Set<string>();
  for (const item of s.profiles) {
    const p = record(item);
    if (
      !text(p.id) ||
      !clientId(p.clientId) ||
      !text(p.label) ||
      ids.has(p.id) ||
      clients.has(p.clientId)
    )
      throw new Error();
    ids.add(p.id);
    clients.add(p.clientId);
    if (p.subject !== undefined && !text(p.subject)) throw new Error();
    if (p.email !== undefined && typeof p.email !== "string") throw new Error();
    if (p.tokens !== undefined) {
      const t = record(p.tokens);
      if (
        !text(t.access) ||
        !text(t.idToken) ||
        !text(t.nonce) ||
        !text(t.session) ||
        typeof t.verified !== "boolean" ||
        !Number.isFinite(t.expiresAt) ||
        !Array.isArray(t.scopes) ||
        !t.scopes.every((scope) => typeof scope === "string") ||
        (t.refresh !== undefined && !text(t.refresh)) ||
        !text(p.subject)
      )
        throw new Error();
    }
  }
  if (
    s.activeProfileId !== undefined &&
    (typeof s.activeProfileId !== "string" || !ids.has(s.activeProfileId))
  )
    throw new Error();
  return s as unknown as Store;
}

/** The injectable boundary is used only by offline tests; production uses the singleton below. */
export function createChatGPTAuth(overrides: Partial<Dependencies> = {}) {
  const deps = { ...defaults, ...overrides };
  const queue = createSerialQueue();
  const listeners = new Set<() => void>();
  const refreshes = new Map<string, Promise<void>>();
  const quarantine = new Map<string, Tokens>();
  const blockedSessions = new Set<string>();
  let store: Store | undefined;
  let attempt: Attempt | undefined;
  let disposed = false;
  let controlEpoch = 0;
  let lastError: string | undefined;
  let sessionController = new AbortController();
  let sessionRevision = 0;
  let discovery: Promise<{ revocation: string }> | undefined;
  const jwks = createRemoteJWKSet(new URL(JWKS), {
    timeoutDuration: deps.requestTimeoutMs,
    [customFetch]: (...args) => deps.fetch(...args),
  });

  function notify() {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        /* Observers cannot break auth. */
      }
    }
  }
  function stopRequests() {
    sessionRevision++;
    sessionController.abort();
    sessionController = new AbortController();
  }
  function checkEnabled() {
    if (disposed || deps.disabled())
      throw new AuthError("ChatGPT sign-in is unavailable in this session.");
  }
  async function load() {
    if (store) return store;
    try {
      const raw = await deps.read(deps.path());
      store = raw
        ? validateStore(JSON.parse(await deps.decrypt(raw)))
        : {
            version: 1,
            hostId: `urn:uuid:${randomUUID()}`,
            profiles: [],
          };
      return store;
    } catch {
      throw new AuthError(
        "Saved ChatGPT accounts could not be read securely. Check Keychain and disk access.",
      );
    }
  }
  async function save(next: Store) {
    try {
      await deps.write(deps.path(), await deps.encrypt(JSON.stringify(next)));
    } catch {
      throw new AuthError(STORAGE_ERROR);
    }
    store = next;
  }
  function current() {
    return store?.profiles.find((p) => p.id === store?.activeProfileId);
  }
  function blocked(p?: Registration) {
    return Boolean(p?.tokens && blockedSessions.has(`${p.id}:${p.tokens.session}`));
  }
  function quarantined(p?: Registration) {
    return Boolean(p?.tokens && quarantine.has(`${p.id}:${p.tokens.session}`));
  }
  function state(): ChatGPTState {
    const p = current();
    return {
      status: attempt
        ? "connecting"
        : p?.reauth || blocked(p) || quarantined(p) || (p && !p.tokens?.verified)
          ? "reauth-required"
          : p?.tokens
            ? "connected"
            : "disconnected",
      ...(p?.tokens ? { canDisconnect: true, sessionRevision } : {}),
      sharing: Boolean(!p?.reauth && !blocked(p) && !quarantined(p) && sharing(p?.tokens)),
      ...(store?.activeProfileId ? { activeProfileId: store.activeProfileId } : {}),
      profiles: (store?.profiles ?? []).map((profile) => ({
        id: profile.id,
        label: profile.label,
        ...(profile.email ? { email: profile.email } : {}),
        connected: Boolean(
          profile.tokens?.verified && !profile.reauth && !blocked(profile) && !quarantined(profile),
        ),
        ...(!profile.subject ? { pending: true } : {}),
      })),
      ...(lastError ? { error: lastError } : {}),
    };
  }
  async function getChatGPTState(): Promise<ChatGPTState> {
    if (deps.disabled()) return { status: "disconnected", sharing: false, profiles: [] };
    return queue(async () => {
      try {
        await load();
      } catch (error) {
        lastError = message(error);
      }
      return state();
    });
  }
  async function request(
    url: string,
    init: NonNullable<Parameters<typeof globalThis.fetch>[1]> = {},
  ) {
    try {
      return await deps.fetch(url, {
        ...init,
        redirect: "error",
        signal: init.signal
          ? AbortSignal.any([init.signal, AbortSignal.timeout(deps.requestTimeoutMs)])
          : AbortSignal.timeout(deps.requestTimeoutMs),
      });
    } catch {
      throw new AuthError("ChatGPT could not be reached. Check your connection and retry.");
    }
  }
  async function json(response: Response) {
    const raw = await response.text();
    if (raw.length > 2_000_000) throw new AuthError("ChatGPT returned an invalid response.");
    try {
      return record(JSON.parse(raw));
    } catch {
      throw new AuthError("ChatGPT returned an invalid response.");
    }
  }
  async function discover() {
    if (!discovery)
      discovery = (async () => {
        const response = await request(`${ISSUER}/.well-known/openid-configuration`);
        const config = await json(response);
        if (
          !response.ok ||
          config.issuer !== ISSUER ||
          config.authorization_endpoint !== AUTHORIZATION ||
          config.token_endpoint !== TOKEN ||
          config.jwks_uri !== JWKS ||
          config.revocation_endpoint !== `${ISSUER}/api/accounts/oauth/revoke`
        ) {
          throw new AuthError(
            "ChatGPT sign-in configuration could not be verified. Try again later.",
          );
        }
        return { revocation: config.revocation_endpoint as string };
      })().catch((error) => {
        discovery = undefined;
        throw error;
      });
    return discovery;
  }
  async function exchange(body: URLSearchParams, signal?: AbortSignal) {
    const response = await request(TOKEN, {
      method: "POST",
      signal,
      headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
      body,
    });
    const data = await json(response);
    if (!response.ok) {
      const code = typeof data.error === "string" ? data.error : record(data.error).code;
      if (typeof code === "string" && TERMINAL_REFRESH.has(code))
        throw new AuthError("Your ChatGPT session expired. Sign in again to continue.", code);
      if (code === "invalid_client")
        throw new AuthError(
          "ChatGPT did not accept this saved registration. Sign in again or add an account.",
          "invalid_client",
        );
      throw new AuthError("ChatGPT could not complete sign-in. Please try again.");
    }
    return data;
  }
  function tokens(data: Record<string, unknown>, nonce: string, previous?: Tokens): Tokens {
    if (
      !text(data.access_token) ||
      data.token_type !== "Bearer" ||
      typeof data.expires_in !== "number" ||
      !Number.isFinite(data.expires_in) ||
      data.expires_in <= 0 ||
      (!previous && !text(data.id_token)) ||
      (data.id_token !== undefined && !text(data.id_token)) ||
      (data.refresh_token !== undefined && !text(data.refresh_token)) ||
      (!previous && typeof data.scope !== "string") ||
      (data.scope !== undefined && typeof data.scope !== "string")
    ) {
      throw new AuthError("ChatGPT returned an incomplete token response. Sign in again.");
    }
    return {
      access: data.access_token,
      refresh: typeof data.refresh_token === "string" ? data.refresh_token : previous?.refresh,
      idToken: typeof data.id_token === "string" ? data.id_token : previous!.idToken,
      scopes:
        typeof data.scope === "string" ? data.scope.split(/\s+/).filter(Boolean) : previous!.scopes,
      expiresAt: deps.now() + data.expires_in * 1000,
      nonce,
      session: previous?.session ?? randomUUID(),
      verified: false,
    };
  }
  async function verify(
    token: string,
    registration: Registration,
    nonce: string,
    refreshing = false,
  ) {
    try {
      await discover();
      const { payload } = await jwtVerify(token, jwks, {
        issuer: ISSUER,
        audience: registration.clientId,
        algorithms: ["RS256"],
        requiredClaims: ["sub", "exp", "iat"],
        clockTolerance: 5,
        currentDate: new Date(deps.now()),
      });
      if (
        !text(payload.sub) ||
        ((!refreshing || payload.nonce !== undefined) && payload.nonce !== nonce) ||
        (registration.subject && payload.sub !== registration.subject) ||
        (payload.azp !== undefined && payload.azp !== registration.clientId) ||
        (Array.isArray(payload.aud) &&
          payload.aud.length > 1 &&
          payload.azp !== registration.clientId)
      )
        throw new Error();
      return {
        subject: payload.sub,
        email: typeof payload.email === "string" ? payload.email.slice(0, 320) : undefined,
      };
    } catch {
      throw new AuthError(
        "ChatGPT identity could not be verified for this account. Sign in again.",
      );
    }
  }
  function closeAttempt(a: Attempt) {
    clearTimeout(a.timer);
    a.controller.abort();
    a.server?.close();
    a.server?.closeAllConnections();
    if (attempt === a) attempt = undefined;
  }
  function cancelInternal() {
    if (attempt) closeAttempt(attempt);
  }
  function assertAttempt(a: Attempt) {
    if (disposed || attempt !== a || a.controller.signal.aborted)
      throw new AuthError(CHANGED_ERROR);
  }
  async function finish(a: Attempt, error?: unknown) {
    await queue(async () => {
      if (attempt !== a) return;
      closeAttempt(a);
      lastError = error ? message(error) : undefined;
      notify();
    });
  }
  async function handleCallback(a: Attempt, url: URL) {
    const returnedState = url.searchParams.get("state") ?? "";
    const expected = Buffer.from(a.state);
    const actual = Buffer.from(returnedState);
    if (
      url.searchParams.getAll("state").length !== 1 ||
      actual.length !== expected.length ||
      !timingSafeEqual(actual, expected)
    )
      throw new AuthError("ChatGPT sign-in could not be verified. Please try again.");
    if (url.searchParams.has("error"))
      throw new AuthError(
        url.searchParams.get("error") === "access_denied"
          ? "ChatGPT sign-in was declined. You can try again when ready."
          : "ChatGPT sign-in was not completed. Please try again.",
      );
    const code = url.searchParams.get("code");
    const issued = url.searchParams.get("client_id");
    if (
      !code ||
      url.searchParams.getAll("code").length !== 1 ||
      url.searchParams.getAll("client_id").length > 1
    )
      throw new AuthError("ChatGPT returned an incomplete callback. Please try again.");
    if (a.clientId ? issued !== null && issued !== a.clientId : !clientId(issued))
      throw new AuthError(
        "ChatGPT returned a different or missing registration. Please try again.",
      );
    const registration = await queue(async () => {
      assertAttempt(a);
      const s = await load();
      let p = s.profiles.find((entry) => entry.id === a.profileId);
      if (!p) {
        if (s.profiles.some((entry) => entry.clientId === issued))
          throw new AuthError(
            "This ChatGPT registration is already saved. Choose its existing account.",
          );
        p = {
          id: a.profileId,
          clientId: issued!,
          label: `ChatGPT account ${s.profiles.length + 1}`,
        };
        // Preserve the issued registration before code exchange, including invalid_grant failures.
        await save({ ...s, profiles: [...s.profiles, p] });
        assertAttempt(a);
        notify();
      }
      return p;
    });
    assertAttempt(a);
    const data = await exchange(
      new URLSearchParams({
        grant_type: "authorization_code",
        client_id: registration.clientId,
        code,
        code_verifier: a.verifier,
        redirect_uri: a.redirectUri!,
        resource: RESOURCE,
      }),
      a.controller.signal,
    );
    assertAttempt(a);
    const nextTokens = tokens(data, a.nonce);
    const identity = await verify(nextTokens.idToken, registration, a.nonce);
    await queue(async () => {
      assertAttempt(a);
      const s = await load();
      const next: Store = {
        ...s,
        activeProfileId: registration.id,
        profiles: s.profiles.map((p) =>
          p.id === registration.id
            ? { ...p, ...identity, tokens: { ...nextTokens, verified: true }, reauth: false }
            : p,
        ),
      };
      let encrypted: Buffer;
      try {
        encrypted = await deps.encrypt(JSON.stringify(next));
      } catch {
        throw new AuthError(STORAGE_ERROR);
      }
      assertAttempt(a);
      // This small final rename and in-memory activation share one synchronous commit.
      // Cancellation can win before it or follow a completed login, but cannot land
      // between a persisted login and a fallible asynchronous rollback.
      try {
        deps.commit(deps.path(), encrypted);
      } catch {
        throw new AuthError(STORAGE_ERROR);
      }
      store = next;
      stopRequests();
      closeAttempt(a);
      lastError = undefined;
      notify();
    });
  }
  async function launch(a: Attempt) {
    try {
      await discover();
      assertAttempt(a);
      const server = createServer((req, res) => {
        res.setHeader("content-type", "text/plain; charset=utf-8");
        res.setHeader("cache-control", "no-store");
        res.setHeader("content-security-policy", "default-src 'none'");
        if (req.method !== "GET" || !req.url || req.url.length > 16_384) {
          res.writeHead(400);
          res.end("Invalid request.");
          return;
        }
        let url: URL;
        try {
          url = new URL(req.url, a.redirectUri);
        } catch {
          res.writeHead(400);
          res.end("Invalid request.");
          return;
        }
        if (url.pathname !== "/auth/callback" || url.origin !== new URL(a.redirectUri!).origin) {
          res.writeHead(404);
          res.end("Not found.");
          return;
        }
        if (a.consumed || attempt !== a) {
          res.writeHead(409);
          res.end("This sign-in attempt has ended.");
          return;
        }
        a.consumed = true;
        res.end("Return to DayBoard to see the result of your ChatGPT sign-in.");
        void handleCallback(a, url)
          .then(
            () => finish(a),
            (error: unknown) => finish(a, error),
          )
          .catch(() => undefined);
      });
      a.server = server;
      server.requestTimeout = 10_000;
      server.headersTimeout = 10_000;
      server.on("error", () => {
        void finish(
          a,
          new AuthError("The ChatGPT sign-in listener could not start. Please try again."),
        );
      });
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", () => {
          server.removeListener("error", reject);
          resolve();
        });
      });
      assertAttempt(a);
      const address = server.address();
      if (!address || typeof address === "string")
        throw new AuthError("The ChatGPT sign-in listener could not start.");
      a.redirectUri = `http://127.0.0.1:${address.port}/auth/callback`;
      const selected = store?.profiles.find((p) => p.id === a.profileId);
      const url = new URL(AUTHORIZATION);
      url.search = new URLSearchParams({
        client_id: a.clientId ?? "dynamic_agent_client",
        ext_agent_host_id: store!.hostId,
        response_type: "code",
        redirect_uri: a.redirectUri,
        scope: SCOPES,
        resource: RESOURCE,
        state: a.state,
        nonce: a.nonce,
        code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(a.verifier).digest("base64url"),
        ...(!a.clientId ? { agent_name_hint: "DayBoard" } : {}),
        ...(selected?.tokens?.verified ? { id_token_hint: selected.tokens.idToken } : {}),
        ...(selected?.email ? { login_hint: selected.email } : {}),
        ...(selected?.tokens && !sharing(selected.tokens) ? { prompt: "consent" } : {}),
      }).toString();
      assertAttempt(a);
      await deps.openExternal(url.toString());
    } catch (error) {
      await finish(a, error);
    }
  }
  async function startChatGPTSignIn(options: { profileId?: string; newAccount?: boolean } = {}) {
    const epoch = ++controlEpoch;
    return queue(async () => {
      checkEnabled();
      cancelInternal();
      const s = await load();
      if (options.profileId && options.newAccount)
        throw new AuthError("Choose a saved account or add a new account.");
      const pending =
        s.profiles.length === 1 && !s.profiles[0].subject ? s.profiles[0].id : undefined;
      const id =
        options.profileId ?? (!options.newAccount ? (s.activeProfileId ?? pending) : undefined);
      const selected = id ? s.profiles.find((p) => p.id === id) : undefined;
      if (id && !selected) throw new AuthError("Choose a saved ChatGPT account.");
      await save(s); // Persist the per-installation host ID before opening the browser.
      if (epoch !== controlEpoch || disposed) return state();
      const a: Attempt = {
        profileId: selected?.id ?? randomUUID(),
        clientId: selected?.clientId,
        nonce: randomBytes(32).toString("base64url"),
        state: randomBytes(32).toString("base64url"),
        verifier: randomBytes(48).toString("base64url"),
        controller: new AbortController(),
        consumed: false,
      };
      attempt = a;
      lastError = undefined;
      a.timer = setTimeout(() => {
        void finish(a, new AuthError("ChatGPT sign-in timed out. Please try again."));
      }, deps.attemptTimeoutMs);
      a.timer.unref();
      notify();
      void launch(a).catch(() => undefined);
      return state();
    });
  }
  async function cancelChatGPTSignIn() {
    checkEnabled();
    controlEpoch++;
    cancelInternal();
    return queue(async () => {
      await load();
      lastError = undefined;
      notify();
      return state();
    });
  }
  async function selectChatGPTProfile(id: string) {
    controlEpoch++;
    cancelInternal();
    stopRequests();
    return queue(async () => {
      checkEnabled();
      const s = await load();
      const p = s.profiles.find((entry) => entry.id === id);
      if (!p) throw new AuthError("Choose a saved ChatGPT account.");
      await save({ ...s, activeProfileId: id });
      stopRequests();
      lastError = undefined;
      notify();
      return state();
    });
  }
  async function clearSession(id: string, session: string, reauth: boolean) {
    await queue(async () => {
      const s = await load();
      if (s.profiles.find((p) => p.id === id)?.tokens?.session !== session) return;
      await save({
        ...s,
        profiles: s.profiles.map((p) => (p.id === id ? { ...p, tokens: undefined, reauth } : p)),
      });
      quarantine.delete(`${id}:${session}`);
      if (s.activeProfileId === id) stopRequests();
      notify();
    });
  }
  async function refresh(profile: Registration) {
    const previous = profile.tokens!;
    const key = `${profile.id}:${previous.session}`;
    let operation = refreshes.get(key);
    if (operation) return operation;
    operation = (async () => {
      try {
        if (!previous.refresh)
          throw new AuthError(
            "Your ChatGPT session expired. Sign in again to continue.",
            "invalid_grant",
          );
        await discover();
        // Do not abort a rotating refresh on an account switch: persist its replacement for that session.
        const data = await exchange(
          new URLSearchParams({
            grant_type: "refresh_token",
            client_id: profile.clientId,
            refresh_token: previous.refresh,
            resource: RESOURCE,
          }),
        );
        const replacement = tokens(data, previous.nonce, previous);
        quarantine.set(key, replacement);
        await queue(async () => {
          const s = await load();
          if (s.profiles.find((p) => p.id === profile.id)?.tokens?.session !== previous.session) {
            quarantine.delete(key);
            return;
          }
          await save({
            ...s,
            profiles: s.profiles.map((p) =>
              p.id === profile.id ? { ...p, tokens: replacement, reauth: true } : p,
            ),
          });
        });
        if (typeof data.id_token === "string")
          await verify(data.id_token, profile, previous.nonce, true);
        await queue(async () => {
          const s = await load();
          if (s.profiles.find((p) => p.id === profile.id)?.tokens?.session !== previous.session) {
            quarantine.delete(key);
            return;
          }
          await save({
            ...s,
            profiles: s.profiles.map((p) =>
              p.id === profile.id
                ? { ...p, tokens: { ...replacement, verified: true }, reauth: blocked(p) }
                : p,
            ),
          });
          quarantine.delete(key);
          lastError = undefined;
          notify();
        });
      } catch (error) {
        if (error instanceof AuthError && error.code && TERMINAL_REFRESH.has(error.code))
          await clearSession(profile.id, previous.session, true);
        lastError = message(error);
        notify();
        throw new AuthError(message(error));
      } finally {
        refreshes.delete(key);
      }
    })();
    refreshes.set(key, operation);
    return operation;
  }
  async function withChatGPTAccess<T>(
    operation: (accessToken: string, signal: AbortSignal) => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    checkEnabled();
    const generation = sessionController.signal;
    const requestSignal = signal ? AbortSignal.any([signal, generation]) : generation;
    let profile = await queue(async () => {
      await load();
      return current();
    });
    const pendingRefresh =
      profile?.tokens && refreshes.get(`${profile.id}:${profile.tokens.session}`);
    if (pendingRefresh && !blocked(profile)) {
      await pendingRefresh;
      profile = await queue(async () => current());
    }
    if (!profile?.tokens?.verified || profile.reauth || blocked(profile) || quarantined(profile))
      throw new AuthError("Sign in to the selected ChatGPT account to continue.");
    if (!sharing(profile.tokens))
      throw new AuthError(
        "ChatGPT plan usage is not enabled for this account. Continue with ChatGPT to grant access.",
      );
    const selectedId = profile.id;
    const selectedSession = profile.tokens.session;
    if (requestSignal.aborted) throw new AuthError(CHANGED_ERROR);
    if (profile.tokens.expiresAt <= deps.now() + 60_000) await refresh(profile);
    profile = await queue(async () => {
      await load();
      return current();
    });
    if (
      requestSignal.aborted ||
      profile?.id !== selectedId ||
      profile.tokens?.session !== selectedSession ||
      !profile.tokens.verified ||
      profile.reauth ||
      blocked(profile) ||
      quarantined(profile)
    )
      throw new AuthError(CHANGED_ERROR);
    if (!sharing(profile.tokens))
      throw new AuthError(
        "ChatGPT plan usage is not enabled for this account. Continue with ChatGPT to grant access.",
      );
    // Admission errors (including invalid_user) do not establish revocation.
    // Only a terminal refresh response or explicit sign-out clears credentials.
    const result = await operation(profile.tokens.access, requestSignal);
    if (requestSignal.aborted) throw new AuthError(CHANGED_ERROR);
    return result;
  }
  async function disconnectChatGPT() {
    controlEpoch++;
    cancelInternal();
    stopRequests();
    const selected = await queue(async () => {
      checkEnabled();
      const s = await load();
      const p = current();
      if (p?.tokens) {
        const key = `${p.id}:${p.tokens.session}`;
        blockedSessions.add(key);
        await save({
          ...s,
          profiles: s.profiles.map((entry) =>
            entry.id === p.id
              ? { ...entry, reauth: true, tokens: quarantine.get(key) ?? p.tokens }
              : entry,
          ),
        });
        notify();
      }
      return p;
    });
    if (!selected) return getChatGPTState();
    // Finish any issued refresh before revoking, so a rotated session cannot be resurrected.
    const pending = selected.tokens && refreshes.get(`${selected.id}:${selected.tokens.session}`);
    if (pending) await pending.catch(() => undefined);
    const snapshot = await queue(async () =>
      (await load()).profiles.find((p) => p.id === selected.id),
    );
    if (snapshot?.tokens?.session !== selected.tokens?.session) return getChatGPTState();
    const credentials =
      quarantine.get(`${selected.id}:${selected.tokens?.session}`) ?? snapshot?.tokens;
    let remoteFailed = false;
    if (credentials?.refresh) {
      remoteFailed = true;
      for (let count = 0; count < 2; count++) {
        try {
          const { revocation } = await discover();
          const response = await request(revocation, {
            method: "POST",
            headers: { "content-type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              token: credentials.refresh,
              token_type_hint: "refresh_token",
              client_id: selected.clientId,
            }),
          });
          await response.body?.cancel();
          if (response.status === 200) {
            remoteFailed = false;
            break;
          }
          if (response.status < 500) break;
        } catch {
          /* Retain the token through the bounded retry. */
        }
        if (count === 0) await delay(deps.revocationBackoffMs);
      }
    }
    await queue(async () => {
      const s = await load();
      const p = s.profiles.find((entry) => entry.id === selected.id);
      if (p?.tokens?.session !== snapshot?.tokens?.session) return;
      await save({
        ...s,
        profiles: s.profiles.map((entry) =>
          entry.id === selected.id ? { ...entry, tokens: undefined, reauth: true } : entry,
        ),
      });
      quarantine.delete(`${selected.id}:${selected.tokens?.session}`);
      blockedSessions.delete(`${selected.id}:${selected.tokens?.session}`);
      lastError = remoteFailed
        ? "Signed out locally. Remote revocation was not confirmed; disconnect DayBoard in ChatGPT Settings."
        : undefined;
      notify();
    });
    return getChatGPTState();
  }
  function disposeChatGPT() {
    disposed = true;
    controlEpoch++;
    cancelInternal();
    stopRequests();
    listeners.clear();
  }
  function subscribeChatGPT(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }
  function captureChatGPTSession(signal: AbortSignal) {
    return AbortSignal.any([signal, sessionController.signal]);
  }
  return {
    getChatGPTState,
    startChatGPTSignIn,
    cancelChatGPTSignIn,
    selectChatGPTProfile,
    disconnectChatGPT,
    disposeChatGPT,
    withChatGPTAccess,
    subscribeChatGPT,
    captureChatGPTSession,
  };
}

const service = createChatGPTAuth();
export const {
  getChatGPTState,
  startChatGPTSignIn,
  cancelChatGPTSignIn,
  selectChatGPTProfile,
  disconnectChatGPT,
  disposeChatGPT,
  withChatGPTAccess,
  subscribeChatGPT,
  captureChatGPTSession,
} = service;

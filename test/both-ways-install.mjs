// Both-ways adversarial tests: install (setup) / update / owner / bot.
// Happy-path controls sit next to adversarial cases (concurrency, truncation,
// empty/oversized, stale version/state, partial API failure, Persian/UTF-8).
// Offline only: fake Cloudflare + fake Telegram, fake identifiers, no deploy.
// A FAIL here is a reproduced bug, not a harness error: controls prove the
// harness works. Run: node test/both-ways-install.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import worker, { CallRoom } from "../src/worker.js";
import bot from "../bot/bot.js";

let passed = 0, failed = 0;
const failures = [];
async function check(name, fn) {
  try { await fn(); passed++; console.log("PASS " + name); }
  catch (e) {
    failed++; failures.push(name + " :: " + e.message);
    console.log("FAIL " + name + " :: " + e.message);
  }
}

const BASE = "https://khras-test.sub.workers.dev";
const ACC = "a".repeat(32);
const TOKEN = "tok_" + "x".repeat(36);
const realSrc = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const CUR = Number(/const KHRAS_VERSION = (\d+);/.exec(realSrc)[1]);
const srcAt = (v) => realSrc.replace(/const KHRAS_VERSION = \d+;/,
  "const KHRAS_VERSION = " + v + ";");

// ---- fake Durable Object namespace (rate always ok, owner creds stateful) ----
function makeEnv(extra = {}, opts = {}) {
  const opsStore = new Map();
  const opsRoom = new CallRoom({
    storage: {
      get: async (k) => opsStore.get(k),
      put: async (k, v) => { opsStore.set(k, v); },
      delete: async (k) => { opsStore.delete(k); },
      list: async () => new Map(),
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    getWebSockets: () => [],
    acceptWebSocket: () => {},
  }, {});
  const state = {
    creds: opts.creds || null,       // DO ownerCreds
    deletedRooms: [], doCalls: [],
    credsGate: opts.credsGate || null, credsPostSeen: 0,
    credsFail: !!opts.credsFail, deleteRoomFail: !!opts.deleteRoomFail,
    usageMinutes: opts.usageMinutes ?? 10,
  };
  const env = {
    ROOMS: {
      idFromName: (n) => n,
      get: (name) => ({
        fetch: async (url, o = {}) => {
          if (name === "__ops__") return opsRoom.fetch(new Request(url, o));
          const u = new URL(url);
          state.doCalls.push(name + " " + (o.method || "GET") + " " + u.pathname);
          if (u.pathname === "/rate") return Response.json({ ok: true });
          if (u.pathname === "/owner-creds" && o.method === "POST") {
            state.credsPostSeen++;
            if (state.credsGate && state.credsPostSeen === 1) {
              state.credsGate.entered();
              await state.credsGate.wait;
            }
            if (state.credsFail) return Response.json({ ok: false }, { status: 500 });
            state.creds = JSON.parse(o.body);
            return Response.json({ ok: true });
          }
          if (u.pathname === "/owner-creds")
            return Response.json({ ok: true, creds: state.creds });
          if (u.pathname === "/usage-get")
            return Response.json({ minutes: state.usageMinutes });
          if (u.pathname === "/owner-room-info")
            return Response.json({ ok: true, peers: 1, pending: 0, settings: {} });
          if (u.pathname === "/owner-delete-room") {
            if (state.deleteRoomFail)
              return Response.json({ ok: false }, { status: 500 });
            state.deletedRooms.push(name);
            return Response.json({ ok: true });
          }
          return Response.json({ ok: true });
        },
      }),
    },
    ...extra,
  };
  return { env, state };
}

// ---- fake Cloudflare + GitHub source, with failure injection ----
function installCf(opts = {}) {
  const calls = [];
  const store = opts.store || new Map(); // secret name -> text (persists across calls)
  const failSecrets = new Set(opts.failSecrets || []);
  const failDeletes = new Set(opts.failDeletes || []);
  globalThis.fetch = async (url, o = {}) => {
    const u = new URL(url);
    const method = o.method || "GET";
    calls.push(method + " " + u.host + u.pathname);
    const ok = (result) => Response.json({ success: true, result });
    const bad = (s) => Response.json(
      { success: false, errors: [{ message: "no" }] }, { status: s });
    if (u.host === "raw.githubusercontent.com") {
      if (opts.sourceFail) return new Response("no", { status: 404 });
      return new Response(opts.source ?? srcAt(9999999999), { status: 200 });
    }
    if (u.pathname.endsWith("/accounts")) {
      if (opts.accounts) return opts.accounts(ok, bad);
      return ok([{ id: ACC }]);
    }
    if (u.pathname.endsWith("/calls/apps") && method === "POST")
      return opts.sfu ? opts.sfu(ok, bad) : ok({ uid: "sfu1", secret: "sfusecret" });
    if (u.pathname.endsWith("/calls/turn_keys") && method === "POST") {
      if (opts.turnFail) return bad(403);
      return opts.turn ? opts.turn(ok, bad)
        : ok({ keyId: "turn1", secret: "turnsecret" });
    }
    if (u.pathname.endsWith("/secrets") && method === "PUT") {
      const body = JSON.parse(o.body);
      if (failSecrets.has(body.name)) return bad(403);
      store.set(body.name, body.text);
      return ok({ name: body.name });
    }
    const delSecret = /\/secrets\/([A-Z_]+)$/.exec(u.pathname);
    if (delSecret && method === "DELETE") {
      if (failDeletes.has(delSecret[1])) return bad(403);
      if (!store.has(delSecret[1])) return bad(404);
      store.delete(delSecret[1]);
      return ok({});
    }
    if (/\/workers\/scripts\/[^/]+$/.test(u.pathname) && method === "GET")
      return ok({ id: "khras-test" });
    if (/\/workers\/scripts\/[^/]+$/.test(u.pathname) && method === "PUT") {
      if (opts.deployGate) { opts.deployGate.entered(); await opts.deployGate.wait; }
      if (opts.deployFail) return bad(403);
      calls.push("DEPLOY");
      return ok({ id: "khras-test" });
    }
    if (method === "DELETE") return ok({});
    return bad(404);
  };
  return { calls, store };
}

function post(path, body, env, headers = {}) {
  return worker.fetch(new Request(BASE + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE,
      "CF-Connecting-IP": "1.2.3.4", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), env);
}
const setupBody = (extra = {}) =>
  ({ token: TOKEN, username: "owner1", password: "owner-pass-1", ...extra });
function passRecord(password, salt = "11".repeat(16)) {
  const hash = crypto.pbkdf2Sync(password, Buffer.from(salt, "hex"),
    100000, 32, "sha256").toString("hex");
  return salt + ":" + hash;
}
function ownerEnv(password = "correct-horse", extra = {}, opts = {}) {
  return makeEnv({
    SFU_APP_ID: "x", SFU_APP_SECRET: "y",
    OWNER_USER: "owner1", OWNER_PASS_HASH: passRecord(password),
    OWNER_KEY_HASH: crypto.createHash("sha256")
      .update("khras-owner-key:khras-owner-" + "A".repeat(32)).digest("hex"),
    CF_API_TOKEN: TOKEN, CF_ACCOUNT_ID: ACC, ...extra,
  }, opts);
}
async function login(env, username, password) {
  const r = await post("/api/owner/login", { username, password }, env);
  return { r, cookie: (r.headers.get("set-cookie") || "").split(";")[0] };
}

// ============================ SETUP ============================

await check("setup control: Persian password installs, exact login works, Arabic-yeh variant fails", async () => {
  const { env } = makeEnv();
  const cf = installCf();
  const pw = "رمز‌عبور-قوی-۱۲۳"; // Persian + ZWNJ + Persian digits
  const r = await post("/api/setup", setupBody({ password: pw }), env);
  assert.equal(r.status, 200, "setup status");
  const env2 = makeEnv({
    SFU_APP_ID: cf.store.get("SFU_APP_ID"),
    SFU_APP_SECRET: cf.store.get("SFU_APP_SECRET"),
    OWNER_USER: cf.store.get("OWNER_USER"),
    OWNER_PASS_HASH: cf.store.get("OWNER_PASS_HASH"),
    OWNER_MUST_CHANGE: cf.store.get("OWNER_MUST_CHANGE"),
  }).env;
  assert.equal((await login(env2, "owner1", pw)).r.status, 200, "exact Persian login");
  const arabic = pw.replace(/ی/g, "ي").replace(/ک/g, "ك");
  assert.equal((await login(env2, "owner1", arabic)).r.status, 403,
    "Arabic ي/ك variant must not silently match");
});

await check("setup: Persian / oversized username rejected with zero CF calls; 32-char username ok", async () => {
  const { env } = makeEnv();
  let cf = installCf();
  let r = await post("/api/setup", setupBody({ username: "علی‌رضا" }), env);
  assert.equal(r.status, 400); assert.equal(cf.calls.length, 0);
  r = await post("/api/setup", setupBody({ username: "a".repeat(33) }), env);
  assert.equal(r.status, 400); assert.equal(cf.calls.length, 0);
  r = await post("/api/setup", setupBody({ username: "a".repeat(32) }), env);
  assert.equal(r.status, 200, "32-char boundary username");
});

await check("setup: partial/whitespace creds rejected (user-only, pass-only, spaces)", async () => {
  const { env } = makeEnv();
  const cf = installCf();
  for (const body of [
    setupBody({ password: "" }),
    setupBody({ username: "" }),
    setupBody({ username: "   " }),
    setupBody({ password: "        " }), // 8 spaces: length passes, content empty
    setupBody({ password: "  khras  " }),
  ]) {
    const r = await post("/api/setup", body, env);
    assert.equal(r.status, 400,
      "expected 400 for " + JSON.stringify(body.username) + "/" +
      JSON.stringify(body.password) + ", got " + r.status);
  }
  assert.equal(cf.calls.length, 0, "no CF calls for rejected creds");
});

await check("setup: non-string username/password rejected, not silently default admin/khras", async () => {
  const { env } = makeEnv();
  const cf = installCf();
  const r = await post("/api/setup",
    { token: TOKEN, username: 12345, password: { x: 1 } }, env);
  assert.equal(r.status, 400, "type-confused creds must be 400, got " + r.status);
  assert.equal(cf.calls.length, 0);
});

await check("setup: oversized / truncated / empty body rejected, zero CF calls", async () => {
  const { env } = makeEnv();
  const cf = installCf();
  let r = await post("/api/setup",
    JSON.stringify(setupBody({ pad: "x".repeat(5000) })), env);
  assert.equal(r.status, 413, "oversized body");
  r = await post("/api/setup", '{"token":"' + TOKEN + '","username":"ow', env);
  assert.equal(r.status, 400, "truncated JSON");
  r = await post("/api/setup", "", env);
  assert.equal(r.status, 400, "empty body");
  r = await post("/api/setup", "[]", env);
  assert.equal(r.status, 400, "array body");
  assert.equal(cf.calls.length, 0);
});

await check("setup: password length boundary 128 ok / 129 rejected; token 200 ok / 201+Persian rejected", async () => {
  const { env } = makeEnv();
  let cf = installCf();
  let r = await post("/api/setup", setupBody({ password: "p".repeat(129) }), env);
  assert.equal(r.status, 400); assert.equal(cf.calls.length, 0);
  r = await post("/api/setup", setupBody({ password: "p".repeat(128) }), env);
  assert.equal(r.status, 200, "128-char password");
  cf = installCf();
  r = await post("/api/setup", setupBody({ token: "t".repeat(201) }), env);
  assert.equal(r.status, 400);
  r = await post("/api/setup", setupBody({ token: "توکن".repeat(10) }), env);
  assert.equal(r.status, 400, "Persian token");
  assert.equal(cf.calls.length, 0);
  r = await post("/api/setup", setupBody({ token: "t".repeat(200) }), env);
  assert.equal(r.status, 200, "200-char token boundary");
});

// Partial failure: secret PUT dies at SFU_APP_ID, after TURN/owner/token
// secrets already landed. Cleanup deletes SFU+TURN resources.
const partialStore = new Map();
await check("setup partial failure: failed install leaves no stored secrets behind", async () => {
  const { env } = makeEnv();
  const cf = installCf({ store: partialStore, failSecrets: ["SFU_APP_ID"] });
  const r = await post("/api/setup", setupBody(), env);
  assert.equal(r.status, 502);
  assert.ok(cf.calls.some((c) => c.startsWith("DELETE") && c.includes("calls/apps/sfu1")),
    "SFU resource deleted");
  assert.ok(cf.calls.some((c) => c.startsWith("DELETE") && c.includes("turn_keys/turn1")),
    "TURN resource deleted");
  assert.deepEqual([...partialStore.keys()], [],
    "secrets left behind by failed setup: " + [...partialStore.keys()].join(","));
});

await check("setup retry after partial failure: stale TURN secrets from dead key do not survive", async () => {
  const { env } = makeEnv();
  installCf({ store: partialStore, turnFail: true }); // TURN now unavailable
  const r = await post("/api/setup", setupBody(), env);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.turn, false, "retry honestly reports no TURN");
  assert.ok(!partialStore.has("TURN_KEY_ID") && !partialStore.has("TURN_KEY_SECRET"),
    "stale TURN secrets of the deleted key remain: " +
    [...partialStore.keys()].filter((k) => k.startsWith("TURN")).join(","));
});

await check("setup: accounts API 500 non-JSON with accountId answers JSON error, does not throw", async () => {
  const { env } = makeEnv();
  installCf({ accounts: () => new Response("<html>gateway</html>", { status: 500 }) });
  const r = await post("/api/setup", setupBody({ accountId: ACC }), env);
  assert.ok([400, 401, 502].includes(r.status), "status " + r.status);
  const d = await r.json();
  assert.equal(d.ok, false);
});

await check("setup: accounts result of wrong shape (object, not array) answers JSON error", async () => {
  const { env } = makeEnv();
  installCf({ accounts: (ok) => ok({ id: ACC }) });
  const r = await post("/api/setup", setupBody(), env);
  assert.ok([400, 401, 502].includes(r.status), "status " + r.status);
  assert.equal((await r.json()).ok, false);
});

await check("setup: oversized TURN id is not silently orphaned (deleted or reported)", async () => {
  const { env } = makeEnv();
  const cf = installCf({
    turn: (ok) => ok({ keyId: "t".repeat(200), secret: "turnsecret" }),
  });
  const r = await post("/api/setup", setupBody(), env);
  const d = await r.json();
  const deleted = cf.calls.some((c) => c.startsWith("DELETE") && c.includes("turn_keys"));
  assert.ok(deleted || d.orphanTurn || r.status !== 200,
    "install ok, turn=" + d.turn + ", no DELETE, no orphan report: key leaked silently");
});

await check("setup control: SFU without secret is cleaned up and reported as failure", async () => {
  const { env } = makeEnv();
  const cf = installCf({ sfu: (ok) => ok({ uid: "sfu9" }) });
  const r = await post("/api/setup", setupBody(), env);
  assert.equal(r.status, 502);
  assert.ok(cf.calls.some((c) => c.startsWith("DELETE") && c.includes("calls/apps/sfu9")));
});

await check("setup concurrency across isolates: two isolates cannot both install", async () => {
  // A second module instance = a second Worker isolate: setupInFlight is
  // per-isolate memory, so this is the race the in-isolate lock cannot see.
  const worker2 = (await import("../src/worker.js?isolate=2")).default;
  const { env } = makeEnv();
  const inner = installCf();
  const slowFetch = globalThis.fetch;
  globalThis.fetch = async (url, o) => {
    await new Promise((res) => setTimeout(res, 15));
    return slowFetch(url, o);
  };
  const mk = (w, user) => w.fetch(new Request(BASE + "/api/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: BASE,
      "CF-Connecting-IP": "1.2.3.4" },
    body: JSON.stringify(setupBody({ username: user })),
  }), env);
  const [r1, r2] = await Promise.all([mk(worker, "alice"), mk(worker2, "bob")]);
  const sfuCreates = inner.calls.filter(
    (c) => c.startsWith("POST") && c.includes("calls/apps")).length;
  assert.deepEqual([r1.status, r2.status].sort(), [200, 409],
    "both isolates installed (statuses " + r1.status + "/" + r2.status +
    ", SFU apps created: " + sfuCreates + "); secret writes interleave");
});

// ============================ UPDATE ============================

await check("update control: newer source deploys once and stores token", async () => {
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" });
  const cf = installCf();
  const r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  assert.equal(r.status, 200);
  assert.equal(cf.calls.filter((c) => c === "DEPLOY").length, 1);
  assert.equal(cf.store.get("CF_API_TOKEN"), TOKEN);
});

await check("update: stale/older source never downgrades (no deploy, upToDate)", async () => {
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" });
  const cf = installCf({ source: srcAt(CUR - 1) });
  const r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.equal(d.upToDate, true);
  assert.ok(!cf.calls.includes("DEPLOY"), "older source must not deploy");
});

await check("update: truncated source (cut after export default) is refused, not deployed", async () => {
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" });
  const cut = srcAt(9999999999);
  const truncated = cut.slice(0, cut.indexOf("export default") + 5000);
  assert.ok(truncated.includes("export class CallRoom"));
  assert.ok(truncated.length < cut.length * 0.75,
    "fixture really is truncated (" + truncated.length + "/" + cut.length + ")");
  const cf = installCf({ source: truncated });
  const r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  assert.equal(r.status, 502, "truncated source must be source-failed, got " + r.status);
  assert.ok(!cf.calls.includes("DEPLOY"), "truncated worker was deployed");
});

await check("update: oversized source and 9-digit version source refused, no deploy", async () => {
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" });
  let cf = installCf({ source: srcAt(9999999999) + "x".repeat(3000001) });
  let r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  assert.equal(r.status, 502); assert.ok(!cf.calls.includes("DEPLOY"));
  cf = installCf({ source: srcAt(999999999) }); // 9 digits: unparseable version
  r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  assert.equal(r.status, 502); assert.ok(!cf.calls.includes("DEPLOY"));
});

await check("update partial failure: owner-key hash stored but token store fails -> key still shown / not locked out", async () => {
  const store = new Map();
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" }); // legacy: no owner key
  installCf({ store, failSecrets: ["CF_API_TOKEN"] });
  const r = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  const d = await r.json();
  assert.equal(r.status, 200);
  assert.ok(store.has("OWNER_KEY_HASH"), "fixture: hash landed");
  assert.ok(typeof d.ownerKey === "string" && d.ownerKey.startsWith("khras-owner-"),
    "hash stored but ownerKey never returned (ownerKeyFailed=" + d.ownerKeyFailed +
    "); next update with a fresh token will 403 forever");
  // Follow-up in the state the partial failure left behind:
  const env2 = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y",
    OWNER_KEY_HASH: store.get("OWNER_KEY_HASH") }).env;
  installCf({ store });
  const r2 = await post("/api/update",
    { token: TOKEN, name: "khras-test", ownerKey: d.ownerKey }, env2);
  assert.equal(r2.status, 200, "follow-up update locked out: " + r2.status);
});

await check("update concurrency: second concurrent update gets 409, exactly one deploy", async () => {
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y" });
  let release, enteredResolve;
  const gate = {
    wait: new Promise((res) => { release = res; }),
    entered: () => enteredResolve(),
  };
  const entered = new Promise((res) => { enteredResolve = res; });
  const cf = installCf({ deployGate: gate });
  const first = post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  await entered;
  const second = await post("/api/update", { token: TOKEN, name: "khras-test" }, env);
  release();
  const firstRes = await first;
  assert.equal(second.status, 409, "concurrent update");
  assert.equal(firstRes.status, 200);
  assert.equal(cf.calls.filter((c) => c === "DEPLOY").length, 1);
});

await check("revoke partial failure: account secret can still be cleaned on retry", async () => {
  const store = new Map([["CF_API_TOKEN", TOKEN], ["CF_ACCOUNT_ID", ACC]]);
  const key = "khras-owner-" + "A".repeat(32);
  const hash = crypto.createHash("sha256")
    .update("khras-owner-key:" + key).digest("hex");
  const { env } = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y",
    OWNER_KEY_HASH: hash, CF_API_TOKEN: TOKEN, CF_ACCOUNT_ID: ACC });
  installCf({ store, failDeletes: ["CF_ACCOUNT_ID"] });
  let r = await post("/api/update/revoke",
    { ownerKey: key, name: "khras-test" }, env);
  assert.equal(r.status, 502, "partial revoke reported");
  assert.ok(store.has("CF_API_TOKEN") && store.has("CF_ACCOUNT_ID"),
    "fixture: account delete failed, credential kept for retry");
  const env2 = makeEnv({ SFU_APP_ID: "x", SFU_APP_SECRET: "y",
    OWNER_KEY_HASH: hash, CF_API_TOKEN: TOKEN, CF_ACCOUNT_ID: ACC }).env;
  installCf({ store });
  r = await post("/api/update/revoke", { ownerKey: key, name: "khras-test" }, env2);
  assert.equal(r.status, 200, "retry cannot finish the revoke: " + r.status);
  assert.equal(store.size, 0, "orphan CF_ACCOUNT_ID secret remains");
});

await check("update: Persian name / oversized ownerKey / oversized body rejected, no deploy", async () => {
  const { env } = ownerEnv();
  const cf = installCf();
  let r = await post("/api/update", { token: TOKEN, name: "خراس" }, env);
  assert.equal(r.status, 400);
  r = await post("/api/update",
    { token: TOKEN, name: "khras-test", ownerKey: "k".repeat(500) }, env);
  assert.equal(r.status, 403);
  r = await post("/api/update",
    JSON.stringify({ token: TOKEN, name: "khras-test", pad: "x".repeat(5000) }), env);
  assert.equal(r.status, 413);
  assert.ok(!cf.calls.includes("DEPLOY"));
});

// ============================ OWNER ============================

await check("owner login: 128-char password exact ok, same password + suffix rejected (no truncation)", async () => {
  const pw = "A".repeat(128);
  const { env } = ownerEnv(pw);
  assert.equal((await login(env, "owner1", pw)).r.status, 200, "exact");
  assert.equal((await login(env, "owner1", pw + "B")).r.status, 403,
    "password longer than stored one authenticated via slice(0,128)");
  assert.equal((await login(env, "owner1", pw.slice(0, 127))).r.status, 403, "shorter");
});

await check("owner password change: Persian password works, Persian username rejected without writes", async () => {
  const { env, state } = ownerEnv();
  const cf = installCf();
  const { cookie } = await login(env, "owner1", "correct-horse");
  let r = await post("/api/owner/password",
    { username: "مالک", password: "new-password-1" }, env, { Cookie: cookie });
  assert.equal(r.status, 400);
  assert.equal(state.creds, null, "no DO write on rejected username");
  assert.equal(cf.store.size, 0, "no secret write on rejected username");
  const pw = "رمز‌تازه‌ی-من-۱۲۳۴";
  r = await post("/api/owner/password",
    { username: "owner2", password: pw }, env, { Cookie: cookie });
  assert.equal(r.status, 200);
  assert.equal((await login(env, "owner2", pw)).r.status, 200, "Persian password login");
  assert.equal((await login(env, "owner2", pw.replace(/ی/g, "ي"))).r.status, 403);
});

await check("owner password concurrency: two simultaneous changes do not silently kill one", async () => {
  let release, enteredResolve;
  const gate = {
    wait: new Promise((res) => { release = res; }),
    entered: () => enteredResolve(),
  };
  const entered = new Promise((res) => { enteredResolve = res; });
  const { env } = ownerEnv("correct-horse", {}, { credsGate: gate });
  installCf();
  const { cookie } = await login(env, "owner1", "correct-horse");
  const a = post("/api/owner/password",
    { username: "alice", password: "alice-pass-123" }, env, { Cookie: cookie });
  await entered; // A is parked inside the DO creds write
  const b = await post("/api/owner/password",
    { username: "bob", password: "bob-pass-12345" }, env, { Cookie: cookie });
  release();
  const aRes = await a;
  assert.ok(!(aRes.status === 200 && b.status === 200) ||
    (await login(env, "bob", "bob-pass-12345")).r.status === 200,
    "both changes returned 200 but bob's creds were silently overwritten by alice's");
});

await check("owner password partial failure: failed change leaves old login intact, no half-renamed user", async () => {
  const { env } = ownerEnv("correct-horse", {}, { credsFail: true });
  const cf = installCf({ failSecrets: ["OWNER_PASS_HASH"] });
  const { cookie } = await login(env, "owner1", "correct-horse");
  const r = await post("/api/owner/password",
    { username: "newuser", password: "brand-new-pass" }, env, { Cookie: cookie });
  assert.notEqual(r.status, 200, "change must report failure");
  // State after the partial write, as the next isolate would see it:
  const env2 = makeEnv({
    SFU_APP_ID: "x", SFU_APP_SECRET: "y",
    OWNER_USER: cf.store.get("OWNER_USER") || "owner1",
    OWNER_PASS_HASH: cf.store.get("OWNER_PASS_HASH") ||
      passRecord("correct-horse"),
  }).env;
  assert.equal((await login(env2, "owner1", "correct-horse")).r.status, 200,
    "old login broken by failed change (OWNER_USER secret already renamed to " +
    cf.store.get("OWNER_USER") + ")");
  assert.equal((await login(env2, "newuser", "correct-horse")).r.status, 403,
    "half-applied rename: new username + old password logs in");
});

await check("owner password change: non-string username rejected, not silently kept", async () => {
  const { env, state } = ownerEnv();
  installCf();
  const { cookie } = await login(env, "owner1", "correct-horse");
  const r = await post("/api/owner/password",
    { username: 12345, password: "brand-new-pass" }, env, { Cookie: cookie });
  assert.equal(r.status, 400, "got " + r.status);
  assert.equal(state.creds, null);
});

await check("owner control: session dies after password change", async () => {
  const { env } = ownerEnv();
  installCf();
  const { cookie } = await login(env, "owner1", "correct-horse");
  let r = await worker.fetch(new Request(BASE + "/api/owner/status",
    { headers: { Cookie: cookie } }), env);
  assert.equal(r.status, 200);
  r = await post("/api/owner/password",
    { username: "owner1", password: "brand-new-pass" }, env, { Cookie: cookie });
  assert.equal(r.status, 200);
  r = await worker.fetch(new Request(BASE + "/api/owner/status",
    { headers: { Cookie: cookie } }), env);
  assert.equal(r.status, 401, "stale session after password change");
});

await check("owner delete-room: Persian/oversized room 400 without DO call, DO failure 502, happy 200", async () => {
  const { env, state } = ownerEnv();
  installCf();
  const { cookie } = await login(env, "owner1", "correct-horse");
  let r = await post("/api/owner/delete-room", { room: "اتاق‌من" }, env,
    { Cookie: cookie });
  assert.equal(r.status, 400);
  r = await post("/api/owner/delete-room", { room: "A".repeat(100) }, env,
    { Cookie: cookie });
  assert.equal(r.status, 400);
  assert.equal(state.deletedRooms.length, 0);
  r = await post("/api/owner/delete-room", { room: "ABCDEFGHIJ" }, env,
    { Cookie: cookie });
  assert.equal(r.status, 200);
  assert.deepEqual(state.deletedRooms, ["ABCDEFGHIJ"]);

  const failing = ownerEnv("correct-horse", {}, { deleteRoomFail: true });
  const c2 = (await login(failing.env, "owner1", "correct-horse")).cookie;
  r = await post("/api/owner/delete-room", { room: "ABCDEFGHIJ" },
    failing.env, { Cookie: c2 });
  assert.equal(r.status, 502, "DO failure must surface, not fake ok");
});

await check("owner login: oversized body / huge password / array username fail cleanly", async () => {
  const { env } = ownerEnv();
  let r = await post("/api/owner/login",
    JSON.stringify({ username: "owner1", password: "x".repeat(5000) }), env);
  assert.equal(r.status, 400, "oversized login body");
  r = await post("/api/owner/login",
    { username: "owner1", password: "x".repeat(2000) }, env);
  assert.equal(r.status, 403, "huge-but-in-cap password");
  r = await post("/api/owner/login",
    { username: ["owner1"], password: "correct-horse" }, env);
  assert.equal(r.status, 403, "array username");
  r = await post("/api/owner/login", { username: "owner1" }, env);
  assert.equal(r.status, 403, "missing password");
});

// ============================ BOT ============================

const sent = [];
let telegramMode = "ok"; // ok | okFalse
globalThis.fetch = async (url, o) => {
  sent.push(JSON.parse(o.body));
  if (telegramMode === "okFalse")
    return Response.json({ ok: false, description: "bad" }, { status: 200 });
  return Response.json({ ok: true });
};
const benv = {
  BOT_TOKEN: "123456:" + "A".repeat(35),
  APP_URL: "https://example.workers.dev",
  WEBHOOK_SECRET: "s3cret", BOT_USERNAME: "KhrasBot",
};
let bseq = 0;
function bpost(text, opts = {}) {
  bseq++;
  return bot.fetch(new Request("https://bot.example/", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret",
      "Content-Type": "application/json" },
    body: JSON.stringify({ update_id: opts.updateId ?? 500000 + bseq,
      message: { message_id: 7, chat: { id: opts.chat ?? -700000 - bseq },
        from: { id: opts.user ?? 700000 + bseq,
          first_name: opts.from ?? "دوست" }, text } }),
  }), benv);
}

await check("bot: Persian title truncated at 40 code points, ZWNJ kept, no lone surrogate", async () => {
  sent.length = 0;
  const title = "می‌خواهم".repeat(20); // ZWNJ inside, 160 code points
  const r = await bpost("/khras " + title);
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  const m = /«([^»]*)»/.exec(sent[0].text);
  assert.ok(m, "title quoted");
  assert.ok([...m[1]].length <= 40, "title code points " + [...m[1]].length);
  assert.ok(m[1].includes("‌"), "ZWNJ preserved");
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(sent[0].text));
});

await check("bot: oversized title truncated; >1MiB declared body refused 413", async () => {
  sent.length = 0;
  let r = await bpost("/khras " + "ش".repeat(10000));
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].text.length < 2000, "sent text bounded");
  sent.length = 0;
  const big = JSON.stringify({ update_id: 600001, message: {
    message_id: 1, chat: { id: -1 }, from: { id: 1 },
    text: "/khras " + "x".repeat(1100000) } });
  r = await bot.fetch(new Request("https://bot.example/", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret",
      "Content-Type": "application/json",
      "Content-Length": String(big.length) },
    body: big,
  }), benv);
  assert.equal(r.status, 413);
  assert.equal(sent.length, 0);
});

await check("bot: >1MiB chunked body without Content-Length also refused", async () => {
  sent.length = 0;
  const big = JSON.stringify({ update_id: 600002, message: {
    message_id: 1, chat: { id: -2 }, from: { id: 2 },
    text: "/khras " + "x".repeat(1100000) } });
  const stream = new ReadableStream({
    start(c) {
      const enc = new TextEncoder();
      for (let i = 0; i < big.length; i += 65536)
        c.enqueue(enc.encode(big.slice(i, i + 65536)));
      c.close();
    },
  });
  const req = new Request("https://bot.example/", {
    method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret",
      "Content-Type": "application/json" },
    body: stream, duplex: "half",
  });
  assert.equal(req.headers.get("content-length"), null, "fixture: no CL header");
  const r = await bot.fetch(req, benv);
  assert.equal(r.status, 413, "chunked oversized body got " + r.status);
  assert.equal(sent.length, 0, "oversized chunked update was processed");
});

await check("bot concurrency: 20 simultaneous commands from one user send exactly 5", async () => {
  sent.length = 0;
  const user = 880001, chat = -880001;
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) =>
    bpost("/khras هم‌زمان", { user, chat, updateId: 610000 + i })));
  assert.ok(results.every((r) => r.status === 200));
  assert.equal(sent.length, 5, "rate cap under concurrency");
});

await check("bot partial failure: Telegram 200 ok:false -> 502, retry of same update delivered", async () => {
  sent.length = 0;
  telegramMode = "okFalse";
  let r = await bpost("/khras", { user: 880002, chat: -880002, updateId: 620001 });
  telegramMode = "ok";
  assert.equal(r.status, 502);
  r = await bpost("/khras", { user: 880002, chat: -880002, updateId: 620001 });
  assert.equal(r.status, 200);
  assert.equal(sent.length, 2, "one failed attempt + one delivered retry");
});

await check("bot: duplicate negative/float update_id is deduped or rejected, not sent twice", async () => {
  sent.length = 0;
  await bpost("/khras", { user: 880003, chat: -880003, updateId: -5 });
  await bpost("/khras", { user: 880003, chat: -880003, updateId: -5 });
  assert.equal(sent.length, 1, "negative update_id sent " + sent.length + " times");
});

await check("bot: empty/bidi-only title sends plain invite; oversized Persian name truncated", async () => {
  sent.length = 0;
  let r = await bpost("/khras \u202e\u2066\u200f", { from: "دوست" });
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].text.includes("«"), "no empty quoted title");
  sent.length = 0;
  r = await bpost("/khras", { from: "م".repeat(100) + "😀".repeat(10) });
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].text.includes("م".repeat(25)), "name truncated at 24");
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(sent[0].text));
});

await check("bot: NBSP-separated Persian title accepted, ZWNJ-glued command ignored", async () => {
  sent.length = 0;
  await bpost("/khras\u00a0شب‌نشینی");
  assert.equal(sent.length, 1, "NBSP separator");
  assert.ok(sent[0].text.includes("شب‌نشینی"));
  sent.length = 0;
  await bpost("/khras\u200cشب‌نشینی");
  assert.equal(sent.length, 0, "ZWNJ is not a command separator");
});

console.log("\nboth-ways-install: " + passed + " passed, " + failed + " failed");
if (failed) {
  console.log("BUGS REPRODUCED:");
  for (const f of failures) console.log(" - " + f);
  process.exit(1);
}

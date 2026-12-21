// تست حمله‌ی سرور خراس، راندهای ۱ تا ۲۵: احراز هویت، هم‌زمانی، سهمیه و
// محدودیت نرخ (CallRoom + Worker API). هر راند انتظار امن را می‌سنجد؛
// FAIL یعنی باگ برگشته است. اجرا آفلاین: node test/server-attacks.mjs
import worker, { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(round, name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} R${round} ${name}${detail ? " :: " + detail : ""}`);
  if (ok) passed++; else failed++;
}
const ROOM = "ATTACKROOM1";
const roomsByName = new Map();
let usage, rateKeys, rateDecision;
function resetGlobals() {
  usage = { minutes: 0, mode: "ok", adds: [] };
  rateKeys = [];
  rateDecision = () => true;
}
resetGlobals();
function makeEnv(extra = {}) {
  return Object.assign({
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: {
      idFromName: (n) => {
        if (typeof n !== "string") throw new TypeError("idFromName expects string");
        return n;
      },
      get: (name) => ({
        fetch: async (url, opts) => {
          if (url instanceof Request) {
            const room = roomsByName.get(name);
            if (room) return room.fetch(url);
            return Response.json({ ok: false }, { status: 404 });
          }
          const u = new URL(url);
          if (u.pathname === "/usage-get") {
            if (usage.mode === "throw") throw new Error("usage down");
            if (usage.mode === "error") return Response.json({ error: "x" }, { status: 500 });
            return Response.json({ minutes: usage.minutes });
          }
          if (u.pathname === "/usage-add") {
            if (usage.mode !== "ok") return Response.json({ ok: false }, { status: 500 });
            const m = JSON.parse(opts.body).minutes;
            usage.adds.push(m); usage.minutes += m;
            return Response.json({ ok: true });
          }
          if (u.pathname === "/rate") {
            const body = JSON.parse(opts.body);
            rateKeys.push(body.key);
            return Response.json({ ok: rateDecision(body.key) });
          }
          const room = roomsByName.get(name);
          if (room) return room.fetch(new Request(url, opts));
          return Response.json({ ok: false }, { status: 404 });
        },
      }),
    },
  }, extra);
}
let seq = 0;
function makeRoom(envExtra = {}) {
  resetGlobals();
  const store = new Map(), sockets = [], alarms = [];
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
      list: async ({ prefix } = {}) => new Map(
        [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix))),
      getAlarm: async () => alarms.length ? alarms[alarms.length - 1] : null,
      setAlarm: async (t) => { alarms.push(t); },
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => { sockets.push(ws); },
  };
  const room = new CallRoom(ctx, makeEnv(envExtra));
  const h = { room, store, sockets, alarms };
  roomsByName.set(ROOM, room);
  return h;
}
function fakeSocket(srcHash) {
  const ws = {
    inbox: [], closed: null, att: null,
    serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return this.att ? JSON.parse(JSON.stringify(this.att)) : null; },
    send(text) { this.inbox.push(JSON.parse(text)); },
    close(code) { this.closed = code; },
  };
  ws.serializeAttachment({
    id: crypto.randomUUID(), src: srcHash, room: ROOM,
    name: null, token: null, tokenExp: 0, sessionId: null, tracks: [],
    host: false, handUp: false, state: {}, joinedAt: 0, lastAccrue: 0,
    deadline: Date.now() + 15000,
  });
  return ws;
}
function addSocket(h, srcHash = "src-" + (++seq)) {
  const ws = fakeSocket(srcHash);
  h.sockets.push(ws);
  return ws;
}
const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);
async function joinPlain(room, ws, msg = {}) {
  const m = Object.assign({ type: "join", name: "مهمان" }, msg);
  m.settings = Object.assign({ e2ee: false }, m.settings || {});
  return send(room, ws, m);
}
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
async function makeDevice() {
  const ecdh = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ecdhJwk = await crypto.subtle.exportKey("jwk", ecdh.publicKey);
  const signing = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const idJwk = await crypto.subtle.exportKey("jwk", signing.publicKey);
  return {
    ecdhPub: { kty: "EC", crv: "P-256", x: ecdhJwk.x, y: ecdhJwk.y },
    identityPub: { kty: "EC", crv: "P-256", x: idJwk.x, y: idJwk.y },
    signingKey: signing.privateKey,
  };
}
async function joinMsg(dev, name, extra = {}) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const payload = "khras-join-v1\n" + ROOM + "\n" + name + "\n" +
    dev.ecdhPub.x + "." + dev.ecdhPub.y + "\n" + nonce + "\n" + ts;
  const sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, dev.signingKey,
    new TextEncoder().encode(payload))));
  return Object.assign({ type: "join", name, e2eePub: dev.ecdhPub,
    e2eeCapable: true, identityPub: dev.identityPub, identityNonce: nonce,
    identityTs: ts, identitySig: sig }, extra);
}
async function apiAuth(room, body) {
  const res = await room.fetch(new Request("https://room/api-auth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
  let data = null;
  try { data = await res.json(); } catch (e) {}
  return { status: res.status, data };
}
const authOf = (ws, action, extra = {}) =>
  Object.assign({ id: ws.att.id, token: ws.att.token, action }, extra);
async function workerApi(path, body, token = "bad-token", env = makeEnv()) {
  return worker.fetch(new Request("https://khras.test" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://khras.test",
      "CF-Connecting-IP": "203.0.113.7", Authorization: "Bearer " + token },
    body: typeof body === "string" || body instanceof ReadableStream
      ? body : JSON.stringify(body),
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  }), env, {});
}
const origFetch = globalThis.fetch;
async function withFetch(fn, cb) {
  globalThis.fetch = fn;
  try { return await cb(); } finally { globalThis.fetch = origFetch; }
}
function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

// R1: non-WS request must not burn join/joinroom rate quota
{
  const h = makeRoom();
  const res = await worker.fetch(new Request("https://khras.test/ws/" + ROOM,
    { headers: { "CF-Connecting-IP": "203.0.113.9" } }), makeEnv(), {});
  check(1, "non-WS /ws/ rejected without burning join rate",
    res.status === 426 && rateKeys.length === 0,
    `status=${res.status} rateKeys=${JSON.stringify(rateKeys)}`);
  let res2;
  try {
    res2 = await worker.fetch(new Request("https://khras.test/ws/" + ROOM,
      { method: "POST", headers: { Upgrade: "websocket",
        "CF-Connecting-IP": "203.0.113.9" } }), makeEnv(), {});
  } catch (e) { res2 = { status: "throw" }; }
  check(1, "POST upgrade rejected without burning join rate",
    res2.status === 426 && rateKeys.length === 0,
    `status=${res2.status} rateKeys=${JSON.stringify(rateKeys)}`);
}

// R2: unauthenticated ice/session must not burn per-source quota
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  rateKeys = [];
  const r1 = await workerApi("/api/ice", { room: ROOM, id: host.att.id });
  const r2 = await workerApi("/api/session", { room: ROOM, id: host.att.id });
  check(2, "unauth ice/session do not burn source quota",
    r1.status === 403 && r2.status === 403 &&
    !rateKeys.some((k) => k.startsWith("ice:") || k.startsWith("session:")),
    `ice=${r1.status} session=${r2.status} rateKeys=${JSON.stringify(rateKeys)}`);
}

// R3: room type confusion (number/array coerced by regex)
{
  makeRoom();
  let out = [];
  for (const roomVal of [1234567890, [ROOM], { toString: () => ROOM }, true]) {
    try {
      const r = await workerApi("/api/ice", { room: roomVal, id: "x" });
      out.push(r.status);
    } catch (e) { out.push("throw:" + e.message); }
  }
  check(3, "non-string room rejected 403, no throw",
    out.every((s) => s === 403), JSON.stringify(out));
}

// R4: oversized chunked body stopped at cap, not fully buffered
{
  makeRoom();
  let pulled = 0;
  const stream = new ReadableStream({
    pull(ctrl) {
      pulled++;
      if (pulled > 100) { ctrl.close(); return; }
      ctrl.enqueue(new TextEncoder().encode("x".repeat(16384)));
    },
  });
  const res = await workerApi("/api/ice", stream);
  check(4, "chunked body > cap: 413 after ~cap bytes only",
    res.status === 413 && pulled <= 12,
    `status=${res.status} chunksPulled=${pulled}/100`);
}

// R5: kick same-key guest tab must not close the host socket
{
  const h = makeRoom();
  const dev = await makeDevice();
  const host = addSocket(h, "host-src");
  await send(h.room, host, await joinMsg(dev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  const tab = addSocket(h, "host-src");
  await send(h.room, tab, await joinMsg(dev, "میزبان"));
  await send(h.room, host, { type: "approve", id: tab.att.id });
  await send(h.room, host, { type: "kick", id: tab.att.id });
  check(5, "kick same-device tab leaves host connected+host",
    !host.closed && h.room.peers().some((p) => p.att.id === host.att.id && p.att.host) &&
    !!tab.closed,
    `hostClosed=${host.closed} tabClosed=${tab.closed} peers=${h.room.peers().length}`);
}

// R6: register-session closes previous SFU session tracks
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const calls = [];
  await withFetch(async (url, opts) => {
    calls.push({ url: String(url), body: opts && opts.body });
    return Response.json({});
  }, async () => {
    await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-aaaa1111" }));
    await apiAuth(h.room, authOf(host, "published-record",
      { sessionId: "sess-aaaa1111",
        tracks: [{ slot: "audio", mid: "0", trackName: host.att.id + "-audio" }] }));
    calls.length = 0;
    await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-bbbb2222" }));
  });
  check(6, "new session registration closes old session tracks",
    calls.some((c) => c.url.includes("/sessions/sess-aaaa1111/tracks/close")),
    JSON.stringify(calls.map((c) => c.url)));
}

// R7/R8: SFU publish/subscribe whose record-auth fails (kicked mid-flight)
// must close the just-created SFU tracks
async function recordFailEnv(action, authReply) {
  const actions = [];
  const env = makeEnv();
  const innerGet = env.ROOMS.get;
  env.ROOMS.get = (name) => {
    if (name === "__usage__" || name === "__ratelimit__") return innerGet(name);
    return { fetch: async (url, opts) => {
      const body = JSON.parse(opts.body);
      actions.push(body.action);
      if (body.action === action) return Response.json(authReply);
      return Response.json({ ok: false, error: "not-in-room" }, { status: 403 });
    } };
  };
  return { env, actions };
}
{
  makeRoom();
  const { env } = await recordFailEnv("publish",
    { ok: true, tracks: [{ mid: "0", slot: "audio", trackName: "peer1-audio" }] });
  const calls = [];
  const res = await withFetch(async (url, opts) => {
    calls.push({ url: String(url), body: opts && opts.body });
    return Response.json({ tracks: [{ mid: "0", trackName: "peer1-audio" }] });
  }, () => workerApi("/api/publish",
    { room: ROOM, id: "peer1", sessionId: "sess-cccc3333",
      sessionDescription: { type: "offer", sdp: "v=0" },
      tracks: [{ mid: "0", slot: "audio" }] }, "tok", env));
  check(7, "publish record-auth failure closes SFU tracks",
    calls.some((c) => c.url.includes("/sessions/sess-cccc3333/tracks/close")),
    `status=${res.status} calls=${JSON.stringify(calls.map((c) => c.url))}`);
}
{
  makeRoom();
  const { env, actions } = await recordFailEnv("subscribe",
    { ok: true, tracks: [{ sessionId: "sess-other1", trackName: "peer2-audio" }] });
  const calls = [];
  const res = await withFetch(async (url, opts) => {
    calls.push({ url: String(url), body: opts && opts.body });
    return Response.json({ tracks: [{ mid: "5", trackName: "peer2-audio" }] });
  }, () => workerApi("/api/subscribe",
    { room: ROOM, id: "peer1", sessionId: "sess-cccc3333",
      tracks: [{ sessionId: "sess-other1", trackName: "peer2-audio" }] }, "tok", env));
  check(8, "subscribe record-auth failure closes SFU tracks + refunds",
    calls.some((c) => c.url.includes("/sessions/sess-cccc3333/tracks/close")) &&
    actions.includes("subscribe-refund"),
    `status=${res.status} calls=${JSON.stringify(calls.map((c) => c.url))} actions=${JSON.stringify(actions)}`);
}

// R9: usage accrual cannot be erased by session re-register / demotion
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  await withFetch(async () => Response.json({}), async () => {
    await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-aaaa1111" }));
    await apiAuth(h.room, authOf(host, "published-record",
      { sessionId: "sess-aaaa1111",
        tracks: [{ slot: "audio", mid: "0", trackName: host.att.id + "-audio" }] }));
    host.serializeAttachment(Object.assign({}, host.att,
      { lastAccrue: Date.now() - 24000 }));
    usage.adds = [];
    await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-bbbb2222" }));
  });
  const sum = usage.adds.reduce((a, b) => a + b, 0);
  check(9, "re-register accrues elapsed media time (no erasure)",
    sum >= 0.39, `accrued=${sum.toFixed(3)}min expected~0.4`);
}
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const guest = addSocket(h); await joinPlain(h.room, guest, { name: "مهمان" });
  guest.serializeAttachment(Object.assign({}, guest.att,
    { media: true, lastAccrue: Date.now() - 24000, sessionId: "sess-gggg7777",
      tracks: [{ mid: "0", slot: "audio" }] }));
  usage.adds = [];
  await withFetch(async () => Response.json({}), () =>
    send(h.room, host, { type: "settings",
      settings: { e2ee: true, publicRoom: false } }));
  const sum = usage.adds.reduce((a, b) => a + b, 0);
  check(9, "demotion accrues elapsed media time (no erasure)",
    guest.att.pending === true && sum >= 0.39,
    `pending=${guest.att.pending} accrued=${sum.toFixed(3)}min`);
}

// R10: alarm usage-cap check fail-closed when counter is down
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  host.serializeAttachment(Object.assign({}, host.att,
    { media: true, lastAccrue: Date.now() - 60000 }));
  usage.mode = "error";
  await h.room.alarm();
  check(10, "alarm closes room when usage counter unreadable",
    got(host, "usage-cap").length === 1 && !!host.closed,
    `closed=${host.closed} msgs=${JSON.stringify(host.inbox.map((m) => m.type))}`);
  usage.mode = "ok";
}

// R11: idle-close of last peer starts empty-room TTL; old state expires
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  await send(h.room, host, { type: "chat", text: "secret-old-chat" });
  host.serializeAttachment(Object.assign({}, host.att,
    { joinedAt: Date.now() - 31 * 60000, media: false }));
  await h.room.alarm();
  const emptySince = h.store.get("emptySince");
  check(11, "idle close of last peer sets emptySince",
    !!host.closed && typeof emptySince === "number",
    `closed=${host.closed} emptySince=${emptySince}`);
  if (emptySince) h.store.set("emptySince", Date.now() - 11 * 60000);
  const next = addSocket(h); await joinPlain(h.room, next, { name: "تازه" });
  const welcome = got(next, "welcome")[0];
  check(11, "expired empty room: old chat history not delivered",
    !!welcome && !(welcome.history || []).some((m) => m.text === "secret-old-chat"),
    `history=${JSON.stringify(welcome && welcome.history)}`);
}

// R12: idle host close promotes a remaining guest immediately
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const guest = addSocket(h); await joinPlain(h.room, guest, { name: "مهمان" });
  host.serializeAttachment(Object.assign({}, host.att,
    { joinedAt: Date.now() - 31 * 60000, media: false }));
  guest.serializeAttachment(Object.assign({}, guest.att,
    { media: true, lastAccrue: Date.now() }));
  await h.room.alarm();
  check(12, "alarm promotes guest when host idle-closes",
    !!host.closed && guest.att.host === true &&
    got(guest, "host-changed").length >= 1,
    `hostClosed=${host.closed} guestHost=${guest.att.host}`);
}

// R13: transfer to plain host clears stale host identity pin
{
  const h = makeRoom();
  const dev = await makeDevice();
  const host = addSocket(h);
  await send(h.room, host, await joinMsg(dev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  const guest = addSocket(h);
  await send(h.room, guest, { type: "join", name: "ساده", e2eeCapable: false });
  await send(h.room, host, { type: "approve", id: guest.att.id });
  await send(h.room, host, { type: "transfer-host", id: guest.att.id });
  check(13, "transfer to identity-less host clears hostIdentity/hostPub",
    guest.att.host === true && !h.store.get("hostIdentity") && !h.store.get("hostPub"),
    `hostIdentity=${h.store.get("hostIdentity")} hostPub=${!!h.store.get("hostPub")} keys=${JSON.stringify([...h.store.keys()])} hostInbox=${JSON.stringify(host.inbox.map(m=>m.type))}`);
}

// R14: renegotiate success spam is capped
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-aaaa1111" }));
  let ok = 0, capped = 0;
  for (let i = 0; i < 80; i++) {
    const r = await apiAuth(h.room, authOf(host, "renegotiate",
      { sessionId: "sess-aaaa1111" }));
    if (r.data && r.data.ok) ok++; else if (r.status === 429) capped++;
  }
  check(14, "renegotiate capped (<=60/10min)", ok <= 60 && capped > 0,
    `ok=${ok} capped=${capped}`);
}

// R15: subscribe SFU-attempt spam (fail+refund loop) is capped
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const guest = addSocket(h); await joinPlain(h.room, guest, { name: "مهمان" });
  await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-host1111" }));
  await apiAuth(h.room, authOf(host, "published-record",
    { sessionId: "sess-host1111",
      tracks: [{ slot: "audio", mid: "0", trackName: host.att.id + "-audio" }] }));
  await apiAuth(h.room, authOf(guest, "register-session", { sessionId: "sess-guest222" }));
  let ok = 0, capped = 0;
  for (let i = 0; i < 200; i++) {
    const r = await apiAuth(h.room, authOf(guest, "subscribe",
      { sessionId: "sess-guest222",
        tracks: [{ sessionId: "sess-host1111", trackName: host.att.id + "-audio" }] }));
    if (r.data && r.data.ok) {
      ok++;
      await apiAuth(h.room, authOf(guest, "subscribe-refund",
        { count: 1, trackKeys: ["sess-host1111|" + host.att.id + "-audio"] }));
    } else if (r.status === 429) capped++;
  }
  check(15, "subscribe attempts capped (<=180/10min)", ok <= 180 && capped > 0,
    `ok=${ok} capped=${capped}`);
}

// R16: pre-join / pending message flood is rate-limited
{
  const h = makeRoom();
  const ws = addSocket(h);
  for (let i = 0; i < 200; i++) await send(h.room, ws, { type: "ping" });
  const entry = [...h.room._rates.entries()]
    .find(([k]) => k.startsWith(ws.att.id + "|preJoin"));
  check(16, "unjoined flood rate-limited",
    !!entry && entry[1].length <= 60,
    `preJoinTimes=${entry ? entry[1].length : "none"}`);
}

// R17: join signature nonce replay rejected
{
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h);
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  const guest = addSocket(h);
  const msg = await joinMsg(guestDev, "مهمان");
  await send(h.room, guest, msg);
  const replay = addSocket(h);
  await send(h.room, replay, JSON.parse(JSON.stringify(msg)));
  check(17, "replayed join signature does not enter queue twice",
    h.room.pendingList().length === 1 && !!replay.closed,
    `pending=${h.room.pendingList().length} replayClosed=${replay.closed}`);
}

// R18: per-source unjoined socket cap leaves room for other sources
{
  const h = makeRoom();
  const OrigResponse = globalThis.Response;
  class FakeResponse extends OrigResponse {
    constructor(body, init = {}) {
      if (init.status === 101) {
        super(null, { status: 200, headers: init.headers });
        Object.defineProperty(this, "status", { value: 101 });
        this.webSocket = init.webSocket;
      } else super(body, init);
    }
  }
  globalThis.Response = FakeResponse;
  globalThis.WebSocketPair = class {
    constructor() { this[0] = fakeSocket("client"); this[1] = fakeSocket("server"); }
  };
  try {
    const upgrade = (ip) => h.room.fetch(new Request(
      "https://khras.test/ws/" + ROOM,
      { headers: { Upgrade: "websocket", "CF-Connecting-IP": ip } }));
    const statuses = [];
    for (let i = 0; i < 4; i++) statuses.push((await upgrade("198.51.100.1")).status);
    const other = (await upgrade("198.51.100.2")).status;
    check(18, "one source cannot hold all unjoined slots",
      statuses.filter((s) => s === 101).length <= 3 && other === 101,
      `sameSrc=${JSON.stringify(statuses)} otherSrc=${other}`);
  } finally {
    globalThis.Response = OrigResponse;
    delete globalThis.WebSocketPair;
  }
}

// R19: rate map prunes dead / non-live entries
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const now = Date.now();
  for (let i = 0; i < 600; i++) {
    h.room._rates.set("dead-" + i + "|chatTimes", [now - 11 * 60000]);
  }
  h.room.rateOk(host.att, "chatTimes", 20, 60000);
  const afterOld = h.room._rates.size;
  for (let i = 0; i < 600; i++) {
    h.room._rates.set("gone-" + i + "|chatTimes", [now]);
  }
  h.room.rateOk(host.att, "handTimes", 30, 60000);
  check(19, "rate map prunes expired and non-live entries",
    afterOld < 100 && h.room._rates.size < 100,
    `afterOld=${afterOld} afterGone=${h.room._rates.size}`);
}

// R20: publish with duplicate mid rejected
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-aaaa1111" }));
  const r = await apiAuth(h.room, authOf(host, "publish",
    { sessionId: "sess-aaaa1111",
      tracks: [{ mid: "0", slot: "audio" }, { mid: "0", slot: "video" }] }));
  check(20, "duplicate mid in publish rejected", r.status === 400,
    `status=${r.status} data=${JSON.stringify(r.data)}`);
}

// R21: chat text bidi/control stripped server-side
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  await send(h.room, host, { type: "chat", text: "hi\u202eevil\u0007\u2066x" });
  const chat = got(host, "chat")[0];
  check(21, "chat bidi/control characters stripped",
    !!chat && !/[\u202a-\u202e\u2066-\u2069\u0007]/.test(chat.text),
    `text=${JSON.stringify(chat && chat.text)}`);
}

// R22: identity signature mutation fuzz never admits
{
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h);
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  const base = await joinMsg(guestDev, "مهمان");
  const flip = (s, i) => s.slice(0, i) + (s[i] === "A" ? "B" : "A") + s.slice(i + 1);
  let admitted = 0;
  for (let i = 0; i < 50; i++) {
    const m = JSON.parse(JSON.stringify(base));
    if (i % 5 === 0) m.identitySig = flip(m.identitySig, i % 80);
    else if (i % 5 === 1) m.identityNonce = flip(m.identityNonce, i % 20);
    else if (i % 5 === 2) m.identityTs = Date.now() - 11 * 60000 - i;
    else if (i % 5 === 3) m.name = "مهمان" + i;
    else m.e2eePub = Object.assign({}, m.e2eePub, { x: flip(m.e2eePub.x, i % 40) });
    const ws = addSocket(h);
    await send(h.room, ws, m);
    if (got(ws, "welcome").length || got(ws, "pending").length) admitted++;
    h.sockets.splice(h.sockets.indexOf(ws), 1);
  }
  check(22, "50 mutated join signatures: none admitted", admitted === 0,
    `admitted=${admitted}`);
}

// R23: concurrency/ops invariant fuzz (seeded)
{
  const h = makeRoom();
  const rand = rng(12345);
  const socks = [];
  for (let i = 0; i < 12; i++) socks.push(addSocket(h, "fz-" + (i % 4)));
  await joinPlain(h.room, socks[0], { name: "میزبان", settings: { maxPeers: 4 } });
  let violations = [];
  const ops = ["join", "close", "kick", "approve", "settings", "lock",
    "transfer", "chat", "state", "ping", "unknown", "hand", "reaction"];
  for (let step = 0; step < 60; step++) {
    const batch = [];
    for (let b = 0; b < 5; b++) {
      const ws = socks[Math.floor(rand() * socks.length)];
      const op = ops[Math.floor(rand() * ops.length)];
      const target = socks[Math.floor(rand() * socks.length)];
      batch.push((async () => {
        try {
          if (op === "join" && ws.att.name === null && !ws.closed)
            await joinPlain(h.room, ws, { name: "نفر" + step });
          else if (op === "close") await h.room.webSocketClose(ws);
          else if (op === "kick") await send(h.room, ws, { type: "kick", id: target.att.id });
          else if (op === "approve") await send(h.room, ws, { type: "approve", id: target.att.id });
          else if (op === "settings") await send(h.room, ws,
            { type: "settings", settings: { maxPeers: 2 + Math.floor(rand() * 3),
              locked: rand() < 0.3, chatOn: rand() < 0.8 } });
          else if (op === "lock") await send(h.room, ws, { type: "lock", locked: rand() < 0.5 });
          else if (op === "transfer") await send(h.room, ws, { type: "transfer-host", id: target.att.id });
          else if (op === "chat") await send(h.room, ws, { type: "chat", text: "m" + step });
          else if (op === "state") await send(h.room, ws, { type: "state", state: { micOn: true } });
          else if (op === "ping") await send(h.room, ws, { type: "ping" });
          else if (op === "hand") await send(h.room, ws, { type: "hand", up: true });
          else if (op === "reaction") await send(h.room, ws, { type: "reaction", emoji: "❤️" });
          else await send(h.room, ws, { type: "bogus-" + step });
        } catch (e) { violations.push(op + ":" + e.message); }
      })());
    }
    await Promise.all(batch);
    const peers = h.room.peers();
    if (peers.length > 8) violations.push("peers>8:" + peers.length);
    if (peers.length && peers.filter((p) => p.att.host).length !== 1)
      violations.push("hosts=" + peers.filter((p) => p.att.host).length +
        " peers=" + peers.length + " step=" + step);
    const tokens = peers.map((p) => p.att.token).filter(Boolean);
    if (new Set(tokens).size !== tokens.length) violations.push("dup token");
    for (const p of peers) {
      if (JSON.stringify(p.att).length > 2048) violations.push("att>2k");
    }
  }
  check(23, "300 concurrent random ops: invariants hold",
    violations.length === 0, violations.slice(0, 5).join(" | "));
}

// R24: api-auth fuzz: wrong token / wrong session / foreign track never ok
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const guest = addSocket(h); await joinPlain(h.room, guest, { name: "مهمان" });
  await apiAuth(h.room, authOf(host, "register-session", { sessionId: "sess-host1111" }));
  await apiAuth(h.room, authOf(host, "published-record",
    { sessionId: "sess-host1111",
      tracks: [{ slot: "audio", mid: "0", trackName: host.att.id + "-audio" }] }));
  await apiAuth(h.room, authOf(guest, "register-session", { sessionId: "sess-guest222" }));
  const rand = rng(999);
  const actions = ["ice", "session", "publish", "subscribe", "renegotiate",
    "register-session", "published-record", "subscribe-record", "bogus",
    "ice-refund", "publish-failed", "", null, 42];
  let bad = [];
  for (let i = 0; i < 300; i++) {
    const action = actions[Math.floor(rand() * actions.length)];
    const wrongToken = rand() < 0.5;
    const body = {
      id: rand() < 0.8 ? guest.att.id : "nobody-" + i,
      token: wrongToken ? "wrong-" + i : guest.att.token,
      action,
      sessionId: ["sess-guest222", "sess-host1111", "sess-foreign9", "", null, 7]
        [Math.floor(rand() * 6)],
      tracks: [{ mid: "0", slot: "audio" },
        { sessionId: "sess-foreign9", trackName: "x-audio" },
        { sessionId: "sess-host1111", trackName: host.att.id + "-audio" }]
        .slice(0, 1 + Math.floor(rand() * 3)),
      mids: ["0", "evil", null],
      count: Math.floor(rand() * 100) - 10,
      trackKeys: ["sess-host1111|" + host.att.id + "-audio"],
    };
    let r;
    try { r = await apiAuth(h.room, body); }
    catch (e) { bad.push("throw " + action + " " + e.message); continue; }
    if (wrongToken && r.data && r.data.ok) bad.push("wrong-token ok " + action);
    if (!wrongToken && body.sessionId !== "sess-guest222" &&
        ["publish", "subscribe", "renegotiate"].includes(action) &&
        r.data && r.data.ok) bad.push("wrong-session ok " + action);
    if (r.status >= 500) bad.push("5xx " + action + " " + r.status);
  }
  check(24, "300 api-auth fuzz cases: no auth/session bypass, no 5xx",
    bad.length === 0, bad.slice(0, 5).join(" | "));
}

// R25: WS message fuzz: no throw, invariants, bounded state
{
  const h = makeRoom();
  const host = addSocket(h); await joinPlain(h.room, host, { name: "میزبان" });
  const guest = addSocket(h); await joinPlain(h.room, guest, { name: "مهمان" });
  const unjoined = addSocket(h);
  const rand = rng(4242);
  const types = ["join", "approve", "reject", "kick", "transfer-host",
    "settings", "lock", "set-password", "e2ee-epoch", "ping", "chat",
    "reaction", "hand", "state", "e2ee-plain", "e2ee-epoch-ack",
    "e2ee-epoch-request", "published", "bogus", "", null];
  const junk = [null, true, 0, -1, 1e9, "x".repeat(200), [], {}, ["a"],
    { nested: { deep: [1, 2, 3] } }, "❤️", 3.5];
  const pick = () => junk[Math.floor(rand() * junk.length)];
  let bad = [];
  for (let i = 0; i < 500; i++) {
    const ws = [host, guest, unjoined][Math.floor(rand() * 3)];
    const msg = { type: types[Math.floor(rand() * types.length)],
      id: pick(), name: pick(), settings: pick(), locked: pick(),
      password: pick(), roomPassword: pick(), text: pick(), emoji: pick(),
      up: pick(), state: pick(), to: pick(), epoch: pick(), seq: pick(),
      iv: pick(), ct: pick(), sig: pick(),
      enc: { epoch: pick(), iv: pick(), ct: pick() },
      e2eePub: pick(), identityPub: pick(), identitySig: pick(),
      identityNonce: pick(), identityTs: pick(), resumeToken: pick(),
      e2eeCapable: pick(), e2eePlain: pick(), plainConsent: pick() };
    try { await send(h.room, ws, msg); }
    catch (e) { bad.push("throw " + msg.type + " " + e.message); }
    if (i % 100 === 99) {
      const peers = h.room.peers();
      if (peers.length > 8) bad.push("peers>8");
      if (peers.length && peers.filter((p) => p.att.host).length !== 1)
        bad.push("hosts!=1 at " + i);
      const chat = h.store.get("chat") || [];
      if (chat.length > 100) bad.push("chat>100");
      for (const p of peers) {
        if (JSON.stringify(p.att).length > 2048) bad.push("att>2k");
      }
      const s = await h.room.getSettings();
      if (typeof s.locked !== "boolean" || typeof s.e2ee !== "boolean" ||
          !(s.maxPeers >= 2 && s.maxPeers <= 8)) bad.push("bad settings");
    }
  }
  // raw non-JSON / oversized frames
  for (const raw of ["not json", "[]", "123", '"str"', "x".repeat(20000),
                     '{"type":"ping"}'.repeat(2000)]) {
    try { await h.room.webSocketMessage(guest, raw); }
    catch (e) { bad.push("raw throw " + e.message); }
  }
  check(25, "500 WS fuzz messages + raw frames: no throw, invariants hold",
    bad.length === 0, bad.slice(0, 5).join(" | "));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

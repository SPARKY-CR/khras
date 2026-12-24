// تست دوسویه‌ی سرور/اتاق خراس: مسیر خوشحال + هم‌زمانی، برش (truncation)،
// تهی/بزرگ، وضعیت کهنه/خراب، شکست جزئی (ذخیره‌سازی/SFU/شمارنده) و مرزهای
// فارسی/UTF-8. رفتار واقعی CallRoom و Worker API سنجیده می‌شود؛ FAIL یعنی
// رفتار امن/درست مورد انتظار دیده نشد. اجرا آفلاین:
//   node test/both-ways-server.mjs
// همه‌ی شناسه‌ها جعلی‌اند.
import worker, { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok, detail = "") {
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + detail : ""}`);
  if (ok) passed++; else failed++;
}
const ROOM = "BOTHWAYS01";
const roomsByName = new Map();
let sockSeq = 0;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 2000) {
  const t0 = Date.now();
  while (!fn() && Date.now() - t0 < ms) await sleep(5);
  return fn();
}
function gate() {
  let release;
  const promise = new Promise((r) => { release = r; });
  return { promise, release };
}

function makeRoom() {
  const store = new Map(), sockets = [], alarms = [];
  const h = {
    store, sockets, alarms,
    usageMinutes: 0, usageAdds: [], usageAddGate: null, usageAddFail: 0,
    usageRoom: null, failPut: {}, failDelete: {}, getGate: {},
  };
  const ctx = {
    storage: {
      get: async (k) => {
        if (h.getGate[k]) { const g = h.getGate[k]; delete h.getGate[k]; await g.promise; }
        return store.get(k);
      },
      put: async (k, v) => {
        if (h.failPut[k] > 0) { h.failPut[k]--; throw new Error("storage put failed: " + k); }
        store.set(k, v);
      },
      delete: async (k) => {
        if (h.failDelete[k] > 0) { h.failDelete[k]--; throw new Error("storage delete failed: " + k); }
        store.delete(k);
      },
      deleteAll: async () => { store.clear(); },
      list: async ({ prefix } = {}) => new Map(
        [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix))),
      getAlarm: async () => alarms.length ? alarms[alarms.length - 1] : null,
      setAlarm: async (t) => { alarms.push(t); },
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => { sockets.push(ws); },
  };
  h.env = {
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: {
      idFromName: (n) => n,
      get: (name) => ({
        fetch: async (url, opts) => {
          if (name === "__usage__" && h.usageRoom) {
            return h.usageRoom.fetch(new Request(url, opts));
          }
          const u = new URL(url);
          if (u.pathname === "/usage-get") return Response.json({ minutes: h.usageMinutes });
          if (u.pathname === "/usage-add") {
            if (h.usageAddGate) await h.usageAddGate.promise;
            if (h.usageAddFail > 0) {
              h.usageAddFail--;
              return Response.json({ ok: false }, { status: 500 });
            }
            const m = JSON.parse(opts.body).minutes;
            h.usageAdds.push(m); h.usageMinutes += m;
            return Response.json({ ok: true });
          }
          if (u.pathname === "/rate") return Response.json({ ok: true });
          const room = roomsByName.get(name);
          if (room) return room.fetch(url instanceof Request ? url : new Request(url, opts));
          return Response.json({ ok: false }, { status: 404 });
        },
      }),
    },
  };
  h.room = new CallRoom(ctx, h.env);
  roomsByName.set(ROOM, h.room);
  return h;
}
function addSocket(h, srcHash = "src-" + (++sockSeq)) {
  const ws = {
    inbox: [], closed: null, att: null,
    serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return this.att ? JSON.parse(JSON.stringify(this.att)) : null; },
    send(text) { this.inbox.push(JSON.parse(text)); },
    close(code) { this.closed = code; },
  };
  ws.serializeAttachment({
    id: "peer-" + (++sockSeq) + "-fake", src: srcHash, name: null, token: null,
    tokenExp: 0, sessionId: null, tracks: [], host: false, handUp: false,
    state: {}, joinedAt: 0, lastAccrue: 0, deadline: Date.now() + 15000,
    room: ROOM,
  });
  h.sockets.push(ws);
  return ws;
}
const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);
async function joinPlain(h, ws, msg = {}) {
  const m = Object.assign({ type: "join", name: "مهمان" }, msg);
  m.settings = Object.assign({ e2ee: false }, m.settings || {});
  return send(h.room, ws, m);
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
async function joinSigned(h, ws, dev, name, extra = {}) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const payload = "khras-join-v1\n" + ROOM + "\n" + name + "\n" +
    dev.ecdhPub.x + "." + dev.ecdhPub.y + "\n" + nonce + "\n" + ts;
  const sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, dev.signingKey,
    new TextEncoder().encode(payload))));
  return send(h.room, ws, Object.assign({ type: "join", name,
    e2eePub: dev.ecdhPub, e2eeCapable: true, identityPub: dev.identityPub,
    identityNonce: nonce, identityTs: ts, identitySig: sig }, extra));
}
async function epochMsg(dev, fromId, to, epoch, seq) {
  const iv = "AAAAAAAAAAAAAAAA", ct = "A".repeat(64);
  const payload = "khras-epoch-v1\n" + ROOM + "\n" + fromId + "\n" + to +
    "\n" + (epoch >>> 0) + "\n" + seq + "\n" + iv + "\n" + ct;
  const sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, dev.signingKey,
    new TextEncoder().encode(payload))));
  return { type: "e2ee-epoch", to, epoch, seq, iv, ct, sig };
}
function workerApi(h, path, body, token) {
  return worker.fetch(new Request("https://khras.test" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://khras.test",
      "CF-Connecting-IP": "203.0.113.7", Authorization: "Bearer " + token },
    body: JSON.stringify(body),
  }), h.env, {});
}
const origFetch = globalThis.fetch;
async function withFetch(fn, cb) {
  globalThis.fetch = fn;
  try { return await cb(); } finally { globalThis.fetch = origFetch; }
}
const hasLoneSurrogate = (s) =>
  typeof s === "string" && /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(s);

// ---------- مسیر خوشحال + فارسی ----------
{
  const h = makeRoom();
  const host = addSocket(h, "happy-host");
  await joinPlain(h, host, { name: "میزبان‌خانه" }); // ZWNJ باید بماند
  const guest = addSocket(h, "happy-guest");
  await joinPlain(h, guest, { name: "مهمان‌یار" });
  check("happy: Persian ZWNJ names preserved verbatim",
    host.att.name === "میزبان‌خانه" && guest.att.name === "مهمان‌یار",
    JSON.stringify([host.att.name, guest.att.name]));
  await send(h.room, guest, { type: "chat", text: "سلام! می‌خواهم بیایم 🙂" });
  const chat = got(host, "chat")[0];
  check("happy: Persian chat delivered intact",
    !!chat && chat.text === "سلام! می‌خواهم بیایم 🙂",
    JSON.stringify(chat && chat.text));
  check("happy: exactly one host, both present",
    h.room.peers().length === 2 &&
    h.room.peers().filter((p) => p.att.host).length === 1);
}
{
  // چت هم‌زمان از چند نفر: تاریخچه کامل و شناسه‌ها یکتا
  const h = makeRoom();
  const socks = [];
  for (let i = 0; i < 4; i++) {
    const ws = addSocket(h, "chat-src-" + i);
    await joinPlain(h, ws, { name: "نفر" + i });
    socks.push(ws);
  }
  await Promise.all(socks.flatMap((ws, i) =>
    [0, 1, 2, 3, 4].map((j) =>
      send(h.room, ws, { type: "chat", text: "پیام " + i + "-" + j }))));
  const history = h.store.get("chat") || [];
  check("concurrent chat: 20 entries, unique ids, none lost",
    history.length === 20 && new Set(history.map((m) => m.id)).size === 20,
    "history=" + history.length);
}
{
  // تأیید و رد هم‌زمان یک منتظر: دقیقاً یک نتیجه
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "ar-host");
  await joinSigned(h, host, hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } });
  const guest = addSocket(h, "ar-guest");
  await joinSigned(h, guest, guestDev, "مهمان");
  check("happy: private e2ee guest pending", got(guest, "pending").length === 1);
  await Promise.all([
    send(h.room, host, { type: "approve", id: guest.att.id }),
    send(h.room, host, { type: "reject", id: guest.att.id }),
  ]);
  const outcomes = got(guest, "welcome").length + got(guest, "rejected").length;
  check("concurrent approve+reject: exactly one outcome",
    outcomes === 1 && h.room.pendingList().length === 0,
    "welcome=" + got(guest, "welcome").length +
    " rejected=" + got(guest, "rejected").length);
}
{
  // شمارنده‌ی مصرف و نرخ زیر بار هم‌زمان افزایش گم نمی‌کنند (DO واقعی)
  const h = makeRoom();
  await Promise.all(Array.from({ length: 20 }, () =>
    h.room.fetch(new Request("https://internal/usage-add", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ minutes: 1 }),
    }))));
  const usageRes = await h.room.fetch(new Request("https://internal/usage-get"));
  const usage = await usageRes.json();
  check("concurrent usage-add: sum exact", usage.minutes === 20,
    "minutes=" + usage.minutes);
  const rateResults = await Promise.all(Array.from({ length: 30 }, async () => {
    const r = await h.room.fetch(new Request("https://internal/rate", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: "both-ways", limit: 10, windowMs: 60000 }),
    }));
    return (await r.json()).ok;
  }));
  check("concurrent rate: exactly limit admitted",
    rateResults.filter(Boolean).length === 10,
    "admitted=" + rateResults.filter(Boolean).length);
}
{
  // تهی/بزرگِ درست‌رفتار (کنترل مثبت)
  const h = makeRoom();
  const host = addSocket(h, "empty-host");
  await joinPlain(h, host, { name: "   " });
  check("empty name falls back to Guest", host.att.name === "Guest",
    JSON.stringify(host.att.name));
  await send(h.room, host, { type: "chat", text: "   " });
  check("empty chat dropped", got(host, "chat").length === 0);
  const big = addSocket(h, "big-src");
  await h.room.webSocketMessage(big, "x".repeat(16385));
  check("oversized WS frame closes socket", big.closed === 1009,
    "closed=" + big.closed);
  await send(h.room, host, { type: "reaction", emoji: "👍🏽" });
  check("reaction outside allowlist dropped", got(host, "reaction").length === 0);
}

// ---------- هم‌زمانی: پیام غیرقفل‌شده در برابر اخراج ----------
{
  // رسید دوره‌ی مهمان در راه است (خواندن تنظیمات معلق؛ epoch-ack برخلاف
  // e2ee-epoch زیر قفل اتاق نیست) و میزبان اخراجش می‌کند؛ رسید نباید
  // بعد از اخراج به میزبان برسد.
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "epoch-host");
  await joinSigned(h, host, hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: true } });
  const guest = addSocket(h, "epoch-guest");
  await joinSigned(h, guest, guestDev, "مهمان");
  await send(h.room, guest,
    await epochMsg(guestDev, guest.att.id, host.att.id, 1, 1));
  check("happy: signed epoch relayed to host",
    got(host, "e2ee-epoch").length === 1);
  const g = gate();
  h.getGate.settings = g;
  const ackPromise = send(h.room, guest,
    { type: "e2ee-epoch-ack", to: host.att.id, epoch: 1, seq: 1 });
  await sleep(20);
  await send(h.room, host, { type: "kick", id: guest.att.id });
  g.release();
  await ackPromise;
  check("race: epoch-ack from kicked guest is not relayed",
    got(guest, "kicked").length === 1 &&
    got(host, "e2ee-epoch-ack").length === 0,
    "relayed=" + got(host, "e2ee-epoch-ack").length);
}
{
  // state مهمان در ثبت مصرف معلق است و اخراج می‌شود؛ peer-state او نباید
  // بعد از peer-left به بقیه برسد.
  const h = makeRoom();
  const host = addSocket(h, "state-host");
  await joinPlain(h, host, { name: "میزبان" });
  const guest = addSocket(h, "state-guest");
  await joinPlain(h, guest, { name: "مهمان" });
  guest.serializeAttachment(Object.assign({}, guest.att,
    { media: true, lastAccrue: Date.now() - 60000 }));
  h.usageAddGate = gate();
  const statePromise = send(h.room, guest,
    { type: "state", state: { micOn: true, camOn: true } });
  await sleep(20);
  await send(h.room, host, { type: "kick", id: guest.att.id });
  h.usageAddGate.release();
  await statePromise;
  check("race: peer-state from kicked guest is not broadcast",
    got(host, "peer-left").length === 1 && got(host, "peer-state").length === 0,
    "peerState=" + got(host, "peer-state").length);
}
{
  // دو publish هم‌زمانِ یک slot: هر دو روی SFU ساخته می‌شوند ولی فقط یکی
  // ثبت می‌شود؛ با اخراج، track ثبت‌نشده هم باید بسته شود (یتیم نماند).
  const h = makeRoom();
  const host = addSocket(h, "pub-host");
  await joinPlain(h, host, { name: "میزبان" });
  const guest = addSocket(h, "pub-guest");
  await joinPlain(h, guest, { name: "مهمان" });
  const guestWelcome = got(guest, "welcome")[0];
  guest.serializeAttachment(Object.assign({}, guest.att,
    { sessionId: "sess-guest-1", tracks: [] }));
  const sfuGate = gate();
  const sfuCalls = [];
  let publishArrived = 0;
  await withFetch(async (url, opts) => {
    const body = opts && opts.body ? JSON.parse(opts.body) : {};
    sfuCalls.push({ url: String(url), body });
    if (String(url).includes("/tracks/new")) {
      publishArrived++;
      await sfuGate.promise;
      return Response.json({
        sessionDescription: { type: "answer", sdp: "v=0" },
        tracks: body.tracks.map((t) => ({ mid: t.mid, trackName: t.trackName })),
      });
    }
    return Response.json({ tracks: [] });
  }, async () => {
    const pub = (mid) => workerApi(h, "/api/publish",
      { room: ROOM, id: guest.att.id, sessionId: "sess-guest-1",
        sessionDescription: { type: "offer", sdp: "v=0" },
        tracks: [{ mid, slot: "audio" }] }, guestWelcome.token);
    const p1 = pub("0"), p2 = pub("1");
    await waitFor(() => publishArrived === 2);
    sfuGate.release();
    const [r1, r2] = await Promise.all([p1, p2]);
    check("concurrent same-slot publish: both SFU calls made",
      r1.status === 200 && r2.status === 200 && publishArrived === 2,
      "statuses=" + r1.status + "," + r2.status);
    // track جایگزین‌شده همان لحظه‌ی ثبت انتشار دوم بسته می‌شود (بهتر از
    // ماندن تا اخراج)؛ پس بستن‌ها از کل مسیر شمرده می‌شوند، نه فقط اخراج.
    await send(h.room, host, { type: "kick", id: guest.att.id });
  });
  const closedMids = sfuCalls
    .filter((c) => c.url.includes("/tracks/close"))
    .flatMap((c) => (c.body.tracks || []).map((t) => t.mid));
  check("concurrent same-slot publish: kick closes BOTH SFU tracks",
    closedMids.includes("0") && closedMids.includes("1"),
    "closedMids=" + JSON.stringify(closedMids) +
    " recorded=" + JSON.stringify(guest.att.tracks));
}

// ---------- برش / تهی / بزرگ / نوع ----------
{
  // رمز بلندتر از ۶۴ نویسه بریده می‌شود: رمز متفاوت با پیشوند یکسان هم وارد می‌شود.
  const h = makeRoom();
  const host = addSocket(h, "pw-host");
  const prefix = "x".repeat(64);
  await joinPlain(h, host, { name: "میزبان", roomPassword: prefix + "Alpha-1" });
  const wrong = addSocket(h, "pw-wrong");
  await joinPlain(h, wrong, { roomPassword: "y".repeat(64) + "Alpha-1" });
  check("password control: different prefix rejected",
    got(wrong, "password-wrong").length === 1);
  const collision = addSocket(h, "pw-collision");
  await joinPlain(h, collision, { roomPassword: prefix + "Bravo-2" });
  check("password truncation: suffix past 64 chars must matter",
    got(collision, "welcome").length === 0 &&
    got(collision, "password-wrong").length === 1,
    "welcome=" + got(collision, "welcome").length);
}
{
  // برش نام/چت روی خوشه‌ی گرافمی، نه وسط آن
  const h = makeRoom();
  const host = addSocket(h, "grapheme-host");
  await joinPlain(h, host, { name: "ا".repeat(22) + "👨‍👩‍👧" });
  check("name truncation does not leave dangling ZWJ",
    !host.att.name.endsWith("\u200d") && [...host.att.name].length <= 24,
    JSON.stringify(host.att.name));
  const guest = addSocket(h, "grapheme-guest");
  await joinPlain(h, guest, { name: "ب\u064e".repeat(24) }); // ۲۴ خوشه‌ی «بَ»
  check("name limit counts graphemes (24 marked letters kept)",
    [...guest.att.name].length === 48,
    "codePoints=" + [...guest.att.name].length +
    " name=" + JSON.stringify(guest.att.name));
  await send(h.room, host, { type: "chat", text: "x".repeat(498) + "👨‍👩‍👧" });
  const chat = got(host, "chat")[0];
  check("chat truncation does not leave dangling ZWJ",
    !!chat && !chat.text.endsWith("\u200d"),
    JSON.stringify(chat && chat.text.slice(-6)));
}
{
  // سوروگیت تنها و نام نامرئی نباید به بقیه برسد
  const h = makeRoom();
  const host = addSocket(h, "lone-host");
  await h.room.webSocketMessage(host, JSON.stringify(
    { type: "join", name: "a\ud83db", settings: { e2ee: false } }));
  check("lone surrogate stripped from name",
    !hasLoneSurrogate(host.att.name), JSON.stringify(host.att.name));
  await h.room.webSocketMessage(host, JSON.stringify(
    { type: "chat", text: "سلام \ud83d دنیا" }));
  const chat = got(host, "chat")[0];
  check("lone surrogate stripped from chat",
    !!chat && !hasLoneSurrogate(chat.text), JSON.stringify(chat && chat.text));
  const ghost = addSocket(h, "ghost-src");
  await joinPlain(h, ghost, { name: "\u2800\u2800\u{e0041}" }); // بریل خالی + تگ نامرئی
  check("invisible-only name falls back to Guest",
    ghost.att.name === "Guest", JSON.stringify(ghost.att.name));
}
{
  // سیل قاب خراب نباید از سقف نرخ رد شود
  const h = makeRoom();
  const ws = addSocket(h, "flood-src");
  for (let i = 0; i < 200; i++) await h.room.webSocketMessage(ws, "not-json{{{");
  for (let i = 0; i < 50; i++) {
    await h.room.webSocketMessage(ws, JSON.stringify({ type: 123 }));
  }
  check("invalid-frame flood is rate-limited (socket closed)",
    ws.closed !== null, "closed=" + ws.closed);
}
{
  // نوع اشتباه نباید اثر جانبی داشته باشد
  const h = makeRoom();
  const host = addSocket(h, "type-host");
  await joinPlain(h, host, { name: "میزبان", roomPassword: "room-pass" });
  await send(h.room, host, { type: "set-password", password: 12345 });
  const settings = await h.room.getSettings();
  check("set-password non-string does not remove password",
    settings.hasPassword === true && h.store.has("pwHash"),
    "hasPassword=" + settings.hasPassword + " pwHash=" + h.store.has("pwHash"));
  await send(h.room, host, { type: "chat", text: { nested: true } });
  check("chat non-string text dropped, not stringified",
    got(host, "chat").length === 0,
    JSON.stringify(got(host, "chat").map((m) => m.text)));
  const guest = addSocket(h, "type-guest");
  await joinPlain(h, guest, { name: { nested: true }, roomPassword: "room-pass" });
  check("join non-string name falls back to Guest",
    guest.att.name === "Guest", JSON.stringify(guest.att.name));
}
{
  // اشتراک بیش از سقف دسته: نباید بی‌صدا بریده شود
  const h = makeRoom();
  const host = addSocket(h, "sub-host");
  await joinPlain(h, host, { name: "میزبان" });
  const hostWelcome = got(host, "welcome")[0];
  host.serializeAttachment(Object.assign({}, host.att,
    { sessionId: "sess-host-1", tracks: [] }));
  const wanted = [];
  for (let i = 0; i < 6; i++) {
    const owner = addSocket(h, "sub-owner-" + i);
    await joinPlain(h, owner, { name: "نفر" + i });
    owner.serializeAttachment(Object.assign({}, owner.att, {
      sessionId: "sess-owner-" + i,
      tracks: ["audio", "video", "screen"].map((slot, j) =>
        ({ slot, mid: String(j) })),
    }));
    for (const slot of ["audio", "video", "screen"]) {
      wanted.push({ sessionId: "sess-owner-" + i,
        trackName: owner.att.id + "-" + slot });
    }
  }
  const ask = wanted.slice(0, 17);
  const res = await withFetch(async (url, opts) => {
    const body = JSON.parse(opts.body);
    return Response.json({ tracks: body.tracks.map((t, i) =>
      ({ mid: String(i), trackName: t.trackName })) });
  }, () => workerApi(h, "/api/subscribe",
    { room: ROOM, id: host.att.id, sessionId: "sess-host-1", tracks: ask },
    hostWelcome.token));
  const data = await res.json();
  check("subscribe batch over cap is not silently truncated",
    res.status >= 400 || (Array.isArray(data.tracks) && data.tracks.length === 17),
    "status=" + res.status + " returnedTracks=" +
    (Array.isArray(data.tracks) ? data.tracks.length : "none") +
    " deduped=" + data.deduped);
}

// ---------- وضعیت کهنه / خراب ----------
{
  // تاریخچه‌ی چت خراب (قالب کهنه/نیمه‌نوشته) نباید اتاق را برای همیشه بشکند
  const h = makeRoom();
  h.store.set("chat", { corrupt: true });
  const host = addSocket(h, "corrupt-host");
  await joinPlain(h, host, { name: "میزبان" });
  const welcome = got(host, "welcome")[0];
  check("corrupt chat history: welcome history is an array",
    !!welcome && Array.isArray(welcome.history),
    "history=" + JSON.stringify(welcome && welcome.history));
  let threw = false;
  try { await send(h.room, host, { type: "chat", text: "سلام" }); }
  catch (e) { threw = true; }
  check("corrupt chat history: chat still works",
    !threw && got(host, "chat").length === 1, "threw=" + threw);
}
{
  // توکن ورود منقضی: چت/حضور نباید بی‌نهایت ادامه پیدا کند
  const h = makeRoom();
  const host = addSocket(h, "exp-host");
  await joinPlain(h, host, { name: "میزبان" });
  const guest = addSocket(h, "exp-guest");
  await joinPlain(h, guest, { name: "مهمان" });
  guest.serializeAttachment(Object.assign({}, guest.att,
    { tokenExp: Date.now() - 1000, media: true, lastAccrue: Date.now() }));
  await send(h.room, guest, { type: "chat", text: "هنوز اینجام" });
  check("expired join token: chat not broadcast",
    got(host, "chat").length === 0,
    "chats=" + got(host, "chat").length + " guestClosed=" + guest.closed);
}

// ---------- شکست جزئی ----------
{
  // پاسخ موفق ولی ناقص SFU در publish نباید track خیالی ثبت کند
  const h = makeRoom();
  const host = addSocket(h, "sfu-host");
  await joinPlain(h, host, { name: "میزبان" });
  const welcome = got(host, "welcome")[0];
  host.serializeAttachment(Object.assign({}, host.att,
    { sessionId: "sess-host-9", tracks: [] }));
  const res = await withFetch(async () => Response.json({}),
    () => workerApi(h, "/api/publish",
      { room: ROOM, id: host.att.id, sessionId: "sess-host-9",
        sessionDescription: { type: "offer", sdp: "v=0" },
        tracks: [{ mid: "0", slot: "audio" }] }, welcome.token));
  check("publish malformed SFU success: no phantom track recorded",
    (host.att.tracks || []).length === 0 && !host.att.media,
    "status=" + res.status + " tracks=" + JSON.stringify(host.att.tracks) +
    " media=" + host.att.media);
}
{
  // شکست نوشتن ذخیره‌سازی وسط تأیید: مهمان نباید حاضرِ بی‌welcome بماند
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "fail-approve-host");
  await joinSigned(h, host, hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } });
  const guest = addSocket(h, "fail-approve-guest");
  await joinSigned(h, guest, guestDev, "مهمان");
  h.failPut.approvedPubs = 1;
  let threw = false;
  try { await send(h.room, host, { type: "approve", id: guest.att.id }); }
  catch (e) { threw = true; }
  check("storage failure mid-approve: guest welcomed or still pending",
    got(guest, "welcome").length === 1 || guest.att.pending === true,
    "threw=" + threw + " welcome=" + got(guest, "welcome").length +
    " pending=" + guest.att.pending + " peers=" + h.room.peers().length);
}
{
  // شکست نوشتن ممنوعیت وسط اخراج: اخراج‌شده باید پیام/بستن بگیرد و برنگردد
  const h = makeRoom();
  const host = addSocket(h, "fail-kick-host");
  await joinPlain(h, host, { name: "میزبان" });
  const guest = addSocket(h, "fail-kick-guest");
  await joinPlain(h, guest, { name: "مهمان" });
  h.failPut.banned = 1;
  let threw = false;
  try { await send(h.room, host, { type: "kick", id: guest.att.id }); }
  catch (e) { threw = true; }
  const back = addSocket(h, "fail-kick-guest");
  await joinPlain(h, back, { name: "مهمان" });
  check("storage failure mid-kick: kicked notified/closed and cannot return",
    got(guest, "kicked").length === 1 && guest.closed !== null &&
    got(back, "welcome").length === 0,
    "threw=" + threw + " kickedMsg=" + got(guest, "kicked").length +
    " closed=" + guest.closed + " backWelcome=" + got(back, "welcome").length);
}
{
  // شکست پاک‌سازی وسط حذف اتاق: حاضرها باید room-deleted/بستن بگیرند
  const h = makeRoom();
  const host = addSocket(h, "fail-del-host");
  await joinPlain(h, host, { name: "میزبان" });
  h.failDelete.settings = 1;
  let threw = false;
  try { await send(h.room, host, { type: "delete-room" }); }
  catch (e) { threw = true; }
  check("storage failure mid-delete: peers notified and closed",
    got(host, "room-deleted").length === 1 && host.closed !== null,
    "threw=" + threw + " deletedMsg=" + got(host, "room-deleted").length +
    " closed=" + host.closed + " tombstone=" + h.store.has("tombstone"));
}
{
  // شکست ذخیره‌ی تنظیمات هنگام حذف رمز: hasPassword و pwHash ناسازگار نمانند
  const h = makeRoom();
  const host = addSocket(h, "fail-pw-host");
  await joinPlain(h, host, { name: "میزبان", roomPassword: "room-pass" });
  h.failPut.settings = 1;
  let threw = false;
  try { await send(h.room, host, { type: "set-password", password: "" }); }
  catch (e) { threw = true; }
  const settings = h.store.get("settings") || {};
  check("storage failure removing password: settings/hash consistent",
    !!settings.hasPassword === h.store.has("pwHash"),
    "threw=" + threw + " hasPassword=" + settings.hasPassword +
    " pwHash=" + h.store.has("pwHash"));
}
{
  // شکست شمارنده‌ی مصرف نباید زمان رسانه‌ی سپری‌شده را پاک کند
  const h = makeRoom();
  const host = addSocket(h, "accrue-host");
  await joinPlain(h, host, { name: "میزبان" });
  host.serializeAttachment(Object.assign({}, host.att,
    { media: true, lastAccrue: Date.now() - 10 * 60000 }));
  h.usageAddFail = 1;
  await send(h.room, host, { type: "chat", text: "سلام" });
  await h.room.alarm();
  const total = h.usageAdds.reduce((a, b) => a + b, 0);
  check("usage counter failure does not erase elapsed media time",
    total >= 9.9, "accrued=" + total.toFixed(3) + "min expected~10");
}
{
  // alarm دیررس با ۸ حاضر: مجموع مصرف نباید با سقف هر افزودن بریده شود
  const usageH = makeRoom();
  const h = makeRoom();
  h.usageRoom = usageH.room;
  const socks = [];
  for (let i = 0; i < 8; i++) {
    const ws = addSocket(h, "alarm-src-" + i);
    await joinPlain(h, ws, { name: "نفر" + i });
    ws.serializeAttachment(Object.assign({}, ws.att,
      { media: true, lastAccrue: Date.now() - 2 * 60 * 60000 }));
    socks.push(ws);
  }
  await h.room.alarm();
  const usageRes = await usageH.room.fetch(
    new Request("https://internal/usage-get"));
  const usage = await usageRes.json();
  check("delayed alarm: 8 peers x 2h usage fully accrued",
    usage.minutes >= 959, "minutes=" + usage.minutes + " expected~960");
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

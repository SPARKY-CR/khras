// تست رگرسیون ممیزی خراس: هم‌زمانی ورود، رمز، تأیید، اخراج/بازگشت،
// بازنشانی اتاق خالی، هشدار زمان‌بندی، محدودیت نرخ، شمارنده‌ها و کلاینت.
// اجرا آفلاین: node test/audit.mjs
import fs from "node:fs";
import worker, { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");

let usageMinutesVal = 0;
const roomsByName = new Map();
function makeEnv(extra = {}) {
  return Object.assign({
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: {
      idFromName: (n) => n,
      get: (name) => ({
        fetch: async (url, opts) => {
          const u = new URL(url);
          if (u.pathname === "/usage-get") return Response.json({ minutes: usageMinutesVal });
          if (u.pathname === "/usage-add") return Response.json({ ok: true });
          if (u.pathname === "/rate") return Response.json({ ok: true });
          const room = roomsByName.get(name);
          if (room) return room.fetch(new Request(url, opts));
          return Response.json({ ok: false }, { status: 404 });
        },
      }),
    },
  }, extra);
}

let sockSeq = 0;
function makeRoom(envExtra = {}) {
  const store = new Map();
  const sockets = [];
  const alarms = [];
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
      deleteAll: async () => { store.clear(); },
      list: async ({ prefix } = {}) => new Map(
        [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix))),
      getAlarm: async () => alarms.length ? alarms[alarms.length - 1] : null,
      setAlarm: async (t) => { alarms.push(t); },
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => { sockets.push(ws); },
  };
  const room = new CallRoom(ctx, makeEnv(envExtra));
  return { room, store, sockets, alarms };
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
    id: "peer-" + (++sockSeq) + "-" + Math.random().toString(36).slice(2, 8),
    src: srcHash, name: null, token: null, tokenExp: 0, sessionId: null, tracks: [],
    host: false, handUp: false, state: {}, joinedAt: 0, lastAccrue: 0,
    iceCount: 0, sessionCount: 0, subCount: 0, chatTimes: [], reactTimes: [],
    handTimes: [], stateTimes: [], pingTimes: [], hostTimes: [],
    deadline: Date.now() + 15000, room: "AUDITROOM1",
  });
  h.sockets.push(ws);
  return ws;
}
const send = async (room, ws, msg) => {
  if (msg.type === "settings" && ws.att && ws.att.e2eePub && ws.att.identityPub &&
      msg.settings && (typeof msg.settings.e2ee === "boolean" ||
        typeof msg.settings.publicRoom === "boolean") && !msg.settingsSig) {
    const before = await room.getSettings();
    const e2ee = typeof msg.settings.e2ee === "boolean" ? msg.settings.e2ee : before.e2ee;
    const publicRoom = typeof msg.settings.publicRoom === "boolean"
      ? msg.settings.publicRoom : before.publicRoom;
    const id = await identityFor(ws.att.e2eePub);
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
    const ts = Date.now();
    const payload = "khras-settings-v1\nAUDITROOM1\n" + (e2ee ? "1" : "0") +
      "\n" + (publicRoom ? "1" : "0") + "\n" + nonce + "\n" + ts;
    msg = Object.assign({}, msg, { settingsNonce: nonce, settingsTs: ts,
      settingsSig: b64u(new Uint8Array(await crypto.subtle.sign(
        { name: "ECDSA", hash: "SHA-256" }, id.privateKey,
        new TextEncoder().encode(payload)))) });
  }
  return room.webSocketMessage(ws, JSON.stringify(msg));
};
// هویت امضاشده برای تست‌ها: هر کلید ECDH جعلی یک هویت ECDSA واقعی دارد و
// ورودش را مثل کلاینت واقعی امضا می‌کند؛ همان کلید دوباره همان هویت را دارد.
const identityByPub = new Map();
const b64u = (bytes) => Buffer.from(bytes).toString("base64url");
async function identityFor(pubJwk) {
  const key = pubJwk.x + "." + pubJwk.y;
  if (!identityByPub.has(key)) {
    identityByPub.set(key, (async () => {
      const pair = await crypto.subtle.generateKey(
        { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
      const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
      return { privateKey: pair.privateKey,
               pubJwk: { kty: "EC", crv: "P-256", x: jwk.x, y: jwk.y } };
    })());
  }
  return identityByPub.get(key);
}
async function signJoin(m) {
  if (m.e2eeCapable && m.e2eePub && m.e2eePub.x && m.e2eePub.x.length === 43 &&
      !m.identityPub) {
    const id = await identityFor(m.e2eePub);
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
    const ts = Date.now();
    const payload = "khras-join-v1\nAUDITROOM1\n" + m.name + "\n" +
      m.e2eePub.x + "." + m.e2eePub.y + "\n" + nonce + "\n" + ts;
    m.identityPub = id.pubJwk;
    m.identityNonce = nonce;
    m.identityTs = ts;
    m.identitySig = b64u(new Uint8Array(await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" }, id.privateKey,
      new TextEncoder().encode(payload))));
  }
  return m;
}
async function epochMsg(fromWs, to, epoch, seq) {
  const iv = "AAAAAAAAAAAAAAAA", ct = "A".repeat(64);
  const id = await identityFor(fromWs.att.e2eePub);
  const payload = "khras-epoch-v1\nAUDITROOM1\n" + fromWs.att.id + "\n" + to +
    "\n" + (epoch >>> 0) + "\n" + seq + "\n" + iv + "\n" + ct;
  const sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, id.privateKey,
    new TextEncoder().encode(payload))));
  return { type: "e2ee-epoch", to, epoch, seq, iv, ct, sig };
}
// پیش‌فرض محصول رمزنگاری روشن است؛ تست‌های قدیمی که اتاق باز می‌خواهند
// صریح خاموشش می‌کنند تا قصدشان روشن بماند. تست پیش‌فرض جدا پایین هست.
const join = async (room, ws, msg = {}) => {
  const m = Object.assign({ type: "join", name: "مهمان" }, msg);
  m.settings = Object.assign({ e2ee: false }, m.settings || {});
  return send(room, ws, await signJoin(m));
};
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);
const pub = (x) => {
  const coord = (v) => (v + "A".repeat(43)).slice(0, 43);
  return { kty: "EC", crv: "P-256", x: coord(x), y: coord(x + "y") };
};
const pubKeyOf = (x) => pub(x).x + "." + pub(x).y;

// (1) ورود هم‌زمان: دقیقاً یک میزبان و سقف نفرات
{
  const h = makeRoom();
  const socks = [0, 1, 2, 3].map(() => addSocket(h));
  await Promise.all(socks.map((ws, i) =>
    join(h.room, ws, { name: "نفر" + i, settings: { maxPeers: 2 } })));
  const welcomes = socks.flatMap((ws) => got(ws, "welcome"));
  check("concurrent joins: exactly one host", welcomes.filter((w) => w.host).length === 1);
  check("concurrent joins: peers <= maxPeers", h.room.peers().length === 2);
  check("concurrent joins: overflow gets full",
    socks.filter((ws) => got(ws, "full").length).length === 2);
  check("unjoined slot reserved before ipHash await",
    src.indexOf("this._unjoinedReserved += 1") < src.indexOf("const src = await ipHash(request)"));
  check("final recheck has no await before serialize (source marker)",
    src.includes("بازبینی نهایی + ثبت: از اینجا تا serialize هیچ await نیست"));
}

// (14) نام: bidi/کنترلی حذف می‌شود (سرور)
{
  const h = makeRoom();
  const ws = addSocket(h);
  await join(h.room, ws, { name: "A\u202eB\u0007C\u2066" });
  check("server strips bidi/control from name", ws.att.name === "ABC");
}

// (2) رمز: رزرو پیش از بررسی، سقف هم‌زمان، پس‌دادن با موفقیت، بسته‌ماندن، حداقل طول
{
  const h = makeRoom({ PW_MAX_PER_SOURCE: "3", PW_MAX_PER_ROOM: "30" });
  const host = addSocket(h, "host-src");
  await join(h.room, host, { name: "میزبان", roomPassword: "room-pass" });
  const guesses = [0, 1, 2, 3, 4, 5].map(() => addSocket(h, "attacker-src"));
  await Promise.all(guesses.map((ws, i) => join(h.room, ws, { roomPassword: "guess-" + i })));
  check("password reserve: only limit guesses checked",
    guesses.filter((ws) => got(ws, "password-wrong").length).length === 3);
  check("password reserve: excess blocked without check",
    guesses.filter((ws) => got(ws, "password-rate").length).length === 3);
  const legit = addSocket(h, "legit-src");
  await join(h.room, legit, { roomPassword: "wrong-1" });
  const legit2 = addSocket(h, "legit-src");
  await join(h.room, legit2, { roomPassword: "room-pass" });
  check("correct password joins after typo", got(legit2, "welcome").length === 1);
  const rec = h.store.get("pwAttempts");
  check("success refunds/clears source attempts", !(rec.bySource || {})["legit-src"]);
}
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const settings = h.store.get("settings"); settings.hasPassword = true;
  h.store.set("settings", settings); h.store.delete("pwHash");
  const guest = addSocket(h);
  await join(h.room, guest, { roomPassword: "anything" });
  check("hasPassword without pwHash fails closed",
    got(guest, "welcome").length === 0 && got(guest, "password-wrong").length === 1);
  await send(h.room, host, { type: "set-password", password: "abc" });
  check("set-password under 4 rejected", got(host, "password-too-short").length === 1);
  const h2 = makeRoom();
  const creator = addSocket(h2);
  await join(h2.room, creator, { roomPassword: "abc" });
  check("creator password under 4 rejected",
    got(creator, "password-too-short").length === 1 && h2.room.peers().length === 0);
}

// (3)+(4)+(17) تأیید، توکن بازگشت، اخراج و ممنوعیت، برگشت به باز
{
  const h = makeRoom();
  const host = addSocket(h, "host-src");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("hostx"), e2eeCapable: true });
  const guest = addSocket(h, "guest-src");
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("guestx"), e2eeCapable: true });
  check("private e2ee guest waits pending", got(guest, "pending").length === 1);
  check("host welcome carries approval queue",
    Array.isArray(got(host, "welcome")[0].queue));
  await send(h.room, host, { type: "ping" });
  check("host sync repeats pending queue if join-queue was missed",
    got(host, "sync").at(-1).queue?.length === 1 &&
    got(host, "sync").at(-1).queue[0].id === guest.att.id);
  check("client renders approval queue from welcome and sync",
    src.includes("if (Array.isArray(msg.queue)) renderApproveQueue(msg.queue);") &&
    src.includes("else renderApproveQueue(approveQueue);"));
  // قفل هنگام تأیید
  await send(h.room, host, { type: "lock", locked: true });
  await send(h.room, host, { type: "approve", id: guest.att.id });
  check("approve rechecks locked", got(host, "approve-blocked").some((m) => m.reason === "locked")
    && h.room.pendingList().length === 1);
  await send(h.room, host, { type: "lock", locked: false });
  await send(h.room, host, { type: "approve", id: guest.att.id });
  const welcome = got(guest, "welcome")[0];
  check("approve issues resume token", !!welcome && typeof welcome.resumeToken === "string"
    && welcome.resumeToken.length >= 32);
  check("server stores only resume hash",
    !JSON.stringify([...h.store.values()]).includes(welcome.resumeToken));
  // برگشت به باز وسط تماس رد می‌شود
  await send(h.room, guest, { type: "e2ee-plain" });
  check("plain flip after approval rejected",
    got(guest, "plain-rejected").length === 1 && !guest.att.e2eePlain);
  // بازگشت بدون توکن -> صف؛ با توکن -> مستقیم
  await h.room.webSocketClose(guest);
  const noToken = addSocket(h, "guest-src-2");
  await join(h.room, noToken, { name: "مهمان", e2eePub: pub("guestx"), e2eeCapable: true });
  check("approved pub without resume token goes pending", got(noToken, "pending").length === 1);
  await h.room.webSocketClose(noToken);
  const withToken = addSocket(h, "guest-src-2");
  await join(h.room, withToken, { name: "مهمان", e2eePub: pub("guestx"),
    e2eeCapable: true, resumeToken: welcome.resumeToken });
  check("approved pub with resume token rejoins directly",
    got(withToken, "welcome").length === 1);
  // اخراج: لغو تأیید + ممنوعیت کلید و منبع
  await send(h.room, host, { type: "kick", id: withToken.att.id });
  check("kick revokes approved pub",
    !(h.store.get("approvedPubs") || []).includes(pubKeyOf("guestx")));
  await h.room.webSocketClose(withToken);
  const bannedPub = addSocket(h, "other-src");
  await join(h.room, bannedPub, { e2eePub: pub("guestx"), e2eeCapable: true,
    resumeToken: welcome.resumeToken });
  check("kicked pub banned even with old token", got(bannedPub, "banned").length === 1);
  const bannedSrc = addSocket(h, "guest-src-2");
  await join(h.room, bannedSrc, { e2eePub: pub("newx"), e2eeCapable: true });
  check("shared source not banned when pubkey exists (family IP)",
    got(bannedSrc, "banned").length === 0 && got(bannedSrc, "pending").length === 1);
}
// تأیید: ظرفیت و مهلت و سقف مصرف
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false, maxPeers: 2 },
    e2eePub: pub("hx"), e2eeCapable: true });
  const g1 = addSocket(h);
  await join(h.room, g1, { e2eePub: pub("g1x"), e2eeCapable: true });
  await send(h.room, host, { type: "approve", id: g1.att.id });
  const g2 = addSocket(h);
  // اتاق پر است (۲/۲)؛ برای رسیدن به صف، موقتاً سقف را بالا می‌بریم و برمی‌گردانیم
  await send(h.room, host, { type: "settings", settings: { maxPeers: 8 } });
  await join(h.room, g2, { e2eePub: pub("g2x"), e2eeCapable: true });
  await send(h.room, host, { type: "settings", settings: { maxPeers: 2 } });
  await send(h.room, host, { type: "approve", id: g2.att.id });
  check("approve rechecks maxPeers",
    got(host, "approve-blocked").some((m) => m.reason === "full"));
  await send(h.room, host, { type: "settings", settings: { maxPeers: 8 } });
  usageMinutesVal = 999999;
  await send(h.room, host, { type: "approve", id: g2.att.id });
  check("approve rechecks usage cap",
    got(host, "approve-blocked").some((m) => m.reason === "usage-cap"));
  usageMinutesVal = 0;
  const att = g2.deserializeAttachment(); att.deadline = Date.now() - 1;
  g2.serializeAttachment(att);
  await send(h.room, host, { type: "approve", id: g2.att.id });
  check("approve rechecks deadline", got(g2, "approval-timeout").length === 1);
}
// (3) منتظر با رفتن میزبان تنها، میزبان نمی‌شود + (5) بازنشانی کامل
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("hx2"), e2eeCapable: true, roomPassword: "room-pass" });
  const guest = addSocket(h);
  await join(h.room, guest, { roomPassword: "room-pass", e2eePub: pub("gx2"), e2eeCapable: true });
  check("guest pending before host leaves", got(guest, "pending").length === 1);
  h.store.set("chat", [{ text: "x" }]);
  await h.room.webSocketClose(host);
  check("pending closed with host-left, not promoted",
    got(guest, "host-left").length === 1 && h.room.peers().length === 0);
  check("empty room keeps protections during TTL",
    h.store.has("emptySince") && h.store.has("settings"));
}

// ورود عمومی توکن بازگشت/تأیید ضمنی نمی‌گیرد
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("phx"), e2eeCapable: true });
  const guest = addSocket(h);
  await join(h.room, guest, { e2eePub: pub("pgx"), e2eeCapable: true });
  check("public e2ee guest joins directly without resume token",
    got(guest, "welcome").length === 1 && !got(guest, "welcome")[0].resumeToken
    && !(h.store.get("approvedPubs") || []).includes(pubKeyOf("pgx")));
}

// (6) نزدیک‌ترین مهلت هشدار
{
  const h = makeRoom();
  const a = addSocket(h);
  const attA = a.deserializeAttachment(); attA.deadline = Date.now() + 5000;
  a.serializeAttachment(attA);
  const b = addSocket(h);
  const attB = b.deserializeAttachment();
  Object.assign(attB, { name: "منتظر", pending: true, deadline: Date.now() + 60000 });
  b.serializeAttachment(attB);
  const next = await h.room.earliestDeadline();
  check("alarm helper picks earliest deadline", Math.abs(next - attA.deadline) < 5);
  await h.room.scheduleAlarm();
  check("scheduleAlarm uses earliest + buffer",
    Math.abs(h.alarms[h.alarms.length - 1] - (attA.deadline + 500)) < 5);
  const attA2 = a.deserializeAttachment(); attA2.deadline = Date.now() - 1;
  a.serializeAttachment(attA2);
  await h.room.alarm();
  check("alarm closes expired unjoined and hostless pending",
    a.closed === 1013 && b.closed === 1013 &&
    got(b, "host-left").length === 1);
}

// (7) محدودیت نرخ پیام‌ها و JSON تهی
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  for (let i = 0; i < 35; i++) await send(h.room, guest, { type: "hand", up: i % 2 === 0 });
  check("hand rate limited", got(host, "hand").length === 30);
  for (let i = 0; i < 130; i++) await send(h.room, guest, { type: "state", state: { micOn: true } });
  check("state rate limited", got(host, "peer-state").length === 120);
  for (let i = 0; i < 25; i++) await send(h.room, guest, { type: "ping" });
  check("ping rate limited", got(guest, "sync").length === 20);
  const before = got(guest, "room-settings").length;
  for (let i = 0; i < 130; i++) {
    await send(h.room, host, { type: "settings", settings: { chatOn: i % 2 === 0 } });
  }
  check("host actions rate limited", got(guest, "room-settings").length - before === 120);
  let threw = false;
  try {
    await h.room.webSocketMessage(guest, "null");
    await h.room.webSocketMessage(guest, "[]");
    await h.room.webSocketMessage(guest, "42");
    await h.room.webSocketMessage(guest, "{bad");
  } catch (e) { threw = true; }
  check("null/non-object WS JSON guarded", !threw);
}
// (7) Origin و سقف بدنه در API
{
  const env = makeEnv();
  const badOrigin = await worker.fetch(new Request("https://khras.example/api/ice", {
    method: "POST", headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
    body: "{}",
  }), env);
  check("API origin mismatch rejected", badOrigin.status === 403);
  const nullBody = await worker.fetch(new Request("https://khras.example/api/ice", {
    method: "POST", headers: { Origin: "https://khras.example", "Content-Type": "application/json" },
    body: "null",
  }), env);
  check("API null JSON rejected", nullBody.status === 400);
  const bigBody = await worker.fetch(new Request("https://khras.example/api/ice", {
    method: "POST", headers: { Origin: "https://khras.example", "Content-Type": "application/json" },
    body: JSON.stringify({ pad: "x".repeat(140000) }),
  }), env);
  check("API body size capped", bigBody.status === 413);
  const wsBadOrigin = await worker.fetch(new Request("https://khras.example/ws/ABCDEFGHIJ", {
    headers: { Origin: "https://evil.example", Upgrade: "websocket" },
  }), env);
  check("WS origin mismatch rejected", wsBadOrigin.status === 403);
}

// (8) شمارنده‌ها: پس‌دادن با شکست SFU و خطای هر track
{
  const h = makeRoom();
  roomsByName.set("AUDITROOM1", h.room);
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  const hostWelcome = got(host, "welcome")[0];
  const env = makeEnv();
  const realFetch = globalThis.fetch;
  let sfuMode = "fail";
  globalThis.fetch = async (url) => {
    if (String(url).includes("rtc.live.cloudflare.com")) {
      if (sfuMode === "fail") return Response.json({ error: "sfu" }, { status: 500 });
      if (sfuMode === "track-error") {
        return Response.json({ sessionDescription: { type: "answer", sdp: "x" },
          tracks: [{ trackName: hostWelcome.id + "-audio", errorCode: 123 }] });
      }
      return Response.json({ tracks: [{ mid: "0", errorCode: 456 }] });
    }
    return realFetch(url);
  };
  try {
    const api = (path, body) => worker.fetch(new Request("https://khras.example" + path, {
      method: "POST",
      headers: { Origin: "https://khras.example", "Content-Type": "application/json",
        Authorization: "Bearer " + hostWelcome.token },
      body: JSON.stringify(Object.assign({ room: "AUDITROOM1", id: hostWelcome.id }, body)),
    }), env);
    const sessionRes = await api("/api/session", {});
    check("session upstream failure surfaces as 502 (not worker 500)", sessionRes.status === 502);
    check("session counter refunded on upstream failure", (host.att.sessionCount || 0) === 0);
    // آماده‌سازی session/track برای publish و subscribe
    const hostAtt = host.deserializeAttachment();
    Object.assign(hostAtt, { sessionId: "hostsession1", tracks: [] });
    host.serializeAttachment(hostAtt);
    const guestAtt = guest.deserializeAttachment();
    Object.assign(guestAtt, { sessionId: "guestsession1",
      tracks: [{ trackName: guestAtt.id + "-audio", kind: "audio", slot: "audio" }] });
    guest.serializeAttachment(guestAtt);
    sfuMode = "track-error";
    await api("/api/publish", { sessionId: "hostsession1",
      sessionDescription: { type: "offer", sdp: "v=0" },
      tracks: [{ mid: "0", slot: "audio" }] });
    check("publish per-track errorCode not recorded", (host.att.tracks || []).length === 0);
    sfuMode = "sub-error";
    await api("/api/subscribe", { sessionId: "hostsession1",
      tracks: [{ sessionId: "guestsession1", trackName: guestAtt.id + "-audio" }] });
    check("subscribe counter refunded on per-track error", (host.att.subCount || 0) === 0);
  } finally {
    globalThis.fetch = realFetch;
    roomsByName.delete("AUDITROOM1");
  }
  check("sfuCall has timeout + try/catch (source)",
    src.includes("AbortController") && src.includes("sfu-unreachable"));
}

// (9)+(10) آشتی میزبان در ping و بستن یک‌باره
{
  const h = makeRoom();
  const a = addSocket(h);
  await join(h.room, a, { name: "الف" });
  const b = addSocket(h);
  await join(h.room, b, { name: "ب" });
  for (const ws of [a, b]) {
    const att = ws.deserializeAttachment(); att.host = false; ws.serializeAttachment(att);
  }
  h.store.set("hostId", "stale-id");
  await send(h.room, b, { type: "ping" });
  const hosts = h.room.peers().filter((p) => p.att.host);
  check("ping reconciles exactly one host (oldest)",
    hosts.length === 1 && hosts[0].att.id === a.att.id);
  const leftBefore = got(a, "peer-left").length;
  await h.room.webSocketClose(b);
  await h.room.webSocketError(b);
  await h.room.webSocketClose(b);
  check("close idempotent: one peer-left", got(a, "peer-left").length - leftBefore === 1);
}

// (11)-(16) کلاینت (بررسی منبع؛ رفتار مرورگری در تست واحد قابل اجرا نیست)
check("client private key non-extractable",
  src.includes('{ name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"])'));
check("client attachTransform fail-closed",
  src.includes("function failClosed()") && src.includes("senderOrReceiver.replaceTrack(null)"));
check("client identity failure goes to plain warning",
  src.includes("e2eeSupported = false;") && src.includes("no-identity"));
check("client wrapKeyFor per-recipient try/catch",
  src.includes("خرابی یک گیرنده، بقیه را از کلید دوره محروم نمی‌کند"));
check("client epoch seq monotonic + replay reject",
  src.includes("var seq = epochSeqOut + 1;") && src.includes("epochSeqOut = seq;") &&
  src.includes("msg.seq <= (epochSeqIn[msg.from] || 0)"));
check("client join button disabled first",
  src.indexOf('$("joinBtn").disabled = true;') <
  src.indexOf('myName = cleanName($("name").value)'));
check("client execCommand false handled",
  (src.match(/copied = document\.execCommand\("copy"\)/g) || []).length === 2);
check("client name bidi strip", src.includes("function cleanName(raw)"));
check("SW network-first shell with cache fallback",
  src.includes('e.request.mode === "navigate"') && src.includes('caches.match("/")'));
check("audio-only disables remote screen video too",
  src.includes("entry.screenStream.getVideoTracks()"));
check("client stores resume token per room with expiry in localStorage",
  src.includes('localStorage.setItem("khras-resume:" + room, JSON.stringify(') &&
  src.includes("exp: Date.now() + 55 * 60 * 1000"));

// نشان مصرف: فقط میزبان می‌بیند (welcome و sync و انتقال میزبانی)
{
  usageMinutesVal = 2040; // ۱۲٪ از سقف، حدود ۹۲ گیگ
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const hw = got(host, "welcome")[0];
  check("usage in host welcome (minutes/gb/percent)",
    !!hw.usage && hw.usage.minutes === 2040 && hw.usage.capMinutes === 17000
    && Math.abs(hw.usage.estGb - 91.8) < 0.01 && hw.usage.capGb === 765
    && hw.usage.percent === 12);
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  check("usage hidden from non-host welcome", got(guest, "welcome")[0].usage === null);
  await send(h.room, guest, { type: "ping" });
  const gSync = got(guest, "sync").at(-1);
  check("usage hidden from non-host sync", !!gSync && gSync.usage === null);
  usageMinutesVal = 2210;
  await send(h.room, host, { type: "ping" });
  const hSync = got(host, "sync").at(-1);
  check("usage updates for host on ping sync",
    !!hSync && !!hSync.usage && hSync.usage.minutes === 2210);
  await send(h.room, host, { type: "transfer-host", id: guest.att.id });
  check("usage sent to new host on transfer",
    got(guest, "usage").length === 1 && got(guest, "usage")[0].usage.minutes === 2210);
  check("usage not broadcast to ex-host", got(host, "usage").length === 0);
  usageMinutesVal = 0;
  check("client usage badge host-only render",
    src.includes('id="usageBadge"') && src.includes("isHost && usageInfo"));
  check("host can hide usage badge, persisted locally",
    src.includes('localStorage.getItem("khras-usage-hidden")')
    && src.includes('localStorage.setItem("khras-usage-hidden"')
    && src.includes("!usageHidden && document.body.classList")
    && src.includes("hideBtn.onclick"));
  check("usage badge restored from More menu, host-only",
    src.includes('id="usageToggleBtn"') && src.includes("ub.hidden = !isHost")
    && src.includes('$("usageToggleBtn").onclick'));
}

// صفحه‌ی سرو‌شده نباید بایت NUL داشته باشد (مرورگر آن را U+FFFD می‌کند و
// regex نام در کلاینت SyntaxError می‌دهد و کل اسکریپت صفحه می‌میرد)
{
  const res = await worker.fetch(new Request("https://x/"), makeEnv(), {});
  const page = await res.text();
  const appRes = await worker.fetch(new Request("https://x/app.js"), makeEnv(), {});
  const appJs = await appRes.text();
  check("served page has no NUL byte", !page.includes("\u0000"));
  check("client cleanName regex keeps \\u escapes in served app.js",
    appJs.includes("[\\u0000-\\u001f"));
  check("CSP has no unsafe-inline and page loads external app/css",
    !res.headers.get("content-security-policy").includes("unsafe-inline") &&
    page.includes('<script src="/app.js"></script>') &&
    page.includes('<link rel="stylesheet" href="/app.css">'));
}


// --- رگرسیون‌های ممیزی هسته (اخراج، سقف مصرف، اشتراک، نرخ، صف، دوره) ---
{
  // (1) اخراج: توکن همان لحظه باطل، پیام بعدی نادیده، بستن track روی SFU
  const h = makeRoom();
  const host = addSocket(h, "kick-host");
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h, "kick-guest");
  await join(h.room, guest, { name: "مهمان" });
  const gAtt = guest.deserializeAttachment();
  Object.assign(gAtt, { sessionId: "guestsess1",
    tracks: [{ trackName: gAtt.id + "-audio", kind: "audio", slot: "audio", mid: "0" }] });
  guest.serializeAttachment(gAtt);
  const realFetch = globalThis.fetch;
  const sfuCalls = [];
  globalThis.fetch = async (url, opts) => {
    sfuCalls.push({ url: String(url), body: opts && opts.body });
    return Response.json({ tracks: [] });
  };
  try {
    await send(h.room, host, { type: "kick", id: guest.att.id });
  } finally { globalThis.fetch = realFetch; }
  check("kick invalidates token immediately", guest.att.token === null && guest.att.tokenExp === 0);
  check("kick best-effort SFU tracks/close force",
    sfuCalls.some((c) => c.url.includes("/sessions/guestsess1/tracks/close")
      && JSON.parse(c.body).force === true
      && JSON.parse(c.body).tracks[0].mid === "0"));
  const chatsBefore = got(host, "chat").length;
  await send(h.room, guest, { type: "chat", text: "سلام" });
  check("closed-handled socket messages ignored", got(host, "chat").length === chatsBefore);
}
{
  // (2) سقف مصرف وسط تماس با ping و در APIها
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  usageMinutesVal = 999999;
  await send(h.room, host, { type: "ping" });
  check("usage cap on ping notifies and closes peers",
    got(host, "usage-cap").length === 1 && got(guest, "usage-cap").length === 1
    && host.closed === 1013 && guest.closed === 1013);
  const env = makeEnv();
  for (const path of ["/api/ice", "/api/publish", "/api/subscribe", "/api/renegotiate"]) {
    const res = await worker.fetch(new Request("https://khras.example" + path, {
      method: "POST",
      headers: { Origin: "https://khras.example", "Content-Type": "application/json",
        Authorization: "Bearer x" },
      body: JSON.stringify({ room: "AUDITROOM1", id: "someone", sessionId: "session123" }),
    }), env);
    check("usage cap enforced on " + path, res.status === 429);
  }
  usageMinutesVal = 0;
}
{
  // (3)+(10) اشتراک تکراری، track تهی، شمارنده‌ی شکست انتشار/مذاکره
  const h = makeRoom();
  roomsByName.set("AUDITROOM2", h.room);
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  const hw = got(host, "welcome")[0];
  const hAtt = host.deserializeAttachment();
  Object.assign(hAtt, { sessionId: "hostsession2", tracks: [] });
  host.serializeAttachment(hAtt);
  const gAtt = guest.deserializeAttachment();
  Object.assign(gAtt, { sessionId: "guestsession2",
    tracks: [{ trackName: gAtt.id + "-audio", kind: "audio", slot: "audio", mid: "1" }] });
  guest.serializeAttachment(gAtt);
  const env = makeEnv();
  const realFetch = globalThis.fetch;
  let subCalls = 0, sfuFail = false;
  globalThis.fetch = async (url) => {
    if (String(url).includes("rtc.live.cloudflare.com")) {
      if (sfuFail) return Response.json({ error: "sfu" }, { status: 500 });
      subCalls++;
      return Response.json({ tracks: [{ mid: "5" }] });
    }
    return realFetch(url);
  };
  const api = (path, body) => worker.fetch(new Request("https://khras.example" + path, {
    method: "POST",
    headers: { Origin: "https://khras.example", "Content-Type": "application/json",
      Authorization: "Bearer " + hw.token },
    body: JSON.stringify(Object.assign({ room: "AUDITROOM2", id: hw.id }, body)),
  }), env);
  try {
    const subBody = { sessionId: "hostsession2",
      tracks: [{ sessionId: "guestsession2", trackName: gAtt.id + "-audio" }] };
    const first = await api("/api/subscribe", subBody);
    const second = await api("/api/subscribe", subBody);
    const secondData = await second.json();
    check("subscribe dedupes same track per session",
      first.status === 200 && secondData.deduped === true && subCalls === 1);
    const nullTrack = await api("/api/subscribe",
      { sessionId: "hostsession2", tracks: [null] });
    check("subscribe null track is 400 not 500", nullTrack.status === 400);
    sfuFail = true;
    await api("/api/publish", { sessionId: "hostsession2",
      sessionDescription: { type: "offer", sdp: "v=0" },
      tracks: [{ mid: "0", slot: "audio" }] });
    check("publish failure counter increments",
      h.room.rateWindow(host.att, "publishFailTimes", 600000).length === 1);
    await api("/api/renegotiate", { sessionId: "hostsession2",
      sessionDescription: { type: "answer", sdp: "v=0" } });
    check("renegotiate failure counter increments",
      h.room.rateWindow(host.att, "renegotiateFailTimes", 600000).length === 1);
  } finally {
    globalThis.fetch = realFetch;
    roomsByName.delete("AUDITROOM2");
  }
}
{
  // (4) سقف پایدار هر منبع برای ICE/session از مسیر rate DO
  const env = makeEnv();
  const seenKeys = [];
  env.ROOMS = {
    idFromName: (n) => n,
    get: () => ({
      fetch: async (url, opts) => {
        const u = new URL(url);
        if (u.pathname === "/usage-get") return Response.json({ minutes: 0 });
        // سقف هر منبع بعد از احراز هویت شمرده می‌شود تا درخواست بی‌توکن
        // سهمیه‌ی کاربر واقعی همان IP را نسوزاند؛ اینجا عضو احرازشده است.
        if (u.pathname === "/api-auth") return Response.json({ ok: true });
        if (u.pathname === "/rate") {
          const body = JSON.parse(opts.body);
          seenKeys.push(body.key + ":" + body.limit + ":" + body.windowMs);
          return Response.json({ ok: !(body.key.startsWith("ice:") || body.key.startsWith("session:")) });
        }
        return Response.json({ ok: false }, { status: 404 });
      },
    }),
  };
  for (const path of ["/api/ice", "/api/session"]) {
    const res = await worker.fetch(new Request("https://khras.example" + path, {
      method: "POST",
      headers: { Origin: "https://khras.example", "Content-Type": "application/json",
        Authorization: "Bearer x", "CF-Connecting-IP": "203.0.113.9" },
      body: JSON.stringify({ room: "AUDITROOM1", id: "someone" }),
    }), env);
    check("per-source rate limit on " + path, res.status === 429);
  }
  check("ice/session rate windows are 30/h and 60/h",
    seenKeys.some((k) => k.startsWith("ice:") && k.endsWith(":30:3600000"))
    && seenKeys.some((k) => k.startsWith("session:") && k.endsWith(":60:3600000")));
  check("joinroom shared bucket raised", src.includes('"joinroom:" + room, 600, 600000'));
}
{
  // (5) رد سریع غیرمیزبان و سقف پیام ناشناخته
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان" });
  await send(h.room, guest, { type: "settings", settings: { chatOn: false } });
  check("non-host locked type fast-rejected",
    got(guest, "forbidden").length === 1 && got(host, "room-settings").length === 0);
  for (let i = 0; i < 25; i++) await send(h.room, guest, { type: "mystery" });
  check("unknown message rate capped",
    h.room.rateWindow(guest.att, "unknownTimes", 60000).length === 20 &&
    !("unknownTimes" in guest.att));
  check("pre-lock rate limit present", src.includes('"lockedTimes", 180, 60000'));
}
{
  // (6) خنک‌شدن رد و اخراج منتظر
  const h = makeRoom();
  const host = addSocket(h, "cd-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("cdhx"), e2eeCapable: true });
  const g1 = addSocket(h, "cd-guest");
  await join(h.room, g1, { e2eePub: pub("cdg1"), e2eeCapable: true });
  await send(h.room, host, { type: "reject", id: g1.att.id });
  const g2 = addSocket(h, "cd-guest");
  await join(h.room, g2, { e2eePub: pub("cdg2"), e2eeCapable: true });
  check("reject cooldown blocks same source",
    got(g2, "rejected").some((m) => m.cooldown) && got(g2, "pending").length === 0);
  const g3 = addSocket(h, "cd-other");
  await join(h.room, g3, { e2eePub: pub("cdg3"), e2eeCapable: true });
  check("other source still queues", got(g3, "pending").length === 1);
  await send(h.room, host, { type: "kick", id: g3.att.id });
  check("host can kick pending (ban)",
    got(g3, "kicked").length === 1 && h.room.pendingList().length === 0);
  const g4 = addSocket(h, "cd-other");
  await join(h.room, g4, { e2eePub: pub("cdg4"), e2eeCapable: true });
  check("kicked pending pub banned, shared source free",
    got(g4, "banned").length === 0 && got(g4, "pending").length === 1);
}
{
  // (7) تغییر وضعیت بدون‌رمزنگاری در بازگشت، تأیید تازه می‌خواهد
  const h = makeRoom();
  const host = addSocket(h, "rp-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("rphx"), e2eeCapable: true });
  const guest = addSocket(h, "rp-guest");
  await join(h.room, guest, { e2eePub: pub("rpgx"), e2eeCapable: false, e2eePlain: true });
  await send(h.room, host, { type: "approve", id: guest.att.id });
  const token = got(guest, "welcome")[0].resumeToken;
  await h.room.webSocketClose(guest);
  const same = addSocket(h, "rp-guest");
  await join(h.room, same, { e2eePub: pub("rpgx"), e2eeCapable: false,
    e2eePlain: true, resumeToken: token });
  check("resume with same plain state direct", got(same, "welcome").length === 1);
  const token2 = got(same, "welcome")[0].resumeToken;
  await h.room.webSocketClose(same);
  const flipped = addSocket(h, "rp-guest");
  await join(h.room, flipped, { e2eePub: pub("rpgx"), e2eeCapable: true,
    e2eePlain: false, resumeToken: token2 });
  check("resume plain-state change needs re-approval",
    got(flipped, "pending").length === 1 && got(flipped, "welcome").length === 0);
}
{
  // (8)+(9)+(13) رله‌ی دوره و اعتبارسنجی کلید عمومی
  const h = makeRoom();
  const host = addSocket(h, "ep-host");
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h, "ep-guest");
  await join(h.room, guest, { name: "مهمان" });
  await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id, epoch: 1, seq: 1,
    iv: "AAAAAAAAAAAAAAAA", ct: "A".repeat(64) });
  check("epoch relay blocked in non-e2ee room", got(guest, "e2ee-epoch").length === 0);

  const h2 = makeRoom();
  const host2 = addSocket(h2, "ep2-host");
  await join(h2.room, host2, { name: "میزبان", settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("ep2hx"), e2eeCapable: true });
  const guest2 = addSocket(h2, "ep2-guest");
  await join(h2.room, guest2, { e2eePub: pub("ep2gx"), e2eeCapable: true });
  await send(h2.room, host2, { type: "e2ee-epoch", to: guest2.att.id, epoch: 7,
    iv: "AAAAAAAAAAAAAAAA", ct: "A".repeat(64) });
  check("epoch relay requires seq", got(guest2, "e2ee-epoch").length === 0);
  await send(h2.room, host2, await epochMsg(host2, guest2.att.id, 7, 1));
  check("epoch relay with seq in e2ee room", got(guest2, "e2ee-epoch").length === 1);
  const plain = addSocket(h2, "ep2-plain");
  await join(h2.room, plain, { e2eePub: pub("ep2px"), e2eeCapable: false, e2eePlain: true });
  await send(h2.room, plain, { type: "e2ee-epoch", to: guest2.att.id, epoch: 8, seq: 1,
    iv: "AAAAAAAAAAAAAAAA", ct: "A".repeat(64) });
  check("epoch relay blocked from plain sender", got(guest2, "e2ee-epoch").length === 1);
  const badPub = addSocket(h2, "ep2-bad");
  await join(h2.room, badPub, { e2eePub: { kty: "EC", crv: "P-256", x: "short", y: "short" },
    e2eeCapable: true });
  check("pubkey fixed-length base64url validated", badPub.att.e2eePub === null);
}
{
  // (11) تغییر رمز صف منتظرها را پاک می‌کند
  const h = makeRoom();
  const host = addSocket(h, "pw-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("pwhx"), e2eeCapable: true });
  const guest = addSocket(h, "pw-guest");
  await join(h.room, guest, { e2eePub: pub("pwgx"), e2eeCapable: true });
  check("guest pending before password change", got(guest, "pending").length === 1);
  await send(h.room, host, { type: "set-password", password: "new-pass" });
  check("password change clears pending queue",
    got(guest, "host-left").some((m) => m.reason === "password-changed")
    && h.room.pendingList().length === 0);
}
{
  // (12) پاک‌سازی کلیدهای نرخ با alarm و (18) سقف متن رمز چت
  const h = makeRoom();
  h.store.set("rate:old", { count: 5, reset: Date.now() - 1000 });
  const future = Date.now() + 60000;
  h.store.set("rate:new", { count: 1, reset: future });
  await h.room.alarm();
  check("rate DO alarm deletes expired keys",
    !h.store.has("rate:old") && h.store.has("rate:new")
    && Math.abs(h.alarms[h.alarms.length - 1] - future) < 5000);
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("cthx"), e2eeCapable: true });
  const guest = addSocket(h);
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("ctgx"), e2eeCapable: true });
  await send(h.room, guest, { type: "chat",
    enc: { epoch: 1, iv: "AAAAAAAAAAAAAAAA", ct: "A".repeat(3000) } });
  check("chat ciphertext cap raised to 4096",
    got(host, "chat").some((m) => m.enc && m.enc.ct.length === 3000));
}
// (13)-(29) کلاینت (بررسی منبع)
check("client epoch seq required",
  src.includes("msg.seq > 2147483647") && src.includes("epochMsgInFlight"));
check("distributor tie-break joinedAt then id",
  src.includes("(a.joinedAt - b.joinedAt) || (a.id < b.id"));
check("sync membership diff rotates and verifies",
  src.includes("if (membershipChanged)") && src.includes("updateVerifyCode();"));
check("epoch stale on welcome blocks chat and media",
  src.includes("epochStale = true; epochReady = false;")
  && src.includes("if (epochStale) { setStatusKey(\"e2eeChatWaitKey\"); return; }")
  && src.includes('workerPost({ type: "stale", stale: true })')
  && src.includes("scheduleRotate(true)"));
check("chat placeholder appends before decrypt",
  src.indexOf("list.appendChild(div);") < src.indexOf("await KhrasE2EE.decryptChat(msg.enc,"));
check("lockedChats cleared on history replace", src.includes("lockedChats = [];"));
check("chat ciphertext length validated pre-send",
  src.includes("enc.ct.length > 4096") && src.includes('setStatusKey("chatTooLong")'));
check("chat AAD room sender contexts",
  src.includes("{ room: room, sender: myId }")
  && src.includes("{ room: room, sender: msg.from }")
  && src.includes("{ room: room, sender: item.msg.from }"));
check("plain chat marked in UI", src.includes('t("plainChatBadge")'));
check("plain warning honest fa/en",
  src.includes("درست نمی‌شنوی، نمی‌بینی و نمی‌خونی")
  && src.includes("will not properly hear, see, or read the encrypted peers"));
check("flip generation token", src.includes("var gen = ++flipGen;")
  && src.includes("gen !== flipGen"));
check("pip button check before pointer recording",
  src.indexOf('if (e.target.closest("button")) return;') <
  src.indexOf("pointers.set(e.pointerId"));
check("dock narrow shrink + lobby landscape",
  src.includes("@media (max-width:380px)")
  && src.includes("@media (orientation:landscape) and (max-height:500px)")
  && src.includes("#lobbyBar { max-height:calc(100dvh - 76px); overflow-y:auto;"));
check("terminal join failures return to lobby preserving room",
  src.includes('msg.type === "full" || msg.type === "locked" || msg.type === "usage-cap"')
  && src.includes("location.href = lobbyUrl();") &&
  src.includes('"?room=" + encodeURIComponent(room)'));
check("setStatus empty hides toast",
  src.includes('if (!text) {') && src.includes('$("toast").classList.remove("show");'));
check("warning single-flight cancel",
  src.includes("if (e2eeWarnPromise)") && src.includes("function cancelPlainWarn()"));
check("multiple screen shares own rows + audio-only hides spotlight",
  src.includes('"repeat(" + spots.length + ", minmax(0, 1fr)) 104px"')
  && src.includes("#grid.audio-only .tile.spot { display:none; }"));
check("PC restart clears remote tracks + one analyser",
  src.includes("entry.stream.removeTrack(tr)")
  && src.includes("analysers = analysers.filter(function (a) { return a.tile === localTile; })")
  && src.includes("if (a.tile !== tile) return true;"));
check("landscape labels, usage hide 44, pip clamp reserve",
  src.includes(".tile.last-row .label { bottom:calc(88px")
  && src.includes("height:44px; min-width:44px; min-height:44px")
  && src.includes("innerHeight - h - 156"));
check("language switch refreshes dynamic labels + bidi plaintext",
  src.includes("renderPeople();") && src.includes("unicode-bidi:plaintext"));
check("lobby declutter: join-by-code collapsed behind link when arrived with room",
  src.includes('id="codeToggle"') && src.includes('data-i18n="otherRoom"')
  && src.includes('otherRoom: "اتاق دیگه‌ای داری؟"')
  && src.includes('otherRoom: "Have another room?"')
  && src.includes('classList.add("arrived-room")')
  && src.includes("html.arrived-room #joinByCode { display:none; }")
  && src.includes("html.arrived-room.code-open #joinByCode { display:flex; }")
  && src.includes('classList.add("code-open")')
  && src.includes('aria-controls="joinByCode"'));


// (14) رمزنگاری پیش‌فرض روشن + کلید جلوی چشم + تغییر وسط تماس توسط میزبان
{
  const h = makeRoom();
  const host = addSocket(h, "def-host");
  // بدون هیچ تنظیمی: اتاق تازه باید رمزنگاری روشن و خصوصی باشد
  await send(h.room, host, await signJoin({ type: "join", name: "میزبان",
    e2eePub: pub("defhx"), e2eeCapable: true }));
  const welcome = got(host, "welcome")[0];
  check("new room e2ee on by default", !!welcome && welcome.settings.e2ee === true);
  const guest = addSocket(h, "def-guest");
  await send(h.room, guest, await signJoin({ type: "join", name: "مهمان",
    e2eePub: pub("defgx"), e2eeCapable: true }));
  check("default room guest waits for host approval", got(guest, "pending").length === 1);
  // غیرمیزبان نمی‌تواند رمزنگاری را عوض کند
  await send(h.room, guest, { type: "settings", settings: { e2ee: false } });
  check("pending guest cannot toggle e2ee", got(host, "room-settings").length === 0);
  // میزبان وسط تماس خاموش می‌کند
  await send(h.room, host, { type: "settings", settings: { e2ee: false } });
  const rs = got(host, "room-settings");
  check("host toggles e2ee off mid-call",
    rs.length >= 1 && rs[rs.length - 1].settings.e2ee === false);
  // و دوباره روشن؛ عضو ناتوان صادقانه plain نشان می‌خورد
  const weak = addSocket(h, "def-weak");
  await join(h.room, weak, { name: "ضعیف", e2eeCapable: false });
  check("weak member joined plain room", got(weak, "welcome").length === 1);
  await send(h.room, host, { type: "settings", settings: { e2ee: true } });
  const rs2 = got(host, "room-settings");
  check("host toggles e2ee on mid-call",
    rs2[rs2.length - 1].settings.e2ee === true);
  check("unapproved weak member returns to approval queue on turn-on",
    weak.att.pending === true && got(weak, "pending").length >= 1 &&
    h.room.pendingList().some((peer) => peer.att.id === weak.att.id));
  await send(h.room, host, { type: "approve", id: weak.att.id });
  check("incapable member approved plain after turn-on",
    weak.att.e2eePlain === true && weak.att.pending === false);
  check("lobby e2ee toggle prominent + default on (source)",
    src.includes('id="lobbyE2eeBtn"') &&
    src.includes("presetSettings = { locked: false, maxPeers: 8, chatOn: true, e2ee: true") &&
    src.includes('id="e2eeBadge"') && src.includes("hostToggle") &&
    src.includes("function onE2eeToggled") &&
    src.includes("typeof presetSettings === \"undefined\""));
}

// (15) چهار باگ حمله‌ی خودکار
{
  // اخراج با تب دوم: هر دو سوکت با یک کلید عمومی بسته می‌شوند
  const h = makeRoom();
  const host = addSocket(h, "atk-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("atkhx"), e2eeCapable: true });
  const tab1 = addSocket(h, "atk-src");
  await join(h.room, tab1, { name: "مهمان", e2eePub: pub("atkgx"), e2eeCapable: true });
  const tab2 = addSocket(h, "atk-src");
  await join(h.room, tab2, { name: "مهمان", e2eePub: pub("atkgx"), e2eeCapable: true });
  check("second tab joined", got(tab2, "welcome").length === 1);
  await send(h.room, host, { type: "kick", id: tab1.att.id });
  check("kick closes second socket with same pubkey",
    got(tab1, "kicked").length === 1 && got(tab2, "kicked").length === 1 &&
    tab2.closed === 4001 && !h.room.peers().some((peer) => peer.att.id === tab2.att.id));
  await send(h.room, tab2, { type: "chat", text: "هنوز اینجام" });
  check("kicked second socket cannot chat",
    got(host, "chat").filter((m) => m.from === tab2.att.id).length === 0);
}
{
  // سیل پیام کلید هم‌زمان: سقف ۱۲۰ در دقیقه دور زده نمی‌شود
  const h = makeRoom();
  const host = addSocket(h, "flood-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("flhx"), e2eeCapable: true });
  const guest = addSocket(h, "flood-guest");
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("flgx"), e2eeCapable: true });
  await Promise.all(Array.from({ length: 200 }, async (_, i) =>
    send(h.room, host, await epochMsg(host, guest.att.id, 1, i + 1))));
  check("concurrent epoch flood capped at 120",
    got(guest, "e2ee-epoch").length === 120);
}
{
  // عضو تأییدشده با توکن بازگشت به اتاق قفل‌شده برمی‌گردد
  const h = makeRoom();
  const host = addSocket(h, "lock-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("lkhx"), e2eeCapable: true });
  const guest = addSocket(h, "lock-guest");
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("lkgx"), e2eeCapable: true });
  await send(h.room, host, { type: "approve", id: guest.att.id });
  const token = got(guest, "welcome")[0].resumeToken;
  await h.room.webSocketClose(guest);
  await send(h.room, host, { type: "lock", locked: true });
  const back = addSocket(h, "lock-guest-2");
  await join(h.room, back, { name: "مهمان", e2eePub: pub("lkgx"),
    e2eeCapable: true, resumeToken: token });
  check("approved member rejoins locked room with resume token",
    got(back, "welcome").length === 1 && got(back, "locked").length === 0);
  const stranger = addSocket(h, "lock-stranger");
  await join(h.room, stranger, { name: "غریبه", e2eePub: pub("lksx"), e2eeCapable: true });
  check("stranger still blocked by locked room", got(stranger, "locked").length === 1);
}
{
  // خصوصی به عمومی: مهمان منتظر در صف گیر نمی‌کند
  const h = makeRoom();
  const host = addSocket(h, "pub-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("pbhx"), e2eeCapable: true });
  const guest = addSocket(h, "pub-guest");
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("pbgx"), e2eeCapable: true });
  check("guest pending in private room", got(guest, "pending").length === 1);
  await send(h.room, host, { type: "settings", settings: { publicRoom: true } });
  check("pending guest not auto-admitted when room goes public",
    got(guest, "welcome").length === 0 && h.room.pendingList().length === 1);
  await send(h.room, host, { type: "approve", id: guest.att.id });
  check("host explicitly approves pending guest after public switch",
    got(guest, "welcome").length === 1 && h.room.pendingList().length === 0 &&
    h.room.peers().some((peer) => peer.att.id === guest.att.id));
}


// (16) راند دیباگ ۱: هشت فرضیه‌ی حمله/فاز
{
  // عمومی‌شدن اتاق توکن بازگشت نمی‌دهد؛ خصوصی‌شدن دوباره تأیید می‌خواهد
  const h = makeRoom();
  const host = addSocket(h, "r1-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("r1hx"), e2eeCapable: true });
  const guest = addSocket(h, "r1-guest");
  await join(h.room, guest, { name: "مهمان", e2eePub: pub("r1gx"), e2eeCapable: true });
  await send(h.room, host, { type: "settings", settings: { publicRoom: true } });
  check("public switch alone admits nobody and issues no resume token",
    got(guest, "welcome").length === 0 &&
    !(h.store.get("approvedPubs") || []).includes(pubKeyOf("r1gx")));
  await send(h.room, host, { type: "approve", id: guest.att.id });
  await send(h.room, host, { type: "settings", settings: { publicRoom: false } });
  await h.room.webSocketClose(guest);
  const back = addSocket(h, "r1-guest2");
  await join(h.room, back, { name: "مهمان", e2eePub: pub("r1gx"), e2eeCapable: true });
  check("guest without resume token needs approval after re-private",
    got(back, "pending").length === 1 && got(back, "welcome").length === 0);
}
{
  // ناتوانِ دارای کلید و توانمندِ بی‌کلید: سرور plain ثبت می‌کند
  for (const [label, msg] of [
    ["incapable with pubkey", { e2eePub: pub("r2gx"), e2eeCapable: false, e2eePlain: false }],
    ["capable without pubkey", { e2eePub: null, e2eeCapable: true, e2eePlain: false }],
  ]) {
    const h = makeRoom();
    const host = addSocket(h, "r2-host-" + label);
    await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
      e2eePub: pub("r2hx"), e2eeCapable: true });
    const guest = addSocket(h, "r2-guest-" + label);
    await join(h.room, guest, Object.assign({ name: "مهمان" }, msg));
    const queue = got(host, "join-queue").at(-1).queue;
    check(label + " shown plain in queue", queue[0].e2eePlain === true);
    await send(h.room, host, { type: "approve", id: guest.att.id });
    check(label + " recorded plain after approve", guest.att.e2eePlain === true &&
      (msg.e2eePub
        ? (h.store.get("approvedPlain") || {})[pubKeyOf("r2gx")] === true
        : true));
    await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id, epoch: 1, seq: 1,
      iv: "AAAAAAAAAAAAAAAA", ct: "A".repeat(64) });
    check(label + " gets no epoch relay", got(guest, "e2ee-epoch").length === 0);
  }
}
{
  // چت رمزدار از عضو plain یا در اتاق باز ذخیره/پخش نمی‌شود
  const h = makeRoom();
  const host = addSocket(h, "r4-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("r4hx"), e2eeCapable: true });
  const plain = addSocket(h, "r4-plain");
  await join(h.room, plain, { name: "مهمان", e2eePub: pub("r4px"),
    e2eeCapable: false, e2eePlain: true });
  await send(h.room, host, { type: "approve", id: plain.att.id });
  await send(h.room, plain, { type: "chat",
    enc: { epoch: 1, iv: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAAAAAAAAAAAAAAAA" } });
  check("enc chat from plain member dropped",
    got(host, "chat").length === 0 && !(h.store.get("chat") || []).length);
  const h2 = makeRoom();
  const host2 = addSocket(h2, "r4-host2");
  await join(h2.room, host2, { name: "میزبان", e2eePub: pub("r4h2"), e2eeCapable: true });
  await send(h2.room, host2, { type: "chat",
    enc: { epoch: 1, iv: "AAAAAAAAAAAAAAAA", ct: "AAAAAAAAAAAAAAAAAAAAAA" } });
  check("enc chat in non-e2ee room dropped", !(h2.store.get("chat") || []).length);
}
{
  // اشتراک کهنه هرس می‌شود؛ سقف با رفت‌وآمد پر نمی‌ماند
  const h = makeRoom();
  const host = addSocket(h, "r5-host");
  await join(h.room, host, { name: "میزبان" });
  const guest = addSocket(h, "r5-guest");
  await join(h.room, guest, { name: "مهمان" });
  const hAtt = host.deserializeAttachment();
  hAtt.sessionId = "r5-host-session";
  hAtt.subscribed = Array.from({ length: 24 }, (_, i) => "gone" + i + "|gone-audio");
  host.serializeAttachment(hAtt);
  const gAtt = guest.deserializeAttachment();
  gAtt.sessionId = "r5-guest-session";
  gAtt.tracks = [{ trackName: gAtt.id + "-audio", kind: "audio", slot: "audio", mid: "1" }];
  guest.serializeAttachment(gAtt);
  const res = await h.room.fetch(new Request("https://room/api-auth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: hAtt.id, token: hAtt.token, action: "subscribe",
      sessionId: "r5-host-session",
      tracks: [{ sessionId: "r5-guest-session", trackName: gAtt.id + "-audio" }] }),
  }));
  check("stale subscriptions pruned before cap", res.status === 200 &&
    host.att.subscribed.length === 1);
}
{
  // یک منبع صف تأیید را پر نمی‌کند (هم‌زمان هم)
  const h = makeRoom();
  const host = addSocket(h, "r6-host");
  await join(h.room, host, { name: "میزبان", settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("r6hx"), e2eeCapable: true });
  const flood = Array.from({ length: 8 }, () => addSocket(h, "r6-same"));
  await Promise.all(flood.map((ws, i) =>
    join(h.room, ws, { name: "مهمان" + i, e2eePub: pub("r6g" + i), e2eeCapable: true })));
  check("pending queue per-source cap holds concurrently",
    h.room.pendingList().length === 3);
  const legit = addSocket(h, "r6-other");
  await join(h.room, legit, { name: "مهمان", e2eePub: pub("r6lx"), e2eeCapable: true });
  check("other source still queues after flood", got(legit, "pending").length === 1);
}
{
  // نقشه‌ی plain هرس می‌شود، نام نامرئی‌ها را ندارد، slot/mid اعتبارسنجی می‌شود
  const h = makeRoom();
  for (let i = 0; i < 40; i++) await h.room.issueResumeToken(pub("r8p" + i), false);
  check("approvedPlain pruned with approvedPubs",
    Object.keys(h.store.get("approvedPlain") || {}).length === 32 &&
    Object.keys(h.store.get("resumeHashes") || {}).length === 32);
  const ws = addSocket(h, "r8-name");
  await join(h.room, ws, { name: "A\u061cB\u200bC\u2060D\u00adE\u2063F" });
  check("invisible bidi chars stripped from name", ws.att.name === "ABCDEF");
  const hAtt = ws.deserializeAttachment();
  hAtt.sessionId = "r8-session";
  ws.serializeAttachment(hAtt);
  const api = (body) => h.room.fetch(new Request("https://room/api-auth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign({ id: hAtt.id, token: hAtt.token,
      sessionId: "r8-session" }, body)),
  }));
  const dup = await api({ action: "publish",
    tracks: [{ mid: "0", slot: "audio" }, { mid: "1", slot: "audio" }] });
  check("duplicate slot publish rejected", dup.status === 400);
  const badMid = await api({ action: "publish", tracks: [{ slot: "video" }] });
  const objMid = await api({ action: "publish", tracks: [{ mid: { x: 1 }, slot: "video" }] });
  check("invalid mid publish rejected", badMid.status === 400 && objMid.status === 400);
  await api({ action: "published-record", tracks: [
    { slot: "audio", trackName: hAtt.id + "-audio", mid: "0" },
    { slot: "audio", trackName: hAtt.id + "-audio", mid: "1" },
    { slot: "video", trackName: hAtt.id + "-video", mid: "bad mid!" },
  ] });
  check("published-record dedupes slot and drops bad mid",
    ws.att.tracks.length === 1 && ws.att.tracks[0].mid === "1");
}
{
  // متن‌های کهنه‌ی ربات/README با پیش‌فرض واقعی هم‌خوان‌اند
  const readme = fs.readFileSync(new URL("../README.md", import.meta.url), "utf8");
  const botReadme = fs.readFileSync(new URL("../bot/README.md", import.meta.url), "utf8");
  const botSrc = fs.readFileSync(new URL("../bot/bot.js", import.meta.url), "utf8");
  check("bot/README E2EE default text current",
    !botSrc.includes("E2EE) ندارد") && !readme.includes("not E2EE by default") &&
    !botReadme.includes("not** end-to-end encrypted by default") &&
    readme.includes("۲۰۰ تا در کل اتاق") && readme.includes("200 across the room") &&
    !readme.includes("30 across the room"));
}


{
  // دور دوم: سقف نفرات، بازپخش چت، رضایت plain وسط تأیید، ایموجی نام، i18n/کلاینت
  const h = makeRoom();
  const host = addSocket(h, "r9-host");
  await join(h.room, host, { name: "میزبان", settings: { maxPeers: 8 } });
  for (let i = 0; i < 3; i++) await join(h.room, addSocket(h, "r9-g" + i));
  await send(h.room, host, { type: "settings", settings: { maxPeers: 2 } });
  check("maxPeers shrink clamps to current count",
    h.room.peers().length === 4 && h.store.get("settings").maxPeers === 4);
  await send(h.room, host, { type: "settings", settings: { maxPeers: null } });
  check("maxPeers null does not change cap", h.store.get("settings").maxPeers === 4);
  await send(h.room, host, { type: "settings", settings: { maxPeers: "3" } });
  check("maxPeers string does not change cap", h.store.get("settings").maxPeers === 4);
  await send(h.room, host, { type: "settings", settings: { maxPeers: 99 } });
  check("maxPeers huge clamps to 8", h.store.get("settings").maxPeers === 8);
}
{
  const h = makeRoom();
  const host = addSocket(h, "r9-ehost");
  await join(h.room, host, { settings: { e2ee: true, publicRoom: true },
    e2eePub: pub("r9hx"), e2eeCapable: true });
  const enc = { epoch: 7, iv: "AAAAAAAAAAAAAAAA", ct: "B".repeat(22) };
  await send(h.room, host, { type: "chat", enc });
  await send(h.room, host, { type: "chat", enc });
  const hist = h.store.get("chat") || [];
  check("enc chat replay stored/broadcast once with id",
    hist.length === 1 && got(host, "chat").length === 1 && !!hist[0].id);
  await send(h.room, host, { type: "chat", enc: { epoch: 7, iv: "CCCCCCCCCCCCCCCC", ct: "D".repeat(22) } });
  check("distinct enc chat still accepted", (h.store.get("chat") || []).length === 2);
}
{
  // رضایت plain منتظر وسط awaitهای تأیید نباید برگردد
  const h = makeRoom();
  const host = addSocket(h, "r9-phost");
  await join(h.room, host, { settings: { e2ee: true, publicRoom: false },
    e2eePub: pub("r9phx"), e2eeCapable: true });
  const guest = addSocket(h, "r9-pguest");
  await join(h.room, guest, { e2eePub: pub("r9pgx"), e2eeCapable: true });
  const origGet = h.room.ctx.storage.get;
  let delay = true;
  h.room.ctx.storage.get = async (k) => {
    if (delay && k === "settings") await new Promise((r) => setTimeout(r, 40));
    return origGet(k);
  };
  const approving = send(h.room, host, { type: "approve", id: guest.att.id });
  await new Promise((r) => setTimeout(r, 10));
  await send(h.room, guest, { type: "e2ee-plain" });
  await approving;
  delay = false;
  check("plain consent during approve survives approval",
    guest.att.e2eePlain === true && guest.att.pending === false);
}
{
  const h = makeRoom();
  const ws = addSocket(h, "r9-emoji");
  await join(h.room, ws, { name: "a".repeat(23) + "😀😀" });
  check("name slice keeps whole emoji",
    !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(ws.att.name) &&
    ws.att.name.endsWith("😀"));
}
check("i18n rerenders chat/status/dynamic hints",
  src.includes("function rerenderChatLang()") && src.includes("lastStatusKey") &&
  src.includes("div.dataset.plainBadge") && src.includes("passwordHintKey") &&
  src.includes('emptyDiv.dataset.i18n = "chatEmpty"'));
check("epoch sig verified before seq reserve + distributor rechecked",
  src.indexOf("KhrasE2EE.verifyIdentity(sender.identityPub, msg.sig") <
    src.indexOf("epochSeqIn[msg.from] = msg.seq;") &&
  src.includes("distributorId() === msg.from"));
check("rotate single-flight wrap-then-commit",
  src.includes("rotateInFlight") && src.includes("wrappedAll") &&
  src.indexOf("wrappedAll.push") < src.indexOf("setEpochEverywhere(epochId, epochKey);\n    epochSeqOut = seq;"));
check("screen double-click guard + stale publish dropped",
  src.includes("screenBusy") && src.includes("screenStream !== stream"));
check("audio-only restart does not republish video/screen",
  src.includes('track.kind === "video" && (!camPublish || audioOnly)') &&
  src.includes("!audioOnly && screenStream") && src.includes("senders.screen"));
check("flip keeps fresh cam when current was stopped",
  src.includes('current.readyState === "live") {\n    // وسط چرخش'));
check("lock button optimistic toggle",
  src.includes("roomLocked = !roomLocked; roomSettings.locked = roomLocked;"));
check("copy code warns in e2ee room + qr fallback",
  src.includes('roomIsE2ee() ? "e2eeCodeWarn" : "copied"') &&
  src.includes('t("qrFailed")') && src.includes("canvas.hidden = !matrix"));
check("chat dedup by id client-side",
  src.includes("seenChatIds.has(msg.id)") && src.includes("seenChatIds = new Set();"));

// (round3) soak/churn: سقف پنجره‌ای، هرس مجموعه‌ها، ماه کهنه، type confusion
{
  const h = makeRoom();
  const host = addSocket(h);
  await join(h.room, host, { name: "میزبان" });
  const auth = (action, extra = {}) => h.room.fetch(new Request("https://room/api-auth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify(Object.assign(
      { id: host.att.id, token: host.att.token, action }, extra)) }));
  let iceOk = 0;
  for (let i = 0; i < 21; i++) if ((await auth("ice")).ok) iceOk++;
  check("ice cap holds inside window (toggle headroom)", iceOk === 20);
  // پنجره که بگذرد (مهرها کهنه شوند) تماس طولانی دوباره ICE می‌گیرد.
  for (const [key, times] of h.room._rates) {
    h.room._rates.set(key, times.map((t) => t - 601000));
  }
  h.room._rates.set(host.att.id + "|publishFailTimes",
    Array.from({ length: 25 }, () => Date.now() - 601000));
  check("ice allowed again after window (long call)", (await auth("ice")).ok);
  check("session allowed again after window", (await auth("session")).ok);
  await auth("register-session", { sessionId: "sess-12345678" });
  check("publish allowed after old failures expire",
    (await auth("publish", { sessionId: "sess-12345678",
      tracks: [{ slot: "audio", mid: "0" }] })).ok);
  check("register-session rejects non-string sessionId",
    (await auth("register-session", { sessionId: { x: 1 } })).status === 400
    && host.att.sessionId === "sess-12345678");
  // churn: مجموعه‌های بسته‌شده از سقف رد نمی‌شوند
  for (let i = 0; i < 600; i++) {
    h.room._closedHandled.add("gone-" + i);
    h.room._leftBroadcast.add("gone-" + i);
  }
  await h.room.alarm();
  check("closed sets pruned on alarm",
    h.room._closedHandled.size <= 512 && h.room._leftBroadcast.size <= 512);
  // کلید ماه کهنه با ثبت مصرف پاک می‌شود
  h.store.set("usage:2020-01", 123);
  await h.room.fetch(new Request("https://internal/usage-add", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ minutes: 1 }) }));
  check("old usage month keys pruned", !h.store.has("usage:2020-01"));
  check("security headers coop/corp/hsts",
    src.includes('"Cross-Origin-Opener-Policy": "same-origin"')
    && src.includes('"Cross-Origin-Resource-Policy": "same-origin"')
    && src.includes('"Strict-Transport-Security"'));
  check("touch targets at least 44px",
    src.includes(".stepper .ctl button { width:44px; height:44px;")
    && src.includes("width:44px; height:44px;\n              cursor:nwse-resize")
    && src.includes("#reactBar button") && src.includes("min-width:44px; min-height:44px"));
}

// (ux small wins) اسم اختیاری، دعوت هنگام تنهایی، جای toast، آیکن کپی، قفل باز/بسته
check("name placeholder optional fa/en + enterkeyhint + autocomplete",
  src.includes('namePh: "اسمت (اختیاری)"') &&
  src.includes('namePh: "Your name (optional)"') &&
  src.includes('placeholder="اسمت (اختیاری)"') &&
  src.includes('autocomplete="name" enterkeyhint="go"'));
check("Enter in name field joins via guarded join button",
  src.includes('$("name").addEventListener("keydown"') &&
  src.includes('e.key === "Enter" && !e.isComposing') &&
  src.includes('$("joinBtn").click()'));
check("alone invite button opens share sheet, hidden with waiting pill",
  src.includes('id="inviteBtn"') &&
  src.includes('inviteFriends: "دعوت از دوستان"') &&
  src.includes('inviteFriends: "Invite friends"') &&
  src.includes('$("inviteBtn").onclick = openShare;') &&
  src.includes('var aloneNow = remotes === 0') &&
  src.includes('$("waiting").style.display = aloneNow ? "flex" : "none";'));
check("toast leaves PiP column free, alone toast above invite",
  src.includes("justify-content:flex-start") &&
  src.includes("max-width:min(420px, calc(100vw - 196px))") &&
  src.includes("body.alone #toast { bottom:calc(264px") &&
  src.includes('document.body.classList.toggle("alone", aloneNow);'));
check("room code chip copy icon + title/aria-label",
  src.includes('chip.title = t("copyCode");') &&
  src.includes('chip.setAttribute("aria-label", t("copyCode"));') &&
  src.includes('ic.className = "copyIcon"') &&
  src.includes("#roomHint .chip .copyIcon svg"));
check("public open lock vs private closed lock svg, no lock emoji",
  src.includes("var lockSvg =") && src.includes("var openLockSvg =") &&
  src.includes('d="M8 11V7a4 4 0 0 1 8 0v4"') &&
  src.includes('d="M8 11V7a4 4 0 0 1 7.8-1.2"') &&
  src.includes('typePrivate: "خصوصی", typePublic: "عمومی"') &&
  src.includes('typePrivate: "Private", typePublic: "Public"'));

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

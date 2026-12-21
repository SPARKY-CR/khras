// تست رگرسیون یافته‌های بررسی Claude (48f6c3a): هویت/پین کلاینت،
// رضایت رمزنگاری، اخراج/رسید دوره، نگهبان میزبان، سقف‌ها و attachment.
// اجرا آفلاین: node test/claude-fixes.mjs
import fs from "node:fs";
import worker, { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS " : "FAIL ") + name);
  if (ok) passed++; else failed++;
}
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const coreText = await (await worker.fetch(
  new Request("https://x/e2ee-core.js"), { ROOMS: {}, SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret" }, {})).text();
const core = new Function(coreText + "; return KhrasE2EE;")();
const ROOM = "CLAUDEFIXROOM1";
let usageAdds = [];
function makeEnv() {
  return {
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: { idFromName: (n) => n, get: () => ({ fetch: async (url, opts) => {
      const u = new URL(url);
      if (u.pathname === "/usage-get") return Response.json({ minutes: 0 });
      if (u.pathname === "/usage-add") {
        usageAdds.push(JSON.parse(opts.body).minutes);
        return Response.json({ ok: true });
      }
      return Response.json({ ok: true });
    } }) },
  };
}
let seq = 0;
function makeRoom() {
  const store = new Map(), sockets = [];
  const ctx = {
    storage: {
      get: async (k) => store.get(k), put: async (k, v) => store.set(k, v),
      delete: async (k) => store.delete(k),
      list: async ({ prefix } = {}) => new Map([...store.entries()]
        .filter(([k]) => !prefix || k.startsWith(prefix))),
      getAlarm: async () => null, setAlarm: async () => {},
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => sockets.push(ws),
  };
  return { room: new CallRoom(ctx, makeEnv()), store, sockets };
}
function addSocket(h, srcHash = "src-" + (++seq)) {
  const ws = { inbox: [], closed: null, att: null,
    serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return this.att ? JSON.parse(JSON.stringify(this.att)) : null; },
    send(t) { this.inbox.push(JSON.parse(t)); }, close(c) { this.closed = c; } };
  ws.serializeAttachment({ id: crypto.randomUUID(), src: srcHash, room: ROOM,
    name: null, token: null, tokenExp: 0, sessionId: null, tracks: [],
    host: false, handUp: false, state: {}, joinedAt: 0, lastAccrue: 0,
    deadline: Date.now() + 15000 });
  h.sockets.push(ws);
  return ws;
}
const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);
async function makeDevice() {
  const ecdh = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ecdhJwk = await crypto.subtle.exportKey("jwk", ecdh.publicKey);
  const signing = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const idJwk = await crypto.subtle.exportKey("jwk", signing.publicKey);
  return { ecdh, ecdhPub: { kty: "EC", crv: "P-256", x: ecdhJwk.x, y: ecdhJwk.y },
    identityPub: { kty: "EC", crv: "P-256", x: idJwk.x, y: idJwk.y },
    signingKey: signing.privateKey };
}
async function joinMsg(dev, name, extra = {}) {
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(dev.signingKey, core.joinSigPayload(
    ROOM, name, dev.ecdhPub.x + "." + dev.ecdhPub.y, nonce, ts));
  return Object.assign({ type: "join", name, e2eePub: dev.ecdhPub,
    e2eeCapable: true, identityPub: dev.identityPub, identityNonce: nonce,
    identityTs: ts, identitySig: sig }, extra);
}
async function signedSettings(dev, settings, e2ee, publicRoom) {
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(dev.signingKey,
    core.settingsSigPayload(ROOM, e2ee, publicRoom, nonce, ts));
  return { type: "settings", settings, settingsNonce: nonce,
    settingsTs: ts, settingsSig: sig };
}

// (1) امضای ورود به صف/همتایان می‌رسد و کلاینت خودش می‌سنجد
{
  const h = makeRoom(), hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "a-host"), guest = addSocket(h, "a-guest");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  await send(h.room, guest, await joinMsg(guestDev, "مهمان"));
  const q = got(host, "join-queue").at(-1).queue[0];
  check("join signature forwarded to approval queue",
    !!q.identitySig && !!q.identityNonce && Number.isInteger(q.identityTs));
  check("client-side verify of forwarded join signature",
    await core.verifyIdentity(q.identityPub, q.identitySig, core.joinSigPayload(
      ROOM, q.name, q.e2eePub.x + "." + q.e2eePub.y, q.identityNonce, q.identityTs)));
  check("tampered join signature fails client verify",
    !(await core.verifyIdentity(q.identityPub, q.identitySig, core.joinSigPayload(
      ROOM, "مهاجم", q.e2eePub.x + "." + q.e2eePub.y, q.identityNonce, q.identityTs))));
  await send(h.room, host, { type: "approve", id: guest.att.id });
  const peer = got(guest, "welcome")[0].peers[0];
  check("welcome peer carries host join signature",
    !!peer.identitySig && await core.verifyIdentity(peer.identityPub,
      peer.identitySig, core.joinSigPayload(ROOM, peer.name,
        peer.e2eePub.x + "." + peer.e2eePub.y, peer.identityNonce, peer.identityTs)));
}

// (2) اثر انگشت/کد تأیید قوی و wrap با AAD
{
  const a = await makeDevice(), b = await makeDevice();
  const fp = await core.identityFingerprint(a.identityPub);
  check("identity fingerprint is 96-bit grouped", /^([0-9a-f]{4}-){5}[0-9a-f]{4}$/.test(fp));
  const code1 = await core.roomVerifyCode(ROOM, [a.identityPub, b.identityPub]);
  const code2 = await core.roomVerifyCode(ROOM, [b.identityPub, a.identityPub]);
  const code3 = await core.roomVerifyCode(ROOM, [a.identityPub]);
  check("room verify code 64-bit, order-free, member-sensitive",
    /^([0-9a-f]{4}-){3}[0-9a-f]{4}$/.test(code1) && code1 === code2 && code1 !== code3);
  const epochKey = crypto.getRandomValues(new Uint8Array(32));
  const ctx = { room: ROOM, from: "from-id", to: "to-id", epoch: 7, seq: 3 };
  const wrapped = await core.wrapEpochKey(a.ecdh.privateKey, b.ecdhPub, epochKey, ctx);
  const opened = await core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub, wrapped, ctx);
  check("epoch wrap opens with correct AAD context",
    Buffer.from(opened).equals(Buffer.from(epochKey)));
  for (const bad of [{ ...ctx, to: "other" }, { ...ctx, seq: 4 },
                     { ...ctx, epoch: 8 }, { ...ctx, room: "OTHERROOM123" }]) {
    let failedOpen = false;
    try { await core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub, wrapped, bad); }
    catch (e) { failedOpen = true; }
    check("epoch wrap AAD rejects shifted context " + JSON.stringify(bad), failedOpen);
  }
}

// (3) تنظیمات امضاشده: بی‌امضا رد، با امضا قبول و امضا به مهمان می‌رسد
{
  const h = makeRoom(), hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "s-host"), guest = addSocket(h, "s-guest");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: true } }));
  await send(h.room, guest, await joinMsg(guestDev, "مهمان"));
  await send(h.room, host, { type: "settings", settings: { e2ee: false } });
  check("unsigned e2ee-off toggle rejected",
    got(host, "settings-bad").length === 1 &&
    (await h.room.getSettings()).e2ee === true);
  await send(h.room, host,
    await signedSettings(hostDev, { e2ee: false }, false, true));
  const rs = got(guest, "room-settings").at(-1);
  check("signed e2ee-off toggle applied and forwarded",
    rs.settings.e2ee === false && !!rs.settingsSig &&
    await core.verifyIdentity(hostDev.identityPub, rs.settingsSig.sig,
      core.settingsSigPayload(ROOM, false, true,
        rs.settingsSig.nonce, rs.settingsSig.ts)));
}

// (4) توانمند plain: بی‌رضایت رمزنگاری‌شده، با رضایت صف تأیید حتی عمومی
{
  const h = makeRoom(), hostDev = await makeDevice(), g1 = await makeDevice(), g2 = await makeDevice();
  const host = addSocket(h, "p-host");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: true } }));
  const w1 = addSocket(h, "p-g1");
  await send(h.room, w1, await joinMsg(g1, "یک", { e2eePlain: true }));
  check("capable plain claim without consent stays encrypted",
    got(w1, "welcome").length === 1 && w1.att.e2eePlain === false);
  const w2 = addSocket(h, "p-g2");
  await send(h.room, w2, await joinMsg(g2, "دو",
    { e2eePlain: true, plainConsent: true }));
  check("capable plain with consent needs host approval even in public room",
    got(w2, "pending").length === 1 && got(w2, "welcome").length === 0);
  await send(h.room, host, { type: "approve", id: w2.att.id });
  check("host-approved capable plain joins plain",
    got(w2, "welcome").length === 1 && w2.att.e2eePlain === true);
}

// (5) خودکار واردشدن منتظرها حذف + برگشت تأییدنشده‌ها به صف
{
  const h = makeRoom(), hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "q-host"), guest = addSocket(h, "q-guest");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  await send(h.room, guest, await joinMsg(guestDev, "مهمان"));
  await send(h.room, host,
    await signedSettings(hostDev, { e2ee: false }, false, false));
  check("e2ee-off switch does not auto-admit pending",
    got(guest, "welcome").length === 0 && h.room.pendingList().length === 1);
  await send(h.room, host, { type: "reject", id: guest.att.id });
  const g2 = await makeDevice(), w2 = addSocket(h, "q-g2");
  await send(h.room, w2, await joinMsg(g2, "دوم"));
  check("member admitted while e2ee off joins directly",
    got(w2, "welcome").length === 1 && w2.att.approved === false);
  await send(h.room, host,
    await signedSettings(hostDev, { e2ee: true }, true, false));
  check("unapproved member demoted to queue when e2ee turns on private",
    w2.att.pending === true && !w2.att.token &&
    h.room.pendingList().some((p) => p.att.id === w2.att.id));
}

// (6) نگهبان نفر اول اتاق خصوصی خالی
{
  const h = makeRoom(), hostDev = await makeDevice(), strangerDev = await makeDevice();
  const host = addSocket(h, "f-host");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: false } }));
  await h.room.webSocketClose(host);
  const stranger = addSocket(h, "f-stranger");
  await send(h.room, stranger, await joinMsg(strangerDev, "غریبه"));
  check("first stranger into empty private room does not become host",
    got(stranger, "host-away").length === 1 && got(stranger, "welcome").length === 0);
  const back = addSocket(h, "f-back");
  await send(h.room, back, await joinMsg(hostDev, "میزبان"));
  check("same host identity reclaims empty private room",
    got(back, "welcome").length === 1 && got(back, "welcome")[0].host === true);
}

// (7) رسید/درخواست دوره رله می‌شود؛ اخراج اشتراک ورودی را هم می‌بندد
{
  const h = makeRoom(), hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "k-host"), guest = addSocket(h, "k-guest");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: true, publicRoom: true } }));
  await send(h.room, guest, await joinMsg(guestDev, "مهمان"));
  await send(h.room, guest, { type: "e2ee-epoch-ack", to: host.att.id, epoch: 9, seq: 2 });
  await send(h.room, guest, { type: "e2ee-epoch-request", to: host.att.id });
  check("epoch ack and re-request relayed to distributor",
    got(host, "e2ee-epoch-ack").length === 1 &&
    got(host, "e2ee-epoch-request").length === 1);
  const gAtt = guest.deserializeAttachment();
  Object.assign(gAtt, { sessionId: "guestsess1",
    tracks: [{ slot: "audio", mid: "0" }], subMids: ["5", "6"], media: true });
  guest.serializeAttachment(gAtt);
  const realFetch = globalThis.fetch, calls = [];
  globalThis.fetch = async (url, opts) => {
    calls.push({ url: String(url), body: JSON.parse(opts.body) });
    return Response.json({ tracks: [] });
  };
  try { await send(h.room, host, { type: "kick", id: guest.att.id }); }
  finally { globalThis.fetch = realFetch; }
  const close = calls.find((c) => c.url.includes("/tracks/close"));
  const mids = close ? close.body.tracks.map((t) => t.mid).sort() : [];
  check("kick closes published and inbound subscription mids",
    JSON.stringify(mids) === JSON.stringify(["0", "5", "6"]) &&
    close.body.force === true);
}

// (8) مصرف بی‌رسانه + بستن بیکار + سقف toggle
{
  usageAdds = [];
  const h = makeRoom(), hostDev = await makeDevice();
  const host = addSocket(h, "u-host");
  await send(h.room, host, await joinMsg(hostDev, "میزبان",
    { settings: { e2ee: false } }));
  const att = host.deserializeAttachment();
  att.lastAccrue = Date.now() - 10 * 60000;
  att.joinedAt = Date.now() - 31 * 60000;
  host.serializeAttachment(att);
  await h.room.alarm();
  check("idle no-media peer accrues no usage and is closed",
    usageAdds.length === 0 && got(host, "idle-timeout").length === 1);
  const h2 = makeRoom(), dev2 = await makeDevice(), w = addSocket(h2, "u2");
  await send(h2.room, w, await joinMsg(dev2, "میزبان", { settings: { e2ee: false } }));
  const auth = (action) => h2.room.fetch(new Request("https://room/api-auth", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: w.att.id, token: w.att.token, action }) }));
  let sessions = 0;
  for (let i = 0; i < 11; i++) if ((await auth("session")).ok) sessions++;
  check("session cap allows repeated e2ee toggles then caps", sessions === 10);
}

// (9) attachment اتاق ۸نفره زیر ۲۰۴۸ بایت
{
  const h = makeRoom();
  const now = Date.now();
  const worst = {
    id: crypto.randomUUID(), src: "a".repeat(32), room: ROOM,
    name: "نام‌بلند‌بیست‌وچهارحرفی‌است", token: crypto.randomUUID(),
    tokenExp: now + 21600000, sessionId: crypto.randomUUID(),
    tracks: ["audio", "video", "screen"].map((slot) => ({ mid: "12", slot })),
    subscribed: Array.from({ length: 21 }, (_, i) => "abcdef0123456789".slice(0, 16)),
    subMids: Array.from({ length: 21 }, () => "12"),
    host: true, handUp: true, approved: true, plainConsent: false, media: true,
    state: { micOn: true, camOn: true, audioOnly: false, sharing: true },
    joinedAt: now, lastAccrue: now, deadline: 0,
    e2eePub: { kty: "EC", crv: "P-256", x: "A".repeat(43), y: "B".repeat(43) },
    e2eeFp: "abcd-1234-ef56-7890-abcd-1234",
    identityPub: { kty: "EC", crv: "P-256", x: "C".repeat(43), y: "D".repeat(43) },
    identityFp: "abcd-1234-ef56-7890-abcd-1234",
    identitySig: "E".repeat(86), identityNonce: "F".repeat(22), identityTs: now,
    e2eePlain: false, e2eeCapable: true,
    chatTimes: Array(20).fill(now), epochTimes: Array(120).fill(now),
    lockedTimes: Array(180).fill(now), iceTimes: Array(20).fill(now),
  };
  let maxBytes = 0;
  for (let i = 0; i < 8; i++) {
    const ws = addSocket(h, "att-" + i);
    const stored = h.room.setAtt(ws, JSON.parse(JSON.stringify(worst)));
    maxBytes = Math.max(maxBytes,
      Buffer.byteLength(JSON.stringify(stored), "utf8"));
  }
  console.log("  worst attachment JSON bytes:", maxBytes);
  check("worst-case attachment at 8 peers under 2048 bytes", maxBytes < 2048);
  check("rate arrays stripped from attachment",
    !("epochTimes" in h.sockets[0].att) && !("lockedTimes" in h.sockets[0].att));
}

// (10) پین کلاینت رفتاری (استخراج توابع واقعی صفحه)
{
  const pinSrc = src.slice(src.indexOf("// --- پین پایدار هویت همتایان"),
    src.indexOf("function ensurePeer(peer) {"));
  const store = new Map();
  const localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };
  const api = new Function("localStorage", "room", "cleanName", "KhrasE2EE",
    pinSrc + "; return { pinStatusFor, trustPin, verifyPeerJoinSig };")(
    localStorage, ROOM, (n) => String(n || "").trim(), core);
  const d1 = await makeDevice(), d2 = await makeDevice();
  check("pin: first sight check read-only, trust stores",
    api.pinStatusFor("مهمان", d1.identityPub, false).changed === false &&
    api.pinStatusFor("مهمان", d2.identityPub, false).changed === false &&
    (api.trustPin("مهمان", d1.identityPub, false),
     api.pinStatusFor("مهمان", d1.identityPub, false).changed === false));
  check("pin: changed identity for same room+name flagged",
    api.pinStatusFor("مهمان", d2.identityPub, false).changed === true);
  api.trustPin("مهمان", d2.identityPub, false);
  check("pin: explicit trust updates record",
    api.pinStatusFor("مهمان", d2.identityPub, false).changed === false);
  const msg = await joinMsg(d1, "مهمان");
  const peer = { name: "مهمان", e2eeCapable: true, e2eePlain: false,
    e2eePub: d1.ecdhPub, identityPub: d1.identityPub,
    identitySig: msg.identitySig, identityNonce: msg.identityNonce,
    identityTs: msg.identityTs };
  check("pin: peer join sig verified in client code",
    await api.verifyPeerJoinSig(peer) === true &&
    await api.verifyPeerJoinSig({ ...peer, identityPub: d2.identityPub }) === false);
}

// (11) رضایت تنظیمات رفتاری (استخراج تابع واقعی صفحه)
{
  const fnSrc = src.slice(src.indexOf("var offConsent = false;"),
    src.indexOf("function currentSettings() {"));
  async function runConsent(answer, sigInfo, hostPub) {
    const events = [];
    const env = {
      roomSettings: { e2ee: true, publicRoom: false, locked: false },
      isHost: false, joinedRoom: true, hostId: "host1", room: ROOM,
      peers: new Map([["host1", { identityPub: hostPub, identityChanged: false }]]),
      KhrasE2EE: core, epochStale: false, leaving: false,
      applyRoomSettings(s) { Object.assign(env.roomSettings, s); events.push("apply"); },
      onE2eeToggled(v) { events.push("toggle:" + v); },
      syncE2eeBadge() {}, scheduleRotate() { events.push("rotate"); },
      workerPost() {}, setStatusKey(k) { events.push("status:" + k); },
      askPlainContinue: async () => answer,
      lobbyUrl: () => "/?room=" + ROOM,
      location: { set href(v) { events.push("leave:" + v); } },
    };
    const fn = new Function(...Object.keys(env),
      fnSrc + "; return applySettingsWithConsent;")(...Object.values(env));
    await fn({ e2ee: false, publicRoom: false, locked: false }, sigInfo);
    return { env, events };
  }
  const declined = await runConsent(false, null, null);
  check("consent: declining e2ee-off leaves, settings unchanged",
    declined.env.roomSettings.e2ee === true &&
    declined.events.some((e) => e.startsWith("leave:")));
  const accepted = await runConsent(true, null, null);
  check("consent: accepting e2ee-off applies and rebuilds",
    accepted.env.roomSettings.e2ee === false &&
    accepted.events.includes("toggle:false"));
  const hostDev = await makeDevice();
  const bad = await runConsent(true,
    { sig: "A".repeat(86), nonce: "B".repeat(22), ts: Date.now() },
    hostDev.identityPub);
  check("consent: bad host settings signature blocks toggle",
    bad.env.roomSettings.e2ee === true &&
    bad.events.includes("status:settingsBad"));
}

// (12) CSP و مسیرهای خارجی
{
  const page = await worker.fetch(new Request("https://x/"), makeEnv(), {});
  const csp = page.headers.get("content-security-policy") || "";
  check("CSP script/style without unsafe-inline",
    csp.includes("script-src 'self'") && csp.includes("style-src 'self'") &&
    !csp.includes("unsafe-inline"));
  for (const path of ["/app.js", "/app.css", "/boot.js", "/e2ee-core.js"]) {
    const res = await worker.fetch(new Request("https://x" + path), makeEnv(), {});
    const text = await res.text();
    let syntaxOk = true;
    if (path.endsWith(".js")) {
      try { new Function(text); } catch (e) { syntaxOk = false; }
    }
    check("external asset served + valid syntax " + path,
      res.status === 200 && text.length > 10 && syntaxOk);
  }
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

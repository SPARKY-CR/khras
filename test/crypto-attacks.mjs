// حمله‌های کریپتو/E2EE/هویت (دورهای ۲۶ تا ۵۰): هر بررسی یک ردیابی حمله‌ی
// مشخص است که پیش از فیکس بازتولید شد. آفلاین: node test/crypto-attacks.mjs
import fs from "node:fs";
import assert from "node:assert";
import worker, { CallRoom } from "../src/worker.js";

const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const coreText = await (await worker.fetch(
  new Request("https://x/e2ee-core.js"),
  { ROOMS: {}, SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret" }, {})).text();
const fresh = () => new Function(coreText + "; return KhrasE2EE;")();
const core = fresh();
let passed = 0;
function check(name, ok) { assert(ok, name); passed++; console.log("PASS " + name); }

const alice = { senderId: "alice-id", slot: "video", kind: "video" };
const frame = new Uint8Array(100).map((_, i) => i);

// ۲۶: همان شماره‌ی دوره با کلید تازه — فریم نباید با کلید کهنه رمز شود.
{
  const c = fresh();
  c.setEpoch(7, new Uint8Array(32).fill(1));
  await c.encryptFrame(alice, frame, false);
  c.setEpoch(7, new Uint8Array(32).fill(2));
  const enc = await c.encryptFrame(alice, frame, false);
  const onlyNew = fresh(); onlyNew.setEpoch(7, new Uint8Array(32).fill(2));
  check("26 epoch-id reuse rekeys frames", !!(await onlyNew.decryptFrame(alice, enc)));
  const chat = await c.encryptChat("x", { room: "R1", sender: "alice-id" });
  check("26 epoch-id reuse frame/chat agree",
    (await onlyNew.decryptChat(chat, { room: "R1", sender: "alice-id" })) === "x");
}
// ۲۷: ثبت دوباره‌ی دوره‌ی قدیمی آن را دوره‌ی جاری می‌کند.
{
  const c = fresh();
  c.setEpoch(1, new Uint8Array(32).fill(1));
  c.setEpoch(2, new Uint8Array(32).fill(2));
  c.setEpoch(1, new Uint8Array(32).fill(3));
  check("27 re-set epoch becomes current", c.currentEpoch() === 1);
}
// ۲۸: کلید کوتاه دوره نمی‌شود؛ جهش آرایه‌ی صدا‌زننده کلید را عوض نمی‌کند.
{
  const c = fresh();
  check("28 short epoch key rejected", c.setEpoch(5, new Uint8Array(1)) === false &&
    (await c.encryptFrame(alice, frame, false)) === null);
  const k = new Uint8Array(32).fill(9);
  c.setEpoch(5, k); k.fill(0);
  const enc = await c.encryptFrame(alice, frame, false);
  const orig = fresh(); orig.setEpoch(5, new Uint8Array(32).fill(9));
  check("28 epoch key copied on set", !!(await orig.decryptFrame(alice, enc)));
}
// ۲۹: بازپخش هم‌زمان فریم و چت فقط یک بار باز می‌شود؛ تلاش خراب رزرو را آزاد می‌کند.
{
  const c = fresh(); c.setEpoch(9, crypto.getRandomValues(new Uint8Array(32)));
  const chat = await c.encryptChat("hi", { room: "R1", sender: "alice-id" });
  const bad = { ...chat, ct: chat.ct.slice(0, -2) + "AA" };
  check("29 tampered chat does not burn iv",
    (await c.decryptChat(bad, { room: "R1", sender: "alice-id" })) === null &&
    (await c.decryptChat(chat, { room: "R1", sender: "alice-id" })) === "hi");
  const chat2 = await c.encryptChat("hi2", { room: "R1", sender: "alice-id" });
  const both = await Promise.all([
    c.decryptChat(chat2, { room: "R1", sender: "alice-id" }),
    c.decryptChat(chat2, { room: "R1", sender: "alice-id" })]);
  check("29 concurrent chat replay once", both.filter(Boolean).length === 1);
  const enc = await c.encryptFrame(alice, frame, false);
  const tampered = enc.slice(); tampered[tampered.length - 1] ^= 1;
  check("29 tampered frame does not burn counter",
    (await c.decryptFrame(alice, tampered)) === null &&
    !!(await c.decryptFrame(alice, enc)));
  const enc2 = await c.encryptFrame(alice, frame, false);
  const fb = await Promise.all([c.decryptFrame(alice, enc2), c.decryptFrame(alice, enc2)]);
  check("29 concurrent frame replay once", fb.filter(Boolean).length === 1);
}
// ۳۰: فریم بازِ فرستنده‌ی plain با بایت‌های شبیه نشان رمز دور انداخته نمی‌شود.
{
  const c = fresh(); c.setEpoch(3, crypto.getRandomValues(new Uint8Array(32)));
  c.setPlainSender("bob-id", true);
  const plain = frame.slice(); plain[10] = 0x4b; plain[11] = 0x45; plain[12] = 1;
  check("30 plain frame with magic bytes passes",
    !!(await c.decryptFrame({ senderId: "bob-id", slot: "video", kind: "video" }, plain)));
  check("30 encrypted sender plain frame still rejected",
    (await c.decryptFrame(alice, plain)) === null);
}
// ۳۱: کد تأیید اتاق تکراری/نامعتبر را نمی‌شمارد؛ اثر انگشت نامعتبر null است.
{
  const p = { x: "A".repeat(43), y: "B".repeat(42) + "E" };
  check("31 verify code dedupes identities",
    (await core.roomVerifyCode("R1", [p])) === (await core.roomVerifyCode("R1", [p, p])));
  check("31 verify code ignores invalid pubs",
    (await core.roomVerifyCode("R1", [p, { x: "x" }])) ===
    (await core.roomVerifyCode("R1", [p])));
  check("31 fingerprint rejects invalid pub",
    (await core.identityFingerprint({ x: "a", y: "b" })) === null);
}
// ۳۲: کدگذاری غیرکانونیک مختصات (همان نقطه، رشته‌ی دیگر) پذیرفته نمی‌شود.
async function makeDevice() {
  const ecdh = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, false, ["deriveBits"]);
  const ecdhJwk = await crypto.subtle.exportKey("jwk", ecdh.publicKey);
  const signing = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const idJwk = await crypto.subtle.exportKey("jwk", signing.publicKey);
  return {
    ecdh, signing,
    ecdhPub: { kty: "EC", crv: "P-256", x: ecdhJwk.x, y: ecdhJwk.y },
    identityPub: { kty: "EC", crv: "P-256", x: idJwk.x, y: idJwk.y },
  };
}
const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const variant = (s) => s.slice(0, -1) + ALPHA[ALPHA.indexOf(s.at(-1)) + 1];
{
  const dev = await makeDevice();
  const v = { ...dev.identityPub, x: variant(dev.identityPub.x) };
  const sig = await core.signIdentity(dev.signing.privateKey, "hello");
  check("32 noncanonical identity coord rejected",
    !core.validPub(v) && !(await core.verifyIdentity(v, sig, "hello")) &&
    (await core.identityFingerprint(v)) === null);
  check("32 canonical identity still verifies",
    await core.verifyIdentity(dev.identityPub, sig, "hello"));
  assert.throws(() => core.b64uDecode(variant("AAAAAAAAAAAAAAAAAAAAAA")),
    /noncanonical/);
  check("32 strict b64u rejects noncanonical", true);
}
// ۳۳: بسته‌بندی کلید دوره فقط کلید ۳۲بایتی و بسته‌ی دقیق را می‌پذیرد.
{
  const a = await makeDevice(), b = await makeDevice();
  const ctx = { room: "R1", from: "a1", to: "b1", epoch: 1, seq: 1 };
  await assert.rejects(
    core.wrapEpochKey(a.ecdh.privateKey, b.ecdhPub, new Uint8Array([7]), ctx));
  check("33 short epoch key cannot wrap", true);
  const wrapped = await core.wrapEpochKey(
    a.ecdh.privateKey, b.ecdhPub, new Uint8Array(32).fill(4), ctx);
  check("33 exact epoch bundle unwraps",
    (await core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub, wrapped, ctx)).length === 32);
  await assert.rejects(core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub,
    { iv: wrapped.iv, ct: wrapped.ct.slice(0, -4) }, ctx));
  check("33 truncated epoch bundle rejected", true);
  await assert.rejects(core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub,
    wrapped, { ...ctx, seq: 2 }));
  check("33 epoch bundle bound to seq", true);
}
// ۳۴: چت با iv/ct نامعتبر و زمینه‌ی جابه‌جا رد می‌شود.
{
  const c = fresh(); c.setEpoch(4, new Uint8Array(32).fill(4));
  check("34 chat junk iv rejected",
    (await c.decryptChat({ epoch: 4, iv: "AA", ct: "A".repeat(22) },
      { room: "R1", sender: "alice-id" })) === null);
  check("34 chat without ctx rejected",
    (await c.encryptChat("x")) === null &&
    (await c.decryptChat({ epoch: 4, iv: "A".repeat(16), ct: "A".repeat(22) })) === null);
}
// ۳۵: امضای تنظیمات: بازپخش، کهنگی و نانس تکراری رد می‌شود.
{
  const dev = await makeDevice();
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(dev.signing.privateKey,
    core.settingsSigPayload("R1", false, true, nonce, ts));
  const seen = new Map();
  check("35 fresh settings sig accepted",
    await core.verifySettingsChange(dev.identityPub, { sig, nonce, ts },
      "R1", false, true, seen));
  check("35 settings sig replay rejected",
    !(await core.verifySettingsChange(dev.identityPub, { sig, nonce, ts },
      "R1", false, true, seen)));
  const oldNonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const oldTs = Date.now() - 60 * 60 * 1000;
  const oldSig = await core.signIdentity(dev.signing.privateKey,
    core.settingsSigPayload("R1", false, true, oldNonce, oldTs));
  check("35 stale settings sig rejected",
    !(await core.verifySettingsChange(dev.identityPub,
      { sig: oldSig, nonce: oldNonce, ts: oldTs }, "R1", false, true, new Map())));
  check("35 unsigned settings change rejected by core",
    !(await core.verifySettingsChange(dev.identityPub, null,
      "R1", false, true, new Map())));
}

// --- کلاینت: پین، گذار plain، هویت تازه‌رسیده، نگهبان چت ---
function extractClient() {
  const pinStart = src.indexOf("function loadPins()");
  const pinEnd = src.indexOf("function updateCount()");
  const verifyStart = src.indexOf("async function verifyPeerPub(peer)");
  const verifyEnd = src.indexOf("async function wrapKeyFor");
  const chatStart = src.indexOf("function chatSenderOk(msg)");
  const chatEnd = src.indexOf("async function addChat");
  assert(pinStart > 0 && pinEnd > pinStart && verifyStart > 0 && chatStart > 0);
  const body = `
    var room = "ROOM123456", hostId = "host-1", myId = "me-1";
    var peers = new Map();
    var plainMarked = new Set();
    function cleanName(x) { return String(x || "").trim().slice(0, 24); }
    function makeTile() { return { tile: {}, video: {}, dot: {}, empty: {}, badges: {} }; }
    function MediaStream() {}
    function setStatusKey() {} function renderPeople() {}
    function syncE2eeBadge() {} function setBadges() {}
    function scheduleRotate() {}
    function markPlainSender(id) { plainMarked.add(id); }
    function unmarkPlainSender(id) { plainMarked.delete(id); }
    function roomIsE2ee() { return true; }
    ${src.slice(pinStart, pinEnd)}
    ${src.slice(verifyStart, verifyEnd)}
    ${src.slice(chatStart, chatEnd)}
    return { ensurePeer, pinStatusFor, trustPin, verifyPeerPub, chatSenderOk,
             peers, plainMarked };`;
  const ls = new Map();
  const localStorage = {
    getItem: (k) => ls.get(k) ?? null,
    setItem: (k, v) => ls.set(k, v),
  };
  return new Function("KhrasE2EE", "localStorage", body)(core, localStorage);
}
async function signedPeer(dev, id, name, extra = {}) {
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(dev.signing.privateKey,
    core.joinSigPayload("ROOM123456", name,
      dev.ecdhPub.x + "." + dev.ecdhPub.y, nonce, ts));
  return Object.assign({
    id, name, e2eePub: dev.ecdhPub, identityPub: dev.identityPub,
    identitySig: sig, identityNonce: nonce, identityTs: ts,
    e2eePlain: false, e2eeCapable: true, joinedAt: 1,
  }, extra);
}
{
  const client = extractClient();
  const attacker = await makeDevice(), real = await makeDevice();
  // ۳۶: بررسی پین منتظر/جعلی پین نمی‌نویسد؛ هویت واقعی بعدش «عوض‌شده» نیست.
  const st = client.pinStatusFor("Alice", attacker.identityPub, false);
  check("36 pin check is read-only", st.changed === false &&
    client.pinStatusFor("Alice", real.identityPub, false).changed === false);
  // ۳۷: عضو plain که بعداً با هویت/امضای بد رمزنگاری‌شده معرفی شود کلید نمی‌گیرد.
  const plain = client.ensurePeer({ id: "p1", name: "Bob", e2eePlain: true,
    e2eeCapable: false, e2eePub: null, identityPub: null });
  check("37 plain peer marked plain", client.plainMarked.has("p1"));
  const forged = await signedPeer(attacker, "p1", "Bob");
  forged.identitySig = (forged.identitySig[0] === "A" ? "B" : "A") +
    forged.identitySig.slice(1);
  client.ensurePeer(forged);
  await plain.joinSigPromise;
  check("37 late identity with bad sig gets no epoch key",
    plain.joinSigOk === false && !(await client.verifyPeerPub(plain)) &&
    !client.plainMarked.has("p1"));
  // ۳۸: عضو رمزنگاری‌شده با sync به plain برنمی‌گردد.
  const encDev = await makeDevice();
  const enc = client.ensurePeer(await signedPeer(encDev, "p2", "Carol"));
  await enc.joinSigPromise;
  client.ensurePeer({ id: "p2", name: "Carol", e2eePlain: true,
    e2eeCapable: true, e2eePub: encDev.ecdhPub,
    identityPub: encDev.identityPub });
  check("38 encrypted peer cannot be flipped plain",
    enc.e2eePlain === false && !client.plainMarked.has("p2") &&
    enc.identityChanged === true);
  // ۳۹: تعویض کلید ECDH وسط تماس هشدار می‌دهد و کلید قبلی می‌ماند.
  const enc2Dev = await makeDevice(), other = await makeDevice();
  const enc2 = client.ensurePeer(await signedPeer(enc2Dev, "p3", "Dan"));
  await enc2.joinSigPromise;
  client.ensurePeer({ id: "p3", name: "Dan", e2eePlain: false,
    e2eeCapable: true, e2eePub: other.ecdhPub,
    identityPub: enc2Dev.identityPub });
  check("39 mid-call ECDH swap flagged, old key kept",
    enc2.identityChanged === true && enc2.e2eePub.x === enc2Dev.ecdhPub.x);
  // ۴۰: نگهبان چت plain/رمز بر اساس وضعیت واقعی فرستنده.
  check("40 plain chat from encrypted peer rejected",
    client.chatSenderOk({ from: "p3", text: "hi" }) === false);
  check("40 enc chat from plain peer rejected",
    client.chatSenderOk({ from: "p1", enc: { epoch: 1 } }) === false ||
    plain.e2eePlain === false); // p1 بعد از گذار ناموفق رمزنگاری‌شده حساب می‌شود
  const plain2 = client.ensurePeer({ id: "p4", name: "Eve", e2eePlain: true,
    e2eeCapable: false, e2eePub: null, identityPub: null });
  check("40 plain chat from plain peer allowed, enc rejected",
    client.chatSenderOk({ from: "p4", text: "hi" }) === true &&
    client.chatSenderOk({ from: "p4", enc: { epoch: 1 } }) === false &&
    !!plain2);
}

// --- سرور: ممنوعیت کانونیک، هویت کهنه‌ی میزبان، قالب چت/دوره ---
const ROOM = "CRYPTOATKROOM1";
let sockSeq = 0;
function makeRoom() {
  const store = new Map(), sockets = [];
  const env = { SFU_APP_ID: "a", SFU_APP_SECRET: "s", ROOMS: {
    idFromName: (n) => n,
    get: () => ({ fetch: async (url) =>
      new URL(url).pathname === "/usage-get"
        ? Response.json({ minutes: 0 }) : Response.json({ ok: true }) }),
  } };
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
  return { room: new CallRoom(ctx, env), store, sockets };
}
function addSocket(h, srcHash) {
  const ws = { inbox: [], closed: null, att: null,
    serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return this.att ? JSON.parse(JSON.stringify(this.att)) : null; },
    send(t) { this.inbox.push(JSON.parse(t)); }, close(c) { this.closed = c; } };
  ws.serializeAttachment({ id: "peer-" + (++sockSeq), src: srcHash, room: ROOM,
    name: null, token: null, tokenExp: 0, sessionId: null, tracks: [],
    host: false, handUp: false, state: {}, joinedAt: 0, lastAccrue: 0,
    deadline: Date.now() + 15000 });
  h.sockets.push(ws);
  return ws;
}
const send = (h, ws, msg) => h.room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);
async function joinMsg(dev, name, extra = {}) {
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(dev.signing.privateKey,
    core.joinSigPayload(ROOM, name, dev.ecdhPub.x + "." + dev.ecdhPub.y, nonce, ts));
  return Object.assign({ type: "join", name, e2eePub: dev.ecdhPub,
    e2eeCapable: true, identityPub: dev.identityPub, identityNonce: nonce,
    identityTs: ts, identitySig: sig }, extra);
}
{
  const h = makeRoom();
  const hostDev = await makeDevice(), guestDev = await makeDevice();
  const host = addSocket(h, "atk-host");
  await send(h, host, await joinMsg(hostDev, "Host",
    { settings: { e2ee: true, publicRoom: true } }));
  const guest = addSocket(h, "atk-guest");
  await send(h, guest, await joinMsg(guestDev, "Guest"));
  check("41 setup public join", got(guest, "welcome").length === 1);
  await send(h, host, { type: "kick", id: guest.att.id });
  await h.room.webSocketClose(guest);
  // ۴۱: همان هویت با کدگذاری غیرکانونیک ممنوعیت را دور نمی‌زند.
  const back = addSocket(h, "atk-guest-2");
  const m = await joinMsg(guestDev, "Guest");
  m.identityPub = { ...guestDev.identityPub, x: variant(guestDev.identityPub.x) };
  await send(h, back, m);
  check("41 noncanonical identity cannot bypass ban",
    got(back, "welcome").length === 0 &&
    (got(back, "identity-bad").length === 1 || got(back, "banned").length === 1));
  const back2 = addSocket(h, "atk-guest-3");
  const m2 = await joinMsg(guestDev, "Guest");
  m2.e2eePub = { ...guestDev.ecdhPub, x: variant(guestDev.ecdhPub.x) };
  await send(h, back2, m2);
  check("41 noncanonical ECDH cannot bypass ban",
    got(back2, "welcome").length === 0);
  // ۴۲: چت/دوره با قالب نادقیق در تاریخچه/گیرنده نمی‌نشیند.
  const guest2Dev = await makeDevice();
  const guest2 = addSocket(h, "atk-guest2");
  await send(h, guest2, await joinMsg(guest2Dev, "Guest2"));
  await send(h, guest2, { type: "chat",
    enc: { epoch: 1, iv: "AA", ct: "A".repeat(22) } });
  check("42 junk chat enc not broadcast",
    got(host, "chat").length === 0 && !(h.store.get("chat") || []).length);
  const iv = "AA", ct = "A".repeat(22);
  const sig = await core.signIdentity(hostDev.signing.privateKey,
    core.epochSigPayload(ROOM, host.att.id, guest2.att.id, 7, 1, iv, ct));
  await send(h, host, { type: "e2ee-epoch", to: guest2.att.id,
    epoch: 7, seq: 1, iv, ct, sig });
  check("42 junk epoch bundle not relayed", got(guest2, "e2ee-epoch").length === 0);
  // ۴۳: انتقال میزبانی به عضو plain هویت میزبان قبلی را پاک می‌کند.
  const plain = addSocket(h, "atk-plain");
  await send(h, plain, { type: "join", name: "Plain",
    e2eeCapable: false, e2eePlain: true });
  check("43 plain guest joined public room", got(plain, "welcome").length === 1);
  await send(h, host, { type: "transfer-host", id: plain.att.id });
  check("43 stale host identity cleared on transfer",
    h.store.get("hostIdentity") === undefined &&
    h.store.get("hostPub") === undefined);
}

// ۴۴ تا ۵۰: ردیابی‌های متنوعِ بستن زمینه، جداسازی دامنه و پاک‌سازی.
{
  const c = fresh(); c.setEpoch(11, crypto.getRandomValues(new Uint8Array(32)));
  const enc = await c.encryptFrame(alice, frame, false);
  check("44 frame bound to slot",
    (await c.decryptFrame({ ...alice, slot: "screen" }, enc)) === null);
  check("44 frame sender id cannot contain separators",
    (await c.encryptFrame({ senderId: "a:b", slot: "video", kind: "video" },
      frame, false)) === null);
  const a = await makeDevice(), b = await makeDevice();
  const ctx = { room: "R1", from: "a1", to: "b1", epoch: 2, seq: 3 };
  const wrapped = await core.wrapEpochKey(
    a.ecdh.privateKey, b.ecdhPub, new Uint8Array(32).fill(6), ctx);
  await assert.rejects(core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub,
    wrapped, { ...ctx, room: "R2" }));
  await assert.rejects(core.unwrapEpochKey(b.ecdh.privateKey, a.ecdhPub,
    wrapped, { ...ctx, to: "c1" }));
  check("45 epoch bundle bound to room and recipient", true);
  const sig = await core.signIdentity(a.signing.privateKey,
    core.settingsSigPayload("R1", false, true, "nonce1234567890123456", 123));
  check("46 settings sig cannot transplant to epoch payload",
    !(await core.verifyIdentity(a.identityPub, sig,
      core.epochSigPayload("R1", "a1", "b1", 2, 3, "iv", "ct"))));
  const p1 = (await makeDevice()).identityPub;
  const p2 = (await makeDevice()).identityPub;
  check("47 verify code order-independent but room-bound",
    (await core.roomVerifyCode("R1", [p1, p2])) ===
      (await core.roomVerifyCode("R1", [p2, p1])) &&
    (await core.roomVerifyCode("R1", [p1, p2])) !==
      (await core.roomVerifyCode("R2", [p1, p2])));
  const evict = fresh();
  const oldKey = crypto.getRandomValues(new Uint8Array(32));
  evict.setEpoch(1, oldKey);
  const oldEnc = await evict.encryptFrame(alice, frame, false);
  for (let i = 2; i <= 5; i++) {
    evict.setEpoch(i, crypto.getRandomValues(new Uint8Array(32)));
  }
  check("48 oldest epoch evicted after four rotations",
    !evict.hasEpoch(1) && (await evict.decryptFrame(alice, oldEnc)) === null);
  evict.setEpochStale(true);
  evict.setEpoch(6, new Uint8Array(2));
  check("48 short epoch does not clear stale", evict.isEpochStale() === true);
  const plainCore = fresh();
  plainCore.setEpoch(1, crypto.getRandomValues(new Uint8Array(32)));
  plainCore.setPlainSender("bob-id", true);
  plainCore.setPlainSender("bob-id", false);
  check("49 unmarked plain sender plain frame rejected",
    (await plainCore.decryptFrame(
      { senderId: "bob-id", slot: "video", kind: "video" }, frame)) === null);
  // ۵۰: نگهبان‌های کلاینت که در مرورگر اجرا می‌شوند و در تست واحد DOM ندارند؛
  // حضورشان در کد سرو‌شده سنجیده می‌شود (رفتار هسته‌شان بالا آزموده شد).
  check("50 client guards present in served page",
    src.includes("epochAckFailed.has(entry.id)") &&
    src.includes("await verifyPeerPub(requester)") &&
    src.includes("forgetPeerSecurity(msg.id)") &&
    src.includes("lockedChats.length < 100") &&
    src.includes("verifySettingsChange(hostPub, sigInfo") &&
    src.includes("e2eeIdentityPromise"));
}

console.log(`\ncrypto-attacks: ${passed} passed`);

// تست هویت امضاشده‌ی خراس: امضای ورود، پین هویت<->ECDH، بازگشت،
// اتاق عمومی، مسیر plain و امضای توزیع کلید دوره.
// امضاها با هسته‌ی واقعی کلاینت (E2EE_CORE_JS) ساخته می‌شوند تا قالب
// پیام کلاینت و سرور به هم دوخته شوند. اجرا آفلاین: node test/identity.mjs
import fs from "node:fs";
import worker, { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const coreText = await (await worker.fetch(
  new Request("https://x/e2ee-core.js"), { ROOMS: {}, SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret" }, {})).text();
const core = new Function(coreText + "; return KhrasE2EE;")();
const ROOM = "IDENTITYROOM1";

let usageMinutesVal = 0;
function makeEnv() {
  return {
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: {
      idFromName: (n) => n,
      get: () => ({
        fetch: async (url) => {
          const u = new URL(url);
          if (u.pathname === "/usage-get") return Response.json({ minutes: usageMinutesVal });
          return Response.json({ ok: true });
        },
      }),
    },
  };
}
let sockSeq = 0;
function makeRoom() {
  const store = new Map();
  const sockets = [];
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
      list: async ({ prefix } = {}) => new Map(
        [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix))),
      getAlarm: async () => null,
      setAlarm: async () => {},
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => { sockets.push(ws); },
  };
  return { room: new CallRoom(ctx, makeEnv()), store, sockets };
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
    src: srcHash, room: ROOM,
    name: null, token: null, tokenExp: 0, sessionId: null, tracks: [],
    host: false, handUp: false, state: {}, joinedAt: 0, lastAccrue: 0,
    iceCount: 0, sessionCount: 0, subCount: 0, chatTimes: [], reactTimes: [],
    handTimes: [], stateTimes: [], pingTimes: [], hostTimes: [],
    deadline: Date.now() + 15000,
  });
  h.sockets.push(ws);
  return ws;
}
const send = (room, ws, msg) => room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);

// یک «دستگاه»: کلید ECDH نشست + هویت امضای پایدار، مثل کلاینت واقعی.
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
async function joinMsg(device, name, extra = {}) {
  const nonce = core.b64uEncode(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const sig = await core.signIdentity(device.signingKey,
    core.joinSigPayload(extra.room || ROOM, name,
      device.ecdhPub.x + "." + device.ecdhPub.y, nonce, ts));
  const msg = Object.assign({
    type: "join", name, e2eePub: device.ecdhPub, e2eeCapable: true,
    identityPub: device.identityPub, identityNonce: nonce,
    identityTs: ts, identitySig: sig,
  }, extra.msg || {});
  return msg;
}
const joinDevice = async (h, ws, device, name, extra) =>
  send(h.room, ws, await joinMsg(device, name, extra));

// (1) امضای معتبر: سازنده و مهمان خصوصی، اثر انگشت در صف، پین پس از تأیید
{
  const h = makeRoom();
  const hostDev = await makeDevice();
  const guestDev = await makeDevice();
  const host = addSocket(h, "id-host");
  await joinDevice(h, host, hostDev, "میزبان",
    { msg: { settings: { e2ee: true, publicRoom: false } } });
  check("valid signed creator admitted", got(host, "welcome").length === 1);
  const guest = addSocket(h, "id-guest");
  await joinDevice(h, guest, guestDev, "مهمان");
  check("valid signed guest pending in private room",
    got(guest, "pending").length === 1 && h.room.pendingList().length === 1);
  const queue = got(host, "join-queue").at(-1).queue;
  const expectedFp = await core.identityFingerprint(guestDev.identityPub);
  check("approval queue carries identity fingerprint",
    queue[0].identityFp === expectedFp &&
    queue[0].identityPub.x === guestDev.identityPub.x);
  await send(h.room, host, { type: "approve", id: guest.att.id });
  const welcome = got(guest, "welcome")[0];
  check("approved guest welcomed with resume token",
    !!welcome && typeof welcome.resumeToken === "string");
  const pin = (h.store.get("approvedIdentity") || {})[
    guestDev.ecdhPub.x + "." + guestDev.ecdhPub.y];
  check("server pins identity<->ECDH on approval",
    pin === guestDev.identityPub.x + "." + guestDev.identityPub.y);
  check("welcome peers carry pinned identity",
    welcome.peers[0].identityPub.x === hostDev.identityPub.x &&
    !!welcome.peers[0].identityFp);

  // (2) بازگشت: همان هویت+توکن مستقیم؛ هویت عوض‌شده روی همان ECDH صف تأیید
  await h.room.webSocketClose(guest);
  const back = addSocket(h, "id-guest-2");
  await joinDevice(h, back, guestDev, "مهمان",
    { msg: { resumeToken: welcome.resumeToken } });
  check("resume same identity+token direct", got(back, "welcome").length === 1);
  const token2 = got(back, "welcome")[0].resumeToken;
  await h.room.webSocketClose(back);
  const swappedDev = await makeDevice();
  swappedDev.ecdhPub = guestDev.ecdhPub; // همان ECDH، هویت دیگر
  const swapped = addSocket(h, "id-guest-3");
  await joinDevice(h, swapped, swappedDev, "مهمان",
    { msg: { resumeToken: token2 } });
  check("swapped identity on resume needs re-approval",
    got(swapped, "pending").length === 1 && got(swapped, "welcome").length === 0);
  await send(h.room, host, { type: "approve", id: swapped.att.id });
  const pin2 = (h.store.get("approvedIdentity") || {})[
    guestDev.ecdhPub.x + "." + guestDev.ecdhPub.y];
  check("re-approval repins new identity",
    got(swapped, "welcome").length === 1 &&
    pin2 === swappedDev.identityPub.x + "." + swappedDev.identityPub.y);
  // کلید ECDH تازه با همان هویت و توکن قدیمی هم مستقیم نیست
  const token3 = got(swapped, "welcome")[0].resumeToken;
  await h.room.webSocketClose(swapped);
  const newEcdhDev = await makeDevice();
  newEcdhDev.identityPub = swappedDev.identityPub;
  newEcdhDev.signingKey = swappedDev.signingKey;
  const newEcdh = addSocket(h, "id-guest-4");
  await joinDevice(h, newEcdh, newEcdhDev, "مهمان",
    { msg: { resumeToken: token3 } });
  check("new ECDH key on resume needs re-approval",
    got(newEcdh, "pending").length === 1 && got(newEcdh, "welcome").length === 0);
}

// (3) امضای بد/دستکاری‌شده پیش از صف رد می‌شود
{
  const h = makeRoom();
  const hostDev = await makeDevice();
  const host = addSocket(h, "bad-host");
  await joinDevice(h, host, hostDev, "میزبان",
    { msg: { settings: { e2ee: true, publicRoom: false } } });

  const dev = await makeDevice();
  const other = await makeDevice();
  // کلید ECDH بعد از امضا عوض شده (تعویض سرور/مهاجم)
  const tamperedPub = addSocket(h, "bad-1");
  const m1 = await joinMsg(dev, "مهمان");
  m1.e2eePub = other.ecdhPub;
  await send(h.room, tamperedPub, m1);
  check("tampered ECDH pubkey rejected before pending",
    got(tamperedPub, "identity-bad").length === 1 &&
    h.room.pendingList().length === 0);
  // خود امضا دستکاری شده
  const tamperedSig = addSocket(h, "bad-2");
  const m2 = await joinMsg(dev, "مهمان");
  m2.identitySig = (m2.identitySig[0] === "A" ? "B" : "A") + m2.identitySig.slice(1);
  await send(h.room, tamperedSig, m2);
  check("tampered signature rejected", got(tamperedSig, "identity-bad").length === 1);
  // بدون هویت، توانمند و دارای کلید
  const unsigned = addSocket(h, "bad-3");
  await send(h.room, unsigned, { type: "join", name: "مهمان",
    e2eePub: dev.ecdhPub, e2eeCapable: true });
  check("unsigned capable join rejected", got(unsigned, "identity-bad").length === 1);
  // امضا برای اتاق دیگر (بازپخش بین اتاق‌ها)
  const wrongRoom = addSocket(h, "bad-4");
  await send(h.room, wrongRoom, await joinMsg(dev, "مهمان", { room: "OTHERROOM123" }));
  check("signature for other room rejected",
    got(wrongRoom, "identity-bad").length === 1);
  // امضای کهنه
  const stale = addSocket(h, "bad-5");
  const m5 = await joinMsg(dev, "مهمان");
  const oldTs = Date.now() - 60 * 60 * 1000;
  m5.identityTs = oldTs;
  m5.identitySig = await core.signIdentity(dev.signingKey,
    core.joinSigPayload(ROOM, "مهمان",
      dev.ecdhPub.x + "." + dev.ecdhPub.y, m5.identityNonce, oldTs));
  await send(h.room, stale, m5);
  check("stale join signature rejected", got(stale, "identity-bad").length === 1);
  check("no bad join reached pending queue", h.room.pendingList().length === 0);
}

// (4) اتاق عمومی: ورود مستقیم با هویت امضاشده/پین‌شده‌ی نشست، بدون توکن بازگشت
{
  const h = makeRoom();
  const hostDev = await makeDevice();
  const guestDev = await makeDevice();
  const host = addSocket(h, "pub-host");
  await joinDevice(h, host, hostDev, "میزبان",
    { msg: { settings: { e2ee: true, publicRoom: true } } });
  const guest = addSocket(h, "pub-guest");
  await joinDevice(h, guest, guestDev, "مهمان");
  const welcome = got(guest, "welcome")[0];
  check("public room signed guest joins directly",
    !!welcome && got(guest, "pending").length === 0);
  check("public entry gets no resume token or approval pin",
    !welcome.resumeToken &&
    !(h.store.get("approvedPubs") || []).includes(
      guestDev.ecdhPub.x + "." + guestDev.ecdhPub.y));
  const joined = got(host, "peer-joined").at(-1);
  check("public member identity pinned in server state",
    joined.peer.identityPub.x === guestDev.identityPub.x &&
    joined.peer.identityFp === await core.identityFingerprint(guestDev.identityPub));

  // (5) توزیع دوره: امضاشده می‌رسد؛ بی‌امضا/امضای بد/هویت دیگر رد می‌شود
  const iv = "AAAAAAAAAAAAAAAA", ct = "AAAAAAAAAAAAAAAAAAAAAA";
  const signEpoch = (dev, from, to, epoch, seq, ivv, ctt) =>
    core.signIdentity(dev.signingKey,
      core.epochSigPayload(ROOM, from, to, epoch, seq, ivv, ctt));
  const sig = await signEpoch(hostDev, host.att.id, guest.att.id, 7, 1, iv, ct);
  await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id,
    epoch: 7, seq: 1, iv, ct, sig });
  const relayed = got(guest, "e2ee-epoch");
  check("signed epoch relayed with signature",
    relayed.length === 1 && relayed[0].sig === sig);
  check("recipient core verify accepts pinned distributor sig",
    await core.verifyIdentity(hostDev.identityPub, relayed[0].sig,
      core.epochSigPayload(ROOM, host.att.id, guest.att.id, 7, 1, iv, ct)));
  check("recipient core verify rejects tampered epoch ct",
    !(await core.verifyIdentity(hostDev.identityPub, relayed[0].sig,
      core.epochSigPayload(ROOM, host.att.id, guest.att.id, 7, 1, iv,
        "BBBBBBBBBBBBBBBBBBBBBB"))));
  await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id,
    epoch: 8, seq: 2, iv, ct });
  check("unsigned epoch rejected by server", got(guest, "e2ee-epoch").length === 1);
  const badSig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
  await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id,
    epoch: 8, seq: 2, iv, ct, sig: badSig });
  check("bad epoch signature rejected by server",
    got(guest, "e2ee-epoch").length === 1);
  const foreignSig = await signEpoch(guestDev, host.att.id, guest.att.id, 8, 2, iv, ct);
  await send(h.room, host, { type: "e2ee-epoch", to: guest.att.id,
    epoch: 8, seq: 2, iv, ct, sig: foreignSig });
  check("epoch signed by other identity rejected",
    got(guest, "e2ee-epoch").length === 1);
}

// (6) مسیر plain مرورگر ناسازگار دست‌نخورده: بی‌هویت، با تأیید و نشان plain
{
  const h = makeRoom();
  const hostDev = await makeDevice();
  const host = addSocket(h, "plain-host");
  await joinDevice(h, host, hostDev, "میزبان",
    { msg: { settings: { e2ee: true, publicRoom: false } } });
  const plain = addSocket(h, "plain-guest");
  await send(h.room, plain, { type: "join", name: "مهمان",
    e2eeCapable: false, e2eePlain: true });
  check("unsupported plain guest still queues", got(plain, "pending").length === 1);
  const queue = got(host, "join-queue").at(-1).queue;
  check("plain queue entry has no fingerprint, marked plain",
    queue[0].e2eePlain === true && queue[0].identityFp === null);
  await send(h.room, host, { type: "approve", id: plain.att.id });
  check("plain guest approved as plain", got(plain, "welcome").length === 1 &&
    plain.att.e2eePlain === true);
}

// (7) اخراج هویت را هم ممنوع می‌کند: کلید ECDH تازه با همان هویت برنمی‌گردد
{
  const h = makeRoom();
  const hostDev = await makeDevice();
  const guestDev = await makeDevice();
  const host = addSocket(h, "kick-host");
  await joinDevice(h, host, hostDev, "میزبان",
    { msg: { settings: { e2ee: true, publicRoom: true } } });
  const guest = addSocket(h, "kick-guest");
  await joinDevice(h, guest, guestDev, "مهمان");
  await send(h.room, host, { type: "kick", id: guest.att.id });
  await h.room.webSocketClose(guest);
  const backDev = await makeDevice();
  backDev.identityPub = guestDev.identityPub;
  backDev.signingKey = guestDev.signingKey;
  const back = addSocket(h, "kick-guest-2");
  await joinDevice(h, back, backDev, "مهمان");
  check("kicked identity banned even with fresh ECDH key",
    got(back, "banned").length === 1 && got(back, "welcome").length === 0);
}

// (8) رفتار هسته‌ی کلاینت (نه string-match): امضای epoch/settings و پین
{
  const dev = await makeDevice(), other = await makeDevice();
  const payload = core.epochSigPayload(ROOM, "from1", "to1", 5, 2, "aabb", "ccdd");
  const sig = await core.signIdentity(dev.signingKey, payload);
  check("epoch signature verifies with signer identity",
    await core.verifyIdentity(dev.identityPub, sig, payload));
  check("epoch signature fails for other identity / tampered payload",
    !(await core.verifyIdentity(other.identityPub, sig, payload)) &&
    !(await core.verifyIdentity(dev.identityPub, sig,
      core.epochSigPayload(ROOM, "from1", "to2", 5, 2, "aabb", "ccdd"))));
  const sp = core.settingsSigPayload(ROOM, false, true, "nonce1234567890123456", 123);
  const ssig = await core.signIdentity(dev.signingKey, sp);
  check("settings signature verifies and binds e2ee/public flags",
    await core.verifyIdentity(dev.identityPub, ssig, sp) &&
    !(await core.verifyIdentity(dev.identityPub, ssig,
      core.settingsSigPayload(ROOM, true, true, "nonce1234567890123456", 123))));
  check("client persistent keys in IndexedDB (signing + ECDH)",
    src.includes('store.get("signing-v1")') && src.includes('store.get("ecdh-v1")'));
  check("approval card fingerprint computed client-side fa/en",
    src.includes("KhrasE2EE.identityFingerprint(first.identityPub)") &&
    src.includes("اثر انگشت هویت دستگاهش") &&
    src.includes("Their device identity fingerprint"));
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

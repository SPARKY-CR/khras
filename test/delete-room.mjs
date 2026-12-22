// حذف اتاق توسط میزبان: حمله‌ی غیرمیزبان/امضای بد، پاک‌سازی کامل،
// استفاده‌ی دوباره‌ی کد و رد بازپخش امضا در نشست تازه.
// اجرا آفلاین: node test/delete-room.mjs
import fs from "node:fs";
import { CallRoom } from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
const b64u = (b) => Buffer.from(b).toString("base64url");

function makeRoom() {
  const store = new Map(), sockets = [];
  const ctx = {
    storage: {
      get: async (k) => store.get(k),
      put: async (k, v) => { store.set(k, v); },
      delete: async (k) => { store.delete(k); },
      list: async ({ prefix } = {}) => new Map(
        [...store.entries()].filter(([k]) => !prefix || k.startsWith(prefix))),
      setAlarm: async () => {},
    },
    getWebSockets: () => sockets.slice(),
    acceptWebSocket: (ws) => sockets.push(ws),
  };
  const env = {
    SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret",
    ROOMS: { idFromName: (n) => n, get: () => ({ fetch: async (url) =>
      new URL(url).pathname === "/usage-get"
        ? Response.json({ minutes: 0 }) : Response.json({ ok: true }) }) },
  };
  return { room: new CallRoom(ctx, env), store, sockets };
}
let seq = 0;
function addSocket(h) {
  const ws = {
    inbox: [], closed: null, att: null,
    serializeAttachment(v) { this.att = JSON.parse(JSON.stringify(v)); },
    deserializeAttachment() { return this.att ? JSON.parse(JSON.stringify(this.att)) : null; },
    send(t) { this.inbox.push(JSON.parse(t)); },
    close(c) { this.closed = c; },
  };
  ws.serializeAttachment({
    id: "peer-" + (++seq), src: "src-" + seq, name: null, token: null,
    tokenExp: 0, sessionId: null, tracks: [], host: false, handUp: false,
    state: {}, joinedAt: 0, lastAccrue: 0, deadline: Date.now() + 15000,
    room: "DELETEROOM1",
  });
  h.sockets.push(ws);
  return ws;
}
const send = (h, ws, msg) => h.room.webSocketMessage(ws, JSON.stringify(msg));
const got = (ws, type) => ws.inbox.filter((m) => m.type === type);

async function makeIdentity() {
  const ecdh = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
  const ecdhJwk = await crypto.subtle.exportKey("jwk", ecdh.publicKey);
  const sign = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const signJwk = await crypto.subtle.exportKey("jwk", sign.publicKey);
  return {
    pub: { kty: "EC", crv: "P-256", x: ecdhJwk.x, y: ecdhJwk.y },
    identityPub: { kty: "EC", crv: "P-256", x: signJwk.x, y: signJwk.y },
    signKey: sign.privateKey,
  };
}
async function signedJoin(h, ws, idn, name, settings) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const payload = "khras-join-v1\nDELETEROOM1\n" + name + "\n" +
    idn.pub.x + "." + idn.pub.y + "\n" + nonce + "\n" + ts;
  const sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, idn.signKey,
    new TextEncoder().encode(payload))));
  await send(h, ws, { type: "join", name, settings, e2eeCapable: true,
    e2eePub: idn.pub, identityPub: idn.identityPub,
    identityNonce: nonce, identityTs: ts, identitySig: sig });
}
async function deleteMsg(idn, hostId, badSig = false) {
  const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const ts = Date.now();
  const payload = "khras-delete-room-v1\nDELETEROOM1\n" + hostId + "\n" +
    nonce + "\n" + ts;
  let sig = b64u(new Uint8Array(await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" }, idn.signKey,
    new TextEncoder().encode(payload))));
  if (badSig) sig = (sig[0] === "A" ? "B" : "A") + sig.slice(1);
  return { type: "delete-room", deleteNonce: nonce, deleteTs: ts, deleteSig: sig };
}

// غیرمیزبان نمی‌تواند حذف کند؛ میزبان ساده (بی‌هویت) می‌تواند.
{
  const h = makeRoom();
  const host = addSocket(h), guest = addSocket(h);
  await send(h, host, { type: "join", name: "میزبان", settings: { e2ee: false } });
  await send(h, guest, { type: "join", name: "مهمان", settings: { e2ee: false } });
  await send(h, guest, { type: "delete-room" });
  check("non-host delete forbidden",
    got(guest, "forbidden").length === 1 && h.room.peers().length === 2 &&
    !guest.closed && !host.closed);
  await send(h, host, { type: "delete-room" });
  check("plain host delete ends for all",
    got(host, "room-deleted").length === 1 &&
    got(guest, "room-deleted").length === 1 &&
    host.closed === 4006 && guest.closed === 4006 &&
    h.room.peers().length === 0);
}

// میزبان هویت‌دار: بی‌امضا/امضای بد رد؛ امضای درست همه را می‌بندد و
// وضعیت (تنظیمات/چت/رمز/ممنوعیت) پاک می‌شود؛ کد تازه و تمیز دوباره کار می‌کند.
{
  const h = makeRoom();
  const hostIdn = await makeIdentity(), guestIdn = await makeIdentity();
  const host = addSocket(h), guest = addSocket(h), pend = addSocket(h);
  await signedJoin(h, host, hostIdn, "میزبان",
    { e2ee: true, publicRoom: true, maxPeers: 3 });
  await signedJoin(h, guest, guestIdn, "مهمان", { e2ee: true, publicRoom: true });
  pend.serializeAttachment(Object.assign({}, pend.att,
    { name: "منتظر", pending: true, joinedAt: Date.now() }));
  h.store.set("chat", [{ text: "قدیمی" }]);
  h.store.set("pwHash", { v: 2 });
  h.store.set("banned", { pubs: ["x.y"], srcs: [], ids: [] });
  await send(h, host, { type: "delete-room" });
  check("identity host unsigned delete rejected",
    got(host, "delete-bad").length === 1 && h.room.peers().length === 2);
  await send(h, host, await deleteMsg(hostIdn, host.att.id, true));
  check("identity host bad-signature delete rejected",
    got(host, "delete-bad").length === 2 && h.room.peers().length === 2);
  await send(h, guest, await deleteMsg(guestIdn, guest.att.id));
  check("signed non-host delete forbidden",
    got(guest, "forbidden").length === 1 && h.room.peers().length === 2);
  const good = await deleteMsg(hostIdn, host.att.id);
  await send(h, host, good);
  check("signed host delete closes peers and pending",
    [host, guest, pend].every((ws) =>
      got(ws, "room-deleted").length === 1 && ws.closed === 4006) &&
    h.room.peers().length === 0 && h.room.pendingList().length === 0);
  check("delete wipes settings/chat/password/bans/host",
    ["settings", "chat", "pwHash", "banned", "hostId", "hostIdentity",
     "approvedPubs", "resumeHashes", "emptySince"]
      .every((k) => !h.store.has(k)));
  // همان کد، اتاق تازه: نفر اول میزبان تازه با تنظیمات پیش‌فرض است.
  const fresh = addSocket(h);
  await signedJoin(h, fresh, hostIdn, "میزبان", { e2ee: true, publicRoom: false });
  const welcome = got(fresh, "welcome")[0];
  check("code reusable fresh after delete",
    !!welcome && welcome.host === true && welcome.history.length === 0 &&
    welcome.settings.locked === false && welcome.settings.maxPeers === 8);
  // بازپخش امضای حذف نشست قبلی روی نشست تازه اثر ندارد.
  await send(h, fresh, good);
  check("delete signature replay in new session rejected",
    got(fresh, "delete-bad").length === 1 && h.room.peers().length === 1 &&
    !fresh.closed);
}

// رابط: دکمه‌ی حذف فقط میزبان، تأیید جدا، اتاق تازه در لابی و بیشتر، دو زبان.
check("UI delete/new-room/confirm present fa+en",
  src.includes('id="deleteRoomBtn"') && src.includes('id="deleteSheet"') &&
  src.includes('id="newRoomBtn"') && src.includes('id="moreNewRoomBtn"') &&
  src.includes("پایان و حذف اتاق برای همه") &&
  src.includes("End and delete room for everyone") &&
  src.includes("اتاق تازه بساز") && src.includes("Create a new room") &&
  src.includes('$("deleteRoomBtn").hidden = !isHost'));

// حذف از لابی: اتاق تازه‌ی خالی بی‌میزبان پاک می‌شود؛ اتاق میزبان‌دار
// فقط با امضای هویت میزبان، و بیگانه رد می‌شود.
{
  const lobbyDelete = async (h, body) => {
    const res = await h.room.fetch(new Request(
      "https://internal/lobby-delete-room", { method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body) }));
    return { status: res.status, data: await res.json() };
  };
  const h1 = makeRoom();
  h1.store.set("chat", [{ text: "x" }]);
  const r1 = await lobbyDelete(h1, { room: "DELETEROOM1" });
  check("lobby delete fresh empty room", r1.data.ok === true && !h1.store.has("chat"));

  const h2 = makeRoom();
  const hostIdn = await makeIdentity(), stranger = await makeIdentity();
  const host = addSocket(h2);
  await signedJoin(h2, host, hostIdn, "میزبان", { e2ee: true, publicRoom: true });
  const r2 = await lobbyDelete(h2, { room: "DELETEROOM1" });
  check("lobby delete occupied unsigned rejected",
    r2.status === 403 && h2.room.peers().length === 1 && !host.closed);
  const signLobby = async (idn) => {
    const nonce = b64u(crypto.getRandomValues(new Uint8Array(16)));
    const ts = Date.now();
    const sig = b64u(new Uint8Array(await crypto.subtle.sign(
      { name: "ECDSA", hash: "SHA-256" }, idn.signKey,
      new TextEncoder().encode(
        "khras-delete-room-v1\nDELETEROOM1\nlobby\n" + nonce + "\n" + ts))));
    return { room: "DELETEROOM1", identityPub: idn.identityPub,
      deleteNonce: nonce, deleteTs: ts, deleteSig: sig };
  };
  const r3 = await lobbyDelete(h2, await signLobby(stranger));
  check("lobby delete stranger identity rejected",
    r3.status === 403 && h2.room.peers().length === 1 && !host.closed);
  const r4 = await lobbyDelete(h2, await signLobby(hostIdn));
  check("lobby delete by host identity ends room",
    r4.data.ok === true && host.closed === 4006 && h2.room.peers().length === 0);
}
check("UI lobby delete + cache-busting present",
  src.includes('id="lobbyDeleteBtn"') && src.includes("حذف اتاق") &&
  src.includes("Delete room") && src.includes("/api/room/delete") &&
  src.includes("khras-shell-v${KHRAS_VERSION}") &&
  src.includes("/app.css?v=${KHRAS_VERSION}") &&
  src.includes("--lobby-bar-h"));

console.log(`\n${passed}/${passed + failed} passed`);
process.exit(failed ? 1 : 0);

// تست واحد رمزنگاری سرتاسری خراس: فریم، چت، چرخش دوره، دستکاری، کلید اشتباه.
// هسته مستقیم از src/worker.js خوانده می‌شود تا همان کدِ صفحه و Worker آزموده شود.
import fs from "node:fs";
import assert from "node:assert";

const worker = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
// هسته‌ی واقعاً سرو‌شده آزموده می‌شود، نه متن منبع: escapeهای قالب
// (مثل \n در payload امضا) فقط در خروجی سرو‌شده معلوم می‌شوند.
const workerMod = (await import("../src/worker.js")).default;
const coreRes = await workerMod.fetch(
  new Request("https://x/e2ee-core.js"), { ROOMS: {}, SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret" }, {});
const coreText = await coreRes.text();
const core = new Function(coreText + "; return KhrasE2EE;")();
assert(core.joinSigPayload("R", "N", "P", "nonce", 1).includes("\n"),
  "served core payload uses real newlines");
// راز لینک هرگز نباید در پیام‌های سرور باشد: کد صفحه نباید fragment را بفرستد.
assert(!/ws\.send\([^\n]*roomSecret/.test(worker), "room secret must never be sent over WS");
assert(!/fetch\([^\n]*roomSecret/.test(worker), "room secret must never be fetched");

const epochKey = crypto.getRandomValues(new Uint8Array(32));
core.setEpoch(1001, epochKey);
const alice = { senderId: "alice-id", slot: "video", kind: "video" };
const frame = new Uint8Array(200).map((_, i) => (i * 7) % 251);

// فریم کلیدی و معمولی: رمز و باز شدن دقیق
for (const isKey of [true, false]) {
  const enc = await core.encryptFrame(alice, frame, isKey);
  assert(enc && enc.length > frame.length, "encrypted frame exists");
  assert(!Buffer.from(enc).includes(Buffer.from(frame.slice(20, 80))), "plaintext not visible");
  const dec = await core.decryptFrame(alice, enc);
  assert.deepEqual([...dec], [...frame], "roundtrip exact");
}
// صدا (Opus)
const audio = { senderId: "alice-id", slot: "audio", kind: "audio" };
const aEnc = await core.encryptFrame(audio, frame.slice(0, 80), false);
assert.deepEqual([...await core.decryptFrame(audio, aEnc)], [...frame.slice(0, 80)]);

// دستکاری متن رمز و بایت‌های باز: هر دو باید رد شوند
const enc = await core.encryptFrame(alice, frame, true);
const tampered = enc.slice(); tampered[tampered.length - 20] ^= 1;
assert.equal(await core.decryptFrame(alice, tampered), null, "tamper rejected");
const tamperedClear = enc.slice(); tamperedClear[0] ^= 1;
assert.equal(await core.decryptFrame(alice, tamperedClear), null, "clear-byte tamper rejected");

// فرستنده‌ی دیگر با همان دوره نمی‌تواند جعل کند (کلید هر فرستنده جداست)
assert.equal(await core.decryptFrame({ ...alice, senderId: "mallory" }, enc), null);

// فریم باز از فرستنده‌ی رمزنگاری‌شده رد می‌شود؛ از «بدون رمزنگاری» پذیرفته
assert.equal(await core.decryptFrame(alice, frame), null, "plain frame rejected");
core.setPlainSender("bob-id", true);
assert.deepEqual(
  [...await core.decryptFrame({ senderId: "bob-id", slot: "video", kind: "video" }, frame)],
  [...frame], "declared plain sender passes");

// چت: رمز، باز شدن، دستکاری
const chatCtx = { room: "ROOM123456", sender: "alice-id" };
const chat = await core.encryptChat("سلام خراس 🔐", chatCtx);
assert(chat && !JSON.stringify(chat).includes("سلام"), "chat ciphertext only");
assert.equal(await core.decryptChat(chat, chatCtx), "سلام خراس 🔐");
const badChat = { ...chat, ct: chat.ct.slice(0, -2) + "AA" };
assert.equal(await core.decryptChat(badChat, chatCtx), null, "chat tamper rejected");

// چرخش دوره: کلید تازه، فریم دوره‌ی قبل با کلید تازه خوانده نمی‌شود
const oldEnc = await core.encryptFrame(alice, frame, true);
core.setEpoch(1002, crypto.getRandomValues(new Uint8Array(32)));
const newEnc = await core.encryptFrame(alice, frame, true);
assert.deepEqual([...await core.decryptFrame(alice, newEnc)], [...frame], "new epoch works");
// عضو رفته که فقط کلید دوره‌ی قبل را دارد، دوره‌ی تازه را نمی‌خواند:
const leaver = new Function(coreText + "; return KhrasE2EE;")();
leaver.setEpoch(1001, epochKey);
assert.equal(await leaver.decryptFrame(alice, newEnc), null, "leaver cannot read new epoch");
assert.deepEqual([...await leaver.decryptFrame(alice, oldEnc)], [...frame], "leaver keeps old epoch");
// تازه‌وارد بدون کلید دوره‌ی قبل، گذشته را نمی‌خواند:
const joiner = new Function(coreText + "; return KhrasE2EE;")();
assert.equal(await joiner.decryptFrame(alice, oldEnc), null, "joiner cannot read past");
assert.equal(await joiner.decryptChat(chat, chatCtx), null, "joiner cannot read old chat");

// کلید اشتباه کامل
const wrong = new Function(coreText + "; return KhrasE2EE;")();
wrong.setEpoch(1002, crypto.getRandomValues(new Uint8Array(32)));
assert.equal(await wrong.decryptFrame(alice, newEnc), null, "wrong key fails");


// چت با AAD اتاق/فرستنده/دوره و ضد بازپخش IV
{
  const ctx = { room: "ROOM123456", sender: "alice-id" };
  const enc2 = await core.encryptChat("پیام بسته", ctx);
  assert.equal(await core.decryptChat(enc2, { room: "ROOM123456", sender: "mallory" }),
    null, "chat AAD sender mismatch rejected");
  assert.equal(await core.decryptChat(enc2, { room: "OTHER12345", sender: "alice-id" }),
    null, "chat AAD room mismatch rejected");
  assert.equal(await core.decryptChat(enc2, ctx), "پیام بسته", "chat AAD match decrypts");
  assert.equal(await core.decryptChat(enc2, ctx), null, "chat iv replay rejected");
  assert.equal(await core.decryptChat(enc2, ctx, { allowReplay: true }), "پیام بسته",
    "chat history replay explicitly allowed");
}
// بازپخش فریم، فریم خیلی کوچک و دوره‌ی کهنه
{
  const fresh = new Function(coreText + "; return KhrasE2EE;")();
  fresh.setEpoch(2001, crypto.getRandomValues(new Uint8Array(32)));
  const encF = await fresh.encryptFrame(alice, frame, false);
  assert.deepEqual([...await fresh.decryptFrame(alice, encF)], [...frame]);
  assert.equal(await fresh.decryptFrame(alice, encF), null, "frame replay rejected");
  // فریم ویدیوی خیلی کوچک: پیشوند باز کوتاه‌تر از آفست‌های معمول است.
  const tiny = new Uint8Array([0x00, 0x00, 0x01, 0x65, 0x88]);
  const encTiny = await fresh.encryptFrame(alice, tiny, true);
  assert.deepEqual([...await fresh.decryptFrame(alice, encTiny)], [...tiny],
    "tiny frame alternate offset decrypts");
  const tinyAudio = new Uint8Array([0x78]);
  const encTinyAudio = await fresh.encryptFrame(audio, tinyAudio, false);
  assert.deepEqual([...await fresh.decryptFrame(audio, encTinyAudio)], [...tinyAudio],
    "tiny audio frame decrypts");
  fresh.setEpochStale(true);
  assert.equal(await fresh.encryptFrame(alice, frame, false), null,
    "stale epoch blocks frame encrypt");
  assert.equal(await fresh.encryptChat("سلام", { room: "R", sender: "alice-id" }), null,
    "stale epoch blocks chat encrypt");
  fresh.setEpoch(2002, crypto.getRandomValues(new Uint8Array(32)));
  assert.equal(fresh.isEpochStale(), false, "new epoch clears stale");
  const encNew = await fresh.encryptFrame(alice, frame, false);
  assert.deepEqual([...await fresh.decryptFrame(alice, encNew)], [...frame],
    "frame works after stale cleared by new epoch");
}

console.log("e2ee unit: all passed");

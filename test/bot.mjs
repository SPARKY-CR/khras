// Local test for bot/bot.js with a fake Telegram API. No network, no real token.
// تست محلی ربات با تلگرام جعلی؛ بدون شبکه و بدون توکن واقعی.
// اجرا: node test/bot.mjs   (شکست = خروجی ۱)
import assert from "node:assert/strict";
import bot from "../bot/bot.js";

const sent = [];
let telegramStatus = 200;
let telegramThrows = false;
let telegramDelayMs = 0;
let successfulSends = 0; // sends Telegram accepted; mirrors the bot's rate records
globalThis.fetch = async (url, opts) => {
  sent.push({ url, body: JSON.parse(opts.body), signal: opts.signal });
  if (telegramDelayMs) await new Promise((res) => setTimeout(res, telegramDelayMs));
  if (telegramThrows) throw new Error("network down");
  if (telegramStatus === 200) successfulSends++;
  return new Response(JSON.stringify({ ok: telegramStatus === 200 }),
    { status: telegramStatus });
};

let seq = 0;
const env = { BOT_TOKEN: "123456:fake-token-for-tests-0123456789", APP_URL: "https://example.workers.dev", WEBHOOK_SECRET: "s3cret" };
function post(text, { secret = "s3cret", chat = -1000 - (++seq), updateId = 10000 + seq,
                      from = "دوست", userId = 700000 + seq, useEnv = env } = {}) {
  const headers = {};
  if (secret !== null) headers["X-Telegram-Bot-Api-Secret-Token"] = secret;
  headers["Content-Type"] = "application/json";
  return bot.fetch(new Request("https://bot.example/", {
    method: "POST",
    headers,
    body: JSON.stringify({ update_id: updateId, message: {
      message_id: 7, chat: { id: chat }, from: { id: userId, first_name: from }, text,
    } }),
  }), useEnv);
}

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log("PASS " + name); }
  catch (e) { console.error("FAIL " + name + ": " + e.message); process.exitCode = 1; }
}

// --- happy path + E2EE default note ---
sent.length = 0;
let r = await post("/khras شب‌نشینی");
check("khras sends one message with title, fresh link, reply id", () => {
  assert.equal(r.status, 200);
  assert.equal(sent.length, 1);
  assert.ok(sent[0].body.text.includes("شب‌نشینی"));
  const url = sent[0].body.reply_markup.inline_keyboard[0][0].url;
  assert.match(url, /^https:\/\/example\.workers\.dev\/\?room=[A-Z2-9]{12}$/);
  assert.equal(sent[0].body.reply_to_message_id, 7);
});
check("message says room is E2EE private by default, first joiner hosts", () => {
  assert.ok(sent[0].body.text.includes("پیش‌فرض رمزنگاری سرتاسری (E2EE) دارد"));
  assert.ok(!sent[0].body.text.includes("E2EE) ندارد"));
  assert.ok(sent[0].body.text.includes("اولین نفری که وارد شود میزبان"));
});

// --- webhook secret: mandatory, fail closed ---
sent.length = 0;
r = await post("/khras", { secret: "wrong-secret" });
check("wrong secret rejected 403, nothing sent", () => {
  assert.equal(r.status, 403); assert.equal(sent.length, 0);
});
sent.length = 0;
r = await post("/khras", { secret: null });
check("missing secret header rejected 403, nothing sent", () => {
  assert.equal(r.status, 403); assert.equal(sent.length, 0);
});
sent.length = 0;
r = await post("/khras", { useEnv: { ...env, WEBHOOK_SECRET: undefined } });
check("unset WEBHOOK_SECRET refuses updates (500), nothing sent", () => {
  assert.equal(r.status, 500); assert.equal(sent.length, 0);
});
sent.length = 0;
r = await post("/khras", { useEnv: { ...env, BOT_TOKEN: undefined } });
check("unset BOT_TOKEN refuses updates (500), nothing sent", () => {
  assert.equal(r.status, 500); assert.equal(sent.length, 0);
});

// --- commands addressed to other bots ---
sent.length = 0;
r = await post("/khras@OtherBot");
check("/khras@OtherBot ignored when BOT_USERNAME unset", () => {
  assert.equal(r.status, 200); assert.equal(sent.length, 0);
});
sent.length = 0;
await post("/khras@OtherBot", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
check("/khras@OtherBot ignored when BOT_USERNAME set to ours", () => {
  assert.equal(sent.length, 0);
});
sent.length = 0;
await post("/khras@khrasbot", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
check("/khras@OurBot (any case) accepted", () => assert.equal(sent.length, 1));

sent.length = 0;
await post("/khras@KhrasBot@evil", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
await post("/khras@", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
await post("/khras@KhrasBot!", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
await post("/khras@Khras-Bot", { useEnv: { ...env, BOT_USERNAME: "KhrasBot" } });
check("malformed @ suffixes ignored (double @, empty, punctuation)", () => {
  assert.equal(sent.length, 0);
});

// --- dedup by update_id ---
sent.length = 0;
const dupChat = -555001;
await post("/khras", { chat: dupChat, updateId: 424242 });
r = await post("/khras", { chat: dupChat, updateId: 424242 });
check("same update_id processed once (Telegram retry dedup)", () => {
  assert.equal(r.status, 200); assert.equal(sent.length, 1);
});

// --- title / name cleaning: bidi overrides stripped, Persian kept ---
sent.length = 0;
await post("/khras \u202eEvil\u202c شب‌نشینی\u2066x\u2069", { from: "دوست\u202e" });
check("bidi controls stripped from title and name", () => {
  assert.equal(sent.length, 1);
  assert.ok(!/[\u202a-\u202e\u2066-\u2069\u200e\u200f]/.test(sent[0].body.text),
    "no bidi controls in sent text: " + JSON.stringify(sent[0].body.text));
  assert.ok(sent[0].body.text.includes("شب‌نشینی"), "Persian title kept (ZWNJ intact)");
});

// --- APP_URL strict validation ---
for (const bad of ["http://example.workers.dev", "https://example.workers.dev/path",
                   "https://example.workers.dev/?x=1", "https://user:pw@example.workers.dev",
                   "https://localhost", "not a url", ""]) {
  sent.length = 0;
  r = await post("/khras", { useEnv: { ...env, APP_URL: bad } });
  check("invalid APP_URL refused, no link posted: " + JSON.stringify(bad), () => {
    assert.equal(r.status, 500); assert.equal(sent.length, 0);
  });
}

// --- rate limits: per user, per chat, global ---
sent.length = 0;
const spamChat = -555002;
for (let i = 0; i < 8; i++) {
  await post("/khras", { chat: spamChat, userId: 800001, updateId: 500000 + i });
}
check("rate limit caps one user at 5 commands/minute", () => {
  assert.equal(sent.length, 5);
});
sent.length = 0;
await post("/khras", { chat: -555003, userId: 800001, updateId: 500100 });
check("user cap follows the user into another chat", () => assert.equal(sent.length, 0));
sent.length = 0;
await post("/khras", { chat: -555003, userId: 800002, updateId: 500101 });
check("a different user in another chat is unaffected", () => assert.equal(sent.length, 1));
sent.length = 0;
const busyChat = -555004;
for (let i = 0; i < 14; i++) {
  await post("/khras", { chat: busyChat, userId: 810000 + i, updateId: 510000 + i });
}
check("rate limit caps one chat at 10 commands/minute across users", () => {
  assert.equal(sent.length, 10);
});

// --- Telegram send failure: 5xx so Telegram retries; dedup only after success ---
sent.length = 0;
telegramStatus = 403;
r = await post("/khras", { chat: -555010, userId: 820001, updateId: 600001 });
telegramStatus = 200;
check("telegram send failure answers 502 (Telegram will retry)", () => {
  assert.equal(r.status, 502); assert.equal(sent.length, 1);
});
r = await post("/khras", { chat: -555010, userId: 820001, updateId: 600001 });
check("retry of same update_id after failure is delivered, not deduped", () => {
  assert.equal(r.status, 200); assert.equal(sent.length, 2);
});
r = await post("/khras", { chat: -555010, userId: 820001, updateId: 600001 });
check("third delivery after success is deduped", () => {
  assert.equal(r.status, 200); assert.equal(sent.length, 2);
});
sent.length = 0;
telegramThrows = true;
r = await post("/khras", { chat: -555011, userId: 820002, updateId: 600002 });
telegramThrows = false;
check("network error on send also answers 502", () => {
  assert.equal(r.status, 502); assert.equal(sent.length, 1);
});
r = await post("/khras", { chat: -555011, userId: 820002, updateId: 600002 });
check("retry after network error is delivered", () => {
  assert.equal(r.status, 200); assert.equal(sent.length, 2);
});
check("send uses an abort timeout signal", () => {
  assert.ok(sent[0].signal instanceof AbortSignal);
});
// Failed sends must not eat the user's quota: 5 failures, then success works.
sent.length = 0;
telegramStatus = 500;
for (let i = 0; i < 5; i++) {
  await post("/khras", { chat: -555012, userId: 820003, updateId: 600100 + i });
}
telegramStatus = 200;
r = await post("/khras", { chat: -555012, userId: 820003, updateId: 600200 });
check("failed sends refund rate quota (retry not rate-limited)", () => {
  assert.equal(r.status, 200);
});

// --- misc ---
sent.length = 0;
await post("سلام");
check("plain messages ignored", () => assert.equal(sent.length, 0));
sent.length = 0;
await post("/start");
check("help explains /khras and the E2EE default", () => {
  assert.equal(sent.length, 1);
  assert.ok(sent[0].body.text.includes("/khras"));
  assert.ok(sent[0].body.text.includes("E2EE"));
});

// --- concurrent redelivery while a send is in flight ---
{
  telegramDelayMs = 50;
  const first = post("/khras", { chat: -555020, userId: 830001, updateId: 700001 });
  const second = await post("/khras", { chat: -555020, userId: 830001, updateId: 700001 });
  telegramDelayMs = 0;
  const firstRes = await first;
  check("concurrent duplicate gets 503, original succeeds once", () => {
    assert.equal(second.status, 503);
    assert.equal(firstRes.status, 200);
  });
}


// --- title slice keeps whole emoji (no lone surrogate to Telegram) ---
sent.length = 0;
await post("/khras " + "a".repeat(39) + "😀😀");
check("title boundary emoji not split", () => {
  assert.equal(sent.length, 1);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(sent[0].body.text));
  assert.ok(sent[0].body.text.includes("😀"));
});

// --- global cap (last: fills this isolate's minute window) ---
{
  const before = successfulSends;
  sent.length = 0;
  for (let i = 0; i < 80; i++) {
    await post("/khras", { chat: -900000 - i, userId: 900000 + i, updateId: 900000 + i });
  }
  check("global cap stops at 60 successful commands/minute per isolate", () => {
    assert.equal(successfulSends, 60);
    assert.ok(before < 60, "test setup: window not already full");
    assert.equal(sent.length, 60 - before);
  });
}

if (process.exitCode) { console.error("BOT TEST FAILED"); process.exit(1); }
console.log("BOT TEST OK (" + passed + " checks)");

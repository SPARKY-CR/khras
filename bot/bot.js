// Khras invite bot — /khras [room name] posts a fresh room link in the chat.
// ربات دعوت خراس — با /khras لینک اتاق تازه در همان چت می‌فرستد.
// Secrets (Worker secrets only, never in code/git): BOT_TOKEN, APP_URL,
// WEBHOOK_SECRET (mandatory; must match setWebhook's secret_token).
// Optional var: BOT_USERNAME (without @) — when set, /khras@ThatName is
// accepted; commands addressed to other bots are always ignored. When it is
// unset, only the bare /khras form is accepted.
const CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

// Best-effort, per-isolate state (a Worker isolate may be recycled; this only
// blunts Telegram retries and command spam, it is not a durable store).
// An update_id is recorded as seen ONLY after its reply was sent successfully:
// if the send fails we answer 5xx so Telegram retries the same update, and the
// retry must be processed, not deduped away.
const seenUpdates = new Map(); // update_id -> timestamp (successful sends only)
const inFlight = new Set(); // update_ids whose send is currently running
const userHits = new Map(); // user_id -> [timestamps]
const chatHits = new Map(); // chat_id -> [timestamps]
let globalHits = []; // [timestamps], all chats/users in this isolate
const RATE_USER_MAX = 5; // successful commands per user per minute
const RATE_CHAT_MAX = 10; // successful commands per chat per minute
const RATE_GLOBAL_MAX = 60; // successful commands per isolate per minute
const RATE_WINDOW_MS = 60_000;
const SEND_TIMEOUT_MS = 8_000;
const MAX_TRACKED_KEYS = 5_000; // hard bound on each rate/dedup map
const MAX_SEEN_UPDATES = 2_000;

function roomCode() {
  const rnd = new Uint32Array(12);
  crypto.getRandomValues(rnd);
  let code = "";
  for (let i = 0; i < 12; i++) code += CHARS[rnd[i] % CHARS.length];
  return code;
}

// Strip control characters and bidi overrides/isolates so a room title or a
// display name cannot visually reorder the bot's own message. ZWNJ (U+200C,
// needed for Persian) is deliberately kept.
function clean(value, max) {
  // Slice by code point so an emoji at the boundary is not split into a
  // lone surrogate (which Telegram can reject, looping the retry), and
  // back off an incomplete ZWJ sequence / flag at the cut.
  const cps = [...String(value || "")
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, "")
    .replace(/[\u0000-\u001f\u007f\u00ad\u061c\u180e\u200b\u200e\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{E0000}-\u{E007F}]/gu, " ")
    .replace(/\s+/g, " ")
    // عنوان/اسم نباید لینک یا منشن قابل کلیک داخل پیام بات بسازد (فیشینگ/اسپم).
    .replace(/@/g, "@\u200c").replace(/:\/\//g, ":\u200c//")
    .trim()].slice(0, max);
  while (cps.length && cps[cps.length - 1] === "\u200d") {
    cps.pop();
    if (cps.length) cps.pop();
  }
  let ri = 0;
  for (let i = cps.length - 1; i >= 0; i--) {
    const cp = cps[i].codePointAt(0);
    if (cp >= 0x1F1E6 && cp <= 0x1F1FF) ri++; else break;
  }
  if (ri % 2 === 1) cps.pop();
  return cps.join("").trim();
}

// Constant-time comparison: hash both sides first so neither length nor the
// position of the first difference leaks through timing.
async function secretMatches(given, expected) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(given || ""))),
    crypto.subtle.digest("SHA-256", enc.encode(String(expected || ""))),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

// APP_URL must be a bare https origin (the app is served from the root):
// no credentials, query, fragment, or path — anything else is a config error,
// never a link we post into a chat.
function appBase(env) {
  let u;
  try { u = new URL(String(env.APP_URL || "")); } catch (e) { return null; }
  if (u.protocol !== "https:" || u.username || u.password || u.search || u.hash) return null;
  if (u.pathname !== "/" && u.pathname !== "") return null;
  const host = u.hostname.toLowerCase();
  if (!host.includes(".") || host.endsWith(".") || host.includes("_")) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.startsWith("[")) return null;
  if (host === "localhost" || /\.(local|internal|lan|home)$/.test(host)) return null;
  return u.origin;
}

function markSeen(updateId) {
  if (updateId === null || updateId === undefined) return;
  const now = Date.now();
  seenUpdates.delete(updateId);
  seenUpdates.set(updateId, now);
  // Bounded: drop expired entries first, then oldest (Map keeps insert order).
  for (const [id, ts] of seenUpdates) {
    if (seenUpdates.size <= MAX_SEEN_UPDATES) break;
    if (now - ts > 10 * 60_000 || seenUpdates.size > MAX_SEEN_UPDATES) {
      seenUpdates.delete(id);
    }
  }
}

// One bounded sliding-window counter map. Returns the recorded timestamp when
// the hit is allowed, or null when the cap is already reached.
function hit(map, key, max, now) {
  const hits = (map.get(key) || []).filter((t) => now - t < RATE_WINDOW_MS);
  if (hits.length >= max) {
    if (hits.length) { map.delete(key); map.set(key, hits); } else map.delete(key);
    return null;
  }
  hits.push(now);
  map.delete(key); // refresh recency so eviction drops truly old keys first
  map.set(key, hits);
  if (map.size > MAX_TRACKED_KEYS) {
    for (const [id, ts] of map) {
      if (map.size <= MAX_TRACKED_KEYS) break;
      if (!ts.length || now - ts[ts.length - 1] >= RATE_WINDOW_MS) map.delete(id);
    }
    while (map.size > MAX_TRACKED_KEYS) map.delete(map.keys().next().value);
  }
  return now;
}

function unhit(map, key, stamp) {
  const hits = map.get(key);
  if (!hits) return;
  const i = hits.indexOf(stamp);
  if (i >= 0) hits.splice(i, 1);
  if (!hits.length) map.delete(key);
}

// Check-and-record against user, chat and global caps together. On any cap
// the hits already recorded for this command are rolled back, so a blocked
// command consumes no quota. Returns a refund() for the send-failure path:
// a failed send must not eat quota either, or Telegram's retry of the same
// update would eventually be rate-limited and dropped.
function rateGate(userKey, chatKey) {
  const now = Date.now();
  globalHits = globalHits.filter((t) => now - t < RATE_WINDOW_MS);
  if (globalHits.length >= RATE_GLOBAL_MAX) return null;
  const userStamp = hit(userHits, userKey, RATE_USER_MAX, now);
  if (userStamp === null) return null;
  const chatStamp = hit(chatHits, chatKey, RATE_CHAT_MAX, now);
  if (chatStamp === null) { unhit(userHits, userKey, userStamp); return null; }
  globalHits.push(now);
  return () => {
    unhit(userHits, userKey, userStamp);
    unhit(chatHits, chatKey, chatStamp);
    const i = globalHits.indexOf(now);
    if (i >= 0) globalHits.splice(i, 1);
  };
}

async function send(env, payload) {
  let res;
  try {
    res = await fetch("https://api.telegram.org/bot" + env.BOT_TOKEN + "/sendMessage", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      // Never hang the webhook on a stuck Telegram connection: aborting lets
      // us answer 5xx and Telegram retries the update.
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
  } catch (e) {
    console.error("telegram sendMessage network error");
    return false;
  }
  let ok = res.ok;
  try {
    const data = await res.json();
    if (data && data.ok === false) ok = false;
  } catch (e) { /* non-JSON body: res.ok decides */ }
  if (!ok) console.error("telegram sendMessage failed, status=" + res.status);
  return ok;
}

export default {
  async fetch(request, env) {
    if (request.method !== "POST") return new Response("ok");
    // Fail closed: without a webhook secret anyone could forge updates and
    // make the bot post links, so an unset secret is a config error, not
    // an invitation to run unauthenticated.
    if (!env.WEBHOOK_SECRET) {
      console.error("WEBHOOK_SECRET is not set; refusing updates");
      return new Response("bot not configured", { status: 500 });
    }
    const given = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!given || !(await secretMatches(given, env.WEBHOOK_SECRET))) {
      return new Response("forbidden", { status: 403 });
    }
    if (!env.BOT_TOKEN || !/^\d+:[A-Za-z0-9_-]{20,}$/.test(env.BOT_TOKEN)) {
      console.error("BOT_TOKEN is not set; refusing updates");
      return new Response("bot not configured", { status: 500 });
    }
    const ctype = (request.headers.get("Content-Type") || "")
      .split(";")[0].trim().toLowerCase();
    if (ctype && ctype !== "application/json") return new Response("ok");
    if (Number(request.headers.get("Content-Length") || 0) > 1048576) {
      return new Response("too large", { status: 413 });
    }
    // Chunked bodies without Content-Length are capped while streaming,
    // not after buffering the whole thing.
    let text;
    try {
      if (request.body && typeof request.body.getReader === "function") {
        const reader = request.body.getReader();
        const chunks = [];
        let total = 0;
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          total += value.byteLength;
          if (total > 1048576) {
            try { await reader.cancel(); } catch (e) {}
            return new Response("too large", { status: 413 });
          }
          chunks.push(value);
        }
        const buf = new Uint8Array(total);
        let off = 0;
        for (const c of chunks) { buf.set(c, off); off += c.byteLength; }
        text = new TextDecoder().decode(buf);
      } else {
        text = await request.text();
        if (new TextEncoder().encode(text).length > 1048576) {
          return new Response("too large", { status: 413 });
        }
      }
    } catch (e) { return new Response("ok"); }
    let update;
    try { update = JSON.parse(text); } catch (e) { return new Response("ok"); }
    if (!update || typeof update !== "object" || Array.isArray(update)) {
      return new Response("ok");
    }
    // Dedupe whatever id shape arrives (negative/float/string ids from a
    // forged or replayed update must not send twice); Telegram's own ids
    // are positive integers.
    const rawId = update.update_id;
    const updateId = (typeof rawId === "number" && Number.isFinite(rawId)) ||
        (typeof rawId === "string" && rawId.length > 0 && rawId.length <= 64)
      ? rawId : null;
    // Already delivered successfully: ack so Telegram stops retrying.
    if (updateId !== null && seenUpdates.has(updateId)) return new Response("ok");
    // Same update is being sent right now (concurrent redelivery): ask
    // Telegram to retry shortly; by then it is either seen or reprocessed.
    if (updateId !== null && inFlight.has(updateId)) {
      return new Response("retry", { status: 503 });
    }
    const msg = update.message;
    if (!msg || !msg.chat || typeof msg.text !== "string" ||
        !Number.isSafeInteger(msg.chat.id) || msg.chat.id === 0 ||
        (msg.message_id !== undefined &&
          (!Number.isSafeInteger(msg.message_id) || msg.message_id <= 0)) ||
        (msg.from && msg.from.id !== undefined &&
          !Number.isSafeInteger(msg.from.id))) {
      return new Response("ok");
    }

    const parts = msg.text.trim().split(/\s+/);
    // Strict command token: /name or /name@BotUsername, nothing else.
    // (Splitting on "@" used to accept /khras@OurBot@evil and /khras@.)
    const cmdMatch = /^\/(start|help|khras|new)(?:@([A-Za-z0-9_]+))?$/i.exec(parts[0]);
    if (!cmdMatch) return new Response("ok");
    const cmd = "/" + cmdMatch[1].toLowerCase();
    const addressedTo = cmdMatch[2];
    // /khras@OtherBot is for another bot in the group: stay silent. With
    // BOT_USERNAME set we accept our own suffix; without it, bare only.
    if (addressedTo !== undefined) {
      const own = String(env.BOT_USERNAME || "").replace(/^@/, "").toLowerCase();
      if (!own || addressedTo.toLowerCase() !== own) return new Response("ok");
    }
    const userKey = msg.from && msg.from.id !== undefined
      ? "u:" + msg.from.id : "chat:" + msg.chat.id;
    const refund = rateGate(userKey, "c:" + msg.chat.id);
    if (!refund) return new Response("ok"); // spam: drop, no Telegram retry
    const reply = { chat_id: msg.chat.id, reply_to_message_id: msg.message_id };

    // Send, then settle bookkeeping: success marks the update seen (dedup);
    // failure refunds the rate quota and answers 5xx so Telegram retries the
    // same update_id and the retry can actually deliver.
    const deliver = async (payload) => {
      if (updateId !== null) inFlight.add(updateId);
      let ok = false;
      try { ok = await send(env, payload); }
      finally { if (updateId !== null) inFlight.delete(updateId); }
      if (ok) {
        if (updateId !== null) markSeen(updateId);
        return new Response("ok");
      }
      refund();
      return new Response("send failed; retry", { status: 502 });
    };

    if (cmd === "/start" || cmd === "/help") {
      return deliver({ ...reply,
        text: "سلام! برای ساخت اتاق تماس خراس بنویس:\n/khras\nیا با اسم دلخواه:\n/khras شب‌نشینی\n" +
          "اتاق به‌صورت پیش‌فرض رمزنگاری سرتاسری (E2EE) دارد و خصوصی است؛ اولین نفری که وارد شود میزبان می‌شود و تنظیمات اتاق، از جمله E2EE و رمز اتاق، دست اوست." });
    }

    const base = appBase(env);
    if (!base) {
      refund();
      console.error("APP_URL is not a valid https origin; refusing to post a link");
      return new Response("bot not configured", { status: 500 });
    }
    const title = clean(parts.slice(1).join(" "), 40);
    const who = clean(msg.from && msg.from.first_name, 24);
    const lines = ["📞 اتاق خراس آماده‌ست" + (title ? " — «" + title + "»" : "")];
    if (who) lines.push(who + " دعوتتان کرده؛ دکمه را بزنید و وارد شوید.");
    lines.push("🔒 این اتاق به‌صورت پیش‌فرض رمزنگاری سرتاسری (E2EE) دارد و خصوصی است؛ مهمان‌ها تأیید میزبان می‌خواهند. " +
      "اولین نفری که وارد شود میزبان می‌شود و تنظیمات اتاق، از جمله E2EE و گذاشتن رمز، دست اوست؛ " +
      "اگر می‌خواهی تنظیمات دست خودت باشد، اول خودت وارد شو.");
    return deliver({ ...reply,
      text: lines.join("\n"),
      reply_markup: { inline_keyboard: [[
        { text: "ورود به تماس", url: base + "/?room=" + roomCode() },
      ]] },
    });
  },
};

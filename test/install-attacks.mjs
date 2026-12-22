// Rounds 51-75 regression: setup page/scripts/bot/docs/install attacks.
// Offline only: fake Cloudflare + fake Telegram, no network, no real tokens.
import assert from "node:assert/strict";
import fs from "node:fs";
import worker from "../src/worker.js";
import bot from "../bot/bot.js";

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log("PASS " + name); }
  catch (e) { console.error("FAIL " + name + ": " + e.message); process.exitCode = 1; }
}
const read = (p) => fs.readFileSync(new URL("../" + p, import.meta.url), "utf8");
const ACC = "a".repeat(32), ACC2 = "b".repeat(32), TOKEN = "tok_" + "x".repeat(36);
const env = () => ({ ROOMS: { idFromName: (n) => n,
  get: () => ({ fetch: async () => Response.json({ ok: true }) }) } });
function req(body, headers = {}) {
  return new Request("https://khras-test.sub.workers.dev/api/setup", {
    method: "POST",
    headers: { "Content-Type": "application/json",
      Origin: "https://khras-test.sub.workers.dev",
      "CF-Connecting-IP": "1.2.3.4", ...headers },
    body: JSON.stringify(Object.assign({username:"owner1",password:"owner-pass-1"},body)) });
}
let calls = [], delay = 0, mode = {};
globalThis.fetch = async (url, opts = {}) => {
  const u = new URL(url); calls.push(opts.method + " " + u.pathname);
  if (delay) await new Promise((r) => setTimeout(r, delay));
  const ok = (result) => Response.json({ success: true, result });
  const bad = (s) => Response.json({ success: false, errors: [{ message: "no" }] },
    { status: s });
  if (u.pathname.endsWith("/accounts"))
    return mode.accounts ? mode.accounts(ok, bad) : ok([{ id: ACC }]);
  if (/workers\/scripts\/[^/]+$/.test(u.pathname) && opts.method === "GET")
    return mode.script ? mode.script(ok, bad) : ok({ id: "khras-test" });
  if (u.pathname.endsWith("/calls/apps"))
    return ok({ uid: mode.sfuId || "sfu1", secret: "s" });
  if (u.pathname.endsWith("/calls/turn_keys"))
    return ok(mode.turnNoSecret ? { keyId: "turn-orphan" }
      : { keyId: "turn1", secret: "t" });
  if (u.pathname.endsWith("/secrets")) return mode.secretFail ? bad(403) : ok({});
  if (opts.method === "DELETE") return mode.deleteFail ? bad(403) : ok({});
  return bad(404);
};

// 51: concurrent setups cannot both create/overwrite secrets
calls = []; delay = 30;
const [a, b] = await Promise.all([
  worker.fetch(req({ token: TOKEN }), env()),
  worker.fetch(req({ token: TOKEN }), env())]);
delay = 0;
check("51 concurrent setup: one wins, other 409, one SFU created", () => {
  assert.deepEqual([a.status, b.status].sort(), [200, 409]);
  assert.equal(calls.filter((c) => c.includes("POST") && c.includes("calls/apps")).length, 1);
});
// 52: exact origin + content type
let r = await worker.fetch(req({ token: TOKEN },
  { Origin: "http://khras-test.sub.workers.dev" }), env());
check("52 http origin rejected", () => assert.equal(r.status, 403));
r = await worker.fetch(req({ token: TOKEN },
  { "Content-Type": "text/plain;application/jsonx" }), env());
check("52b content-type trick rejected 415", () => assert.equal(r.status, 415));
// 53/59: malicious resource id never reaches a DELETE path
calls = []; mode = { sfuId: "../../workers/scripts/victim", secretFail: true };
r = await worker.fetch(req({ token: TOKEN }), env()); mode = {};
check("53 traversal SFU id refused, no victim DELETE", () => {
  assert.equal(r.status, 502);
  assert.ok(!calls.some((c) => c.includes("victim")));
});
// 54: account beyond first page is not falsely rejected
mode = { accounts: (ok) => ok(Array.from({ length: 50 },
  (_, i) => ({ id: String(i).padStart(32, "0") }))) };
r = await worker.fetch(req({ token: TOKEN, accountId: ACC2 }), env()); mode = {};
check("54 paged account list does not reject valid accountId",
  () => assert.equal(r.status, 200));
// 55: auth vs not-found mapping
mode = { accounts: (ok, bad) => bad(401) };
r = await worker.fetch(req({ token: TOKEN, accountId: ACC }), env()); mode = {};
check("55 accounts 401 is token-rejected even with accountId",
  () => assert.equal(r.status, 401));
mode = { script: (ok, bad) => bad(403) };
r = await worker.fetch(req({ token: TOKEN }), env()); mode = {};
check("55b script 403 is token-rejected, not script-not-found",
  () => assert.equal(r.status, 401));
// 56/57: TURN without secret is deleted, not orphaned
calls = []; mode = { turnNoSecret: true };
r = await worker.fetch(req({ token: TOKEN }), env()); mode = {};
check("56 secretless TURN key deleted immediately", () => {
  assert.equal(r.status, 200);
  assert.ok(calls.some((c) => c.startsWith("DELETE") && c.includes("turn-orphan")));
});
// 57/58: cleanup failure is reported honestly
mode = { secretFail: true, deleteFail: true };
r = await worker.fetch(req({ token: TOKEN }), env()); mode = {};
const cleanupBody = await r.json();
check("57 cleanup failure has its own error code", () => {
  assert.equal(r.status, 502);
  assert.equal(cleanupBody.error, "secret-set-failed-cleanup");
});
// 58-60: setup page UX/security markers + HEAD + whitespace secrets
r = await worker.fetch(new Request("https://khras-test.sub.workers.dev/"), env());
const page = await r.text();
check("58 setup page: form submit, token cleared at once, no auto-redirect", () => {
  assert.ok(page.includes('id="setupForm"'));
  assert.ok(page.includes('type="submit"'));
  assert.ok(page.includes('document.getElementById("token").value=""; //'));
  assert.ok(!page.includes('location.href="/"'));
  assert.ok(page.includes('id="openKhras"'));
  assert.ok(page.includes("readonly")); // workers.dev name is fixed
  assert.ok(page.includes("bad-origin") && page.includes("cf-error"));
});
r = await worker.fetch(new Request("https://khras-test.sub.workers.dev/",
  { method: "HEAD" }), env());
check("59 HEAD on unconfigured / is 200", () => assert.equal(r.status, 200));
r = await worker.fetch(new Request("https://khras-test.sub.workers.dev/setup"),
  { ...env(), SFU_APP_ID: " ", SFU_APP_SECRET: " " });
check("60 whitespace-only secrets do not lock setup",
  () => assert.equal(r.status, 200));

// 61-63: bot install/config attacks
const sent = [];
globalThis.fetch = async (u, o) => {
  sent.push(JSON.parse(o.body)); return Response.json({ ok: true });
};
const benv = { BOT_TOKEN: "123456:fake-token-for-tests-0123456789",
  APP_URL: "https://khras.example.workers.dev", WEBHOOK_SECRET: "s3cret",
  BOT_USERNAME: "KhrasBot" };
async function bpost(body, useEnv = benv) {
  return bot.fetch(new Request("https://bot.example/", { method: "POST",
    headers: { "X-Telegram-Bot-Api-Secret-Token": "s3cret",
      "Content-Type": "application/json" },
    body: JSON.stringify(body) }), useEnv);
}
for (const badUrl of ["https://127.0.0.1", "https://localhost.example.com.evil.local",
                      "https://foo_bar.example.com", "https://example.com."]) {
  sent.length = 0;
  await bpost({ update_id: 1, message: { message_id: 1, chat: { id: 1 },
    from: { id: 1 }, text: "/khras" } }, { ...benv, APP_URL: badUrl });
  check("61 bot refuses APP_URL " + badUrl, () => assert.equal(sent.length, 0));
}
sent.length = 0;
await bpost({ update_id: 2, message: { message_id: 1, chat: { id: 1 },
  from: { id: 2, first_name: "A" }, text: "/khras https://evil.example @all" } });
check("62 bot title cannot carry clickable link/mention", () => {
  assert.ok(!sent[0].text.includes("https://"));
  assert.ok(!sent[0].text.includes("@all"));
});
sent.length = 0;
await bpost({ update_id: 3.5, message: { chat: { id: "x" }, from: { id: 3 },
  text: "/khras" } });
check("63 bot malformed chat id ignored", () => assert.equal(sent.length, 0));

// 64-70: scripts (static guards; behavior covered by --self-test)
const lite = read("setup.sh"), full = read("setup-full.sh"),
  phone = read("setup-phone.sh");
check("64 lite source URL is https-only with proto pin", () => {
  assert.ok(lite.includes("KHRAS_SOURCE_URL must be an https:// URL"));
  assert.ok(lite.includes("--proto '=https' --proto-redir '=https'"));
});
check("65 both scripts normalize+validate the pasted token", () => {
  assert.ok(lite.includes("normalize_token") && full.includes("normalize_token"));
  assert.ok(lite.includes("TOKEN=$(normalize_token") &&
            full.includes("TOKEN=$(normalize_token"));
});
check("66 account choice handles leading zeros and bounds", () => {
  assert.ok(lite.includes("10#$choice") && full.includes("10#$choice"));
});
check("67 API subdomain validated before use in both scripts", () => {
  assert.ok((lite.match(/valid_subdomain "\$SUBDOMAIN"/g) || []).length >= 1);
  assert.ok((full.match(/valid_subdomain "\$SUBDOMAIN"/g) || []).length >= 1);
});
check("68 full setup sanitizes account names and resource ids", () => {
  assert.ok(full.includes("cannot forge extra account lines"));
  assert.ok(full.includes("[A-Za-z0-9_-]{1,128}"));
});
check("69 full setup: umask + repo-layout guard", () => {
  assert.ok(full.includes("umask 077"));
  assert.ok(full.includes("run setup-full.sh from a Khras clone"));
});
check("70 phone alias requires repo layout, verifies download", () => {
  assert.ok(phone.includes("src/worker.js") && phone.includes("setup-full.sh"));
  assert.ok(phone.includes("does not look like the Khras setup script"));
  assert.ok(phone.includes("--proto '=https'"));
});

// 71-75: docs/install consistency
const docs = read("docs/index.html"), readme = read("README.md"),
  botReadme = read("bot/README.md"), announce = read("ANNOUNCE.md"),
  example = read("wrangler.toml.example");
check("71 docs host count matches cards, copy has fallback", () => {
  assert.ok(!docs.includes("Four ways") && !docs.includes("چهار راه، از راحت"));
  assert.ok(docs.includes("copyFail"));
  assert.ok(docs.includes("aria-live"));
});
check("72 README manual route tells the truth about required secrets", () => {
  assert.ok(!readme.includes("declared required in `wrangler.toml`"));
  assert.ok(readme.includes("unexpected character in a secret"));
  assert.ok(!example.includes("[secrets]"));
});
check("73 bot README validates secrets before printf/curl-config", () => {
  assert.ok(botReadme.includes("bad BOT_TOKEN shape"));
  assert.ok(botReadme.includes("openssl rand -hex 32"));
});
check("74 ANNOUNCE no longer denies E2EE or promises zero bill", () => {
  assert.ok(!announce.includes("not end-to-end encrypted"));
  assert.ok(announce.includes("End-to-end encryption is on by default"));
});
check("75 internal sandbox scripts refuse ambiguous account", () => {
  assert.ok(read("scripts/deploy.py").includes("exactly one sandbox account"));
  assert.ok(read("scripts/setup_sfu.py").includes("exactly one sandbox account"));
});

if (process.exitCode) { console.error("INSTALL-ATTACKS FAILED"); process.exit(1); }
console.log("INSTALL-ATTACKS OK (" + passed + " checks)");

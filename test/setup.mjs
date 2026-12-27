// تست راه‌اندازی داخل خود ورکر: بدون secret صفحه‌ی نصب، با secret قفل.
// اجرا آفلاین: node test/setup.mjs  (fetch کلادفلر جعلی است)
import fs from "node:fs"; import crypto from "node:crypto";
import worker from "../src/worker.js";

let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
check("setup code never logs", !/handleSetup[\s\S]*?console\./.test(
  src.slice(src.indexOf("async function handleSetup"),
            src.indexOf("const SETUP_HEADERS"))));

const ACC = "a".repeat(32);
function makeEnv(extra = {}) {
  return Object.assign({
    ROOMS: {
      idFromName: (n) => n,
      get: () => ({ fetch: async () => Response.json({ ok: true }) }),
    },
  }, extra);
}
const realFetch = globalThis.fetch;
let calls = [];
function mockCf(behavior = {}) {
  calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = new URL(url);
    calls.push({ method: opts.method || "GET", path: u.pathname,
                 auth: (opts.headers || {}).Authorization || "",
                 body: opts.body ? JSON.parse(opts.body) : null });
    const ok = (result) => Response.json({ success: true, result });
    const bad = (status) => Response.json(
      { success: false, errors: [{ message: "nope" }] }, { status });
    if (u.pathname.endsWith("/accounts"))
      return behavior.accounts ? behavior.accounts(ok, bad) : ok([{ id: ACC }]);
    if (/\/workers\/scripts\/[^/]+$/.test(u.pathname) && opts.method === "GET")
      return behavior.scriptMissing ? bad(404) : ok({ id: "khras-test" });
    if (u.pathname.endsWith("/calls/apps") && opts.method === "POST")
      return behavior.sfuFail ? bad(403) : ok({ uid: "sfu1", secret: "sfusecret" });
    if (u.pathname.endsWith("/calls/turn_keys") && opts.method === "POST")
      return behavior.turnFail ? bad(403) : ok({ keyId: "turn1", secret: "turnsecret" });
    if (u.pathname.endsWith("/secrets") && opts.method === "PUT")
      return behavior.secretFail ? bad(403) : ok({ name: "x" });
    if (opts.method === "DELETE") return ok({});
    return bad(404);
  };
}
const TOKEN = "tok_" + "x".repeat(36);
function setupReq(body, headers = {}) {
  return new Request("https://khras-test.sub.workers.dev/api/setup", {
    method: "POST",
    headers: Object.assign({ "Content-Type": "application/json",
      Origin: "https://khras-test.sub.workers.dev",
      "CF-Connecting-IP": "1.2.3.4" }, headers),
    body: JSON.stringify(Object.assign({username:"owner1",password:"owner-pass-1"},body)),
  });
}

// بدون secret: صفحه‌ی راه‌اندازی و بقیه بسته
{
  const env = makeEnv();
  const page = await worker.fetch(
    new Request("https://khras-test.sub.workers.dev/"), env);
  const html = await page.text();
  check("unconfigured / serves setup page fa", page.status === 200 &&
    html.includes("راه‌اندازی") && html.includes("Vazirmatn") &&
    html.includes('value="khras-test"'));
  check("setup page has en + token warning",
    html.includes("One step to your own") && html.includes("ذخیره می‌شود"));
  const api = await worker.fetch(
    new Request("https://khras-test.sub.workers.dev/api/ice", { method: "POST" }), env);
  check("unconfigured api is 503 setup-required", api.status === 503);
  const font = await worker.fetch(new Request(
    "https://khras-test.sub.workers.dev/fonts/Vazirmatn-FD-Regular.woff2"), env);
  check("unconfigured font still served", font.status === 200);
}
// با secret: راه‌اندازی قفل، صفحه‌ی عادی
{
  const env = makeEnv({ SFU_APP_ID: "a", SFU_APP_SECRET: "b" });
  const s = await worker.fetch(
    new Request("https://khras-test.sub.workers.dev/setup"), env);
  check("configured /setup is 404 (locked)", s.status === 404);
  mockCf();
  const post = await worker.fetch(setupReq({ token: TOKEN }), env);
  check("configured POST /api/setup is 404, no CF calls",
    post.status === 404 && calls.length === 0);
  const home = await worker.fetch(
    new Request("https://khras-test.sub.workers.dev/"), env);
  check("configured / serves Khras", home.status === 200 &&
    (await home.text()).includes("خراس — اتاق تماس گروهی"));
}
// نگهبان‌ها
{
  const env = makeEnv(); mockCf();
  let r = await worker.fetch(setupReq({ token: TOKEN },
    { Origin: "https://evil.example" }), env);
  check("cross-origin rejected", r.status === 403 && calls.length === 0);
  r = await worker.fetch(new Request(
    "https://khras-test.sub.workers.dev/api/setup",
    { method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: TOKEN }) }), env);
  check("missing origin rejected", r.status === 403);
  r = await worker.fetch(setupReq({ token: "short" }), env);
  check("bad token format rejected", r.status === 400 && calls.length === 0);
  r = await worker.fetch(setupReq({ token: TOKEN, name: "other-worker" }), env);
  check("name mismatch rejected", r.status === 400 && calls.length === 0);
  r = await worker.fetch(setupReq({ token: TOKEN, accountId: "xyz" }), env);
  check("bad account id rejected", r.status === 400 && calls.length === 0);
}
// مسیر موفق: SFU+TURN ساخته و secretها به ترتیب درست گذاشته می‌شوند
{
  const env = makeEnv(); mockCf();
  const r = await worker.fetch(setupReq({ token: TOKEN }), env);
  const data = await r.json();
  check("setup succeeds", r.status === 200 && data.ok === true && data.turn === true);
  const secretNames = calls.filter((c) => c.path.endsWith("/secrets"))
    .map((c) => c.body.name);
  check("secrets set TURN first, token stored, SFU last",
    JSON.stringify(secretNames) ===
    JSON.stringify(["TURN_KEY_ID", "TURN_KEY_SECRET", "OWNER_KEY_HASH", "OWNER_USER", "OWNER_PASS_HASH", "OWNER_MUST_CHANGE", "WORKER_NAME", "CF_API_TOKEN", "CF_ACCOUNT_ID", "SFU_APP_ID", "SFU_APP_SECRET"]));
  check("owner key shown once at setup", typeof data.ownerKey === "string" && data.ownerKey.startsWith("khras-owner-"));
  check("all CF calls carry the pasted token only",
    calls.every((c) => c.auth === "Bearer " + TOKEN));
  check("token never echoed in response", !JSON.stringify(data).includes(TOKEN));
}
// شکست secret: ساخته‌شده‌ها پاک می‌شوند
{
  const env = makeEnv(); mockCf({ secretFail: true });
  const r = await worker.fetch(setupReq({ token: TOKEN }), env);
  const deletes = calls.filter((c) => c.method === "DELETE").map((c) => c.path);
  check("secret failure cleans up SFU+TURN", r.status === 502 &&
    deletes.some((p) => p.includes("/calls/apps/sfu1")) &&
    deletes.some((p) => p.includes("/calls/turn_keys/turn1")));
}
// شکست TURN: نصب ادامه پیدا می‌کند، بدون secretهای TURN
{
  const env = makeEnv(); mockCf({ turnFail: true });
  const r = await worker.fetch(setupReq({ token: TOKEN }), env);
  const data = await r.json();
  check("TURN failure still installs (STUN only)",
    r.status === 200 && data.ok === true && data.turn === false &&
    !calls.some((c) => c.path.endsWith("/secrets") &&
      String(c.body.name).startsWith("TURN")));
}
// چند حساب بدون انتخاب، و اسکریپت ناموجود: چیزی ساخته نمی‌شود
{
  const env = makeEnv();
  mockCf({ accounts: (ok) => ok([{ id: ACC }, { id: "b".repeat(32) }]) });
  let r = await worker.fetch(setupReq({ token: TOKEN }), env);
  check("multiple accounts needs accountId", r.status === 400 &&
    !calls.some((c) => c.method === "POST"));
  mockCf({ scriptMissing: true });
  r = await worker.fetch(setupReq({ token: TOKEN }), env);
  check("missing script creates nothing", r.status === 400 &&
    !calls.some((c) => c.path.includes("/calls/")));
  mockCf({ accounts: (ok, bad) => bad(401) });
  r = await worker.fetch(setupReq({ token: TOKEN }), env);
  check("rejected token is 401", r.status === 401);
}

// empty panel creds -> admin + random initial password + must-change
{
  const env = makeEnv(); mockCf();
  const r = await worker.fetch(setupReq({ token: TOKEN, username: "", password: "" }), env);
  const secs = calls.filter((c) => c.path.endsWith("/secrets")).map((c) => c.body);
  const user = secs.find((x) => x.name === "OWNER_USER");
  const flag = secs.find((x) => x.name === "OWNER_MUST_CHANGE");
  const data = await r.clone().json();
  const hash = secs.find((x) => x.name === "OWNER_PASS_HASH");
  check("empty creds set admin + must-change + random initial password", r.status === 200 &&
    user && user.text === "admin" && flag && flag.text === "1" &&
    typeof data.initialPassword === "string" && data.initialPassword.length >= 20 &&
    data.initialPassword !== "khras");
  check("initial password stored only as matching PBKDF2 hash", !!hash &&
    secs.every((x) => x.text !== data.initialPassword) &&
    hash.text.split(":")[1] === crypto.pbkdf2Sync(data.initialPassword,
      Buffer.from(hash.text.split(":")[0], "hex"), 100000, 32, "sha256").toString("hex"));
}
globalThis.fetch = realFetch;
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);

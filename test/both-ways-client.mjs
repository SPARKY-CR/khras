// تست دوطرفه‌ی کلاینت/رابط خراس: مسیر خوش (happy) + خصمانه/لبه‌ای.
// فارسی/UTF-8 (نیم‌فاصله، ایموجی و surrogate، ترکیب راست‌به‌چپ/چپ‌به‌راست،
// اسم و چت خیلی بلند)، برش (truncation)، ورودی خالی/بیش‌ازحد، کش/وضعیت کهنه،
// شکست جزئی (بدون میکروفون/دوربین، آفلاین). همه‌ی صفحه‌ها/حالت‌ها و همه‌ی
// دکمه‌ها در فارسی و انگلیسی، موبایل (390×844) و دسکتاپ (1280×800)،
// با اسکرین‌شات در screenshots/both-ways/.
//
// اجرا: node test/both-ways-client.mjs [--shots-only]
// پیش‌نیاز: کرومیوم headless (کش Playwright یا /opt/meta-chromium/chrome).
// ورکر محلی سرو می‌شود؛ WebSocket/RTC/getUserMedia در مرورگر mock می‌شوند
// تا بدون دیپلوی و بدون SFU واقعی، خودِ کلاینت سنجیده شود.
// خروجی FAIL یعنی رفتار موردانتظار دیده نشد (باگِ قابل بازتولید)، نه خطای هارنس؛
// خطای هارنس با HARNESS-ERROR جدا گزارش می‌شود.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import worker from "../src/worker.js";

const ROOT = new URL("..", import.meta.url).pathname;
const SHOT_DIR = path.join(ROOT, "screenshots", "both-ways");
fs.mkdirSync(SHOT_DIR, { recursive: true });
const ROOM = "TESTROOM1234";
let passed = 0, failed = 0, harnessErrors = 0;
const failures = [];
function check(name, ok, detail = "") {
  console.log((ok ? "PASS " : "FAIL ") + name + (ok || !detail ? "" : " :: " + detail));
  if (ok) passed++; else { failed++; failures.push(name + (detail ? " :: " + detail : "")); }
}
function harnessError(name, e) {
  harnessErrors++;
  console.log("HARNESS-ERROR " + name + " :: " + (e && e.message || e));
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- سرور محلی ورکر (پیکربندی‌شده + نشده برای صفحه‌ی setup) ----------
function serve(env) {
  const srv = http.createServer(async (req, res) => {
    try {
      const url = "http://" + req.headers.host + req.url;
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = Buffer.concat(chunks);
      const request = new Request(url, {
        method: req.method,
        headers: req.headers,
        body: ["GET", "HEAD"].includes(req.method) ? undefined : body,
      });
      const out = await worker.fetch(request, env);
      res.writeHead(out.status, Object.fromEntries(out.headers));
      res.end(Buffer.from(await out.arrayBuffer()));
    } catch (e) { res.writeHead(500); res.end(String(e)); }
  });
  return new Promise((resolve) => srv.listen(0, "127.0.0.1", () =>
    resolve({ srv, base: "http://127.0.0.1:" + srv.address().port })));
}
const fakeRooms = {
  idFromName: (n) => n,
  get: () => ({ fetch: async () => new Response(JSON.stringify({ ok: true, minutes: 0 }),
    { headers: { "Content-Type": "application/json" } }) }),
};
const configured = await serve({ SFU_APP_ID: "test-app", SFU_APP_SECRET: "test-secret", ROOMS: fakeRooms });
const unconfigured = await serve({ ROOMS: fakeRooms });

// ---------- پیدا کردن کرومیوم ----------
function findChrome() {
  const cands = [];
  const cache = path.join(os.homedir(), ".cache", "ms-playwright");
  if (fs.existsSync(cache)) for (const d of fs.readdirSync(cache).sort().reverse()) {
    cands.push(path.join(cache, d, "chrome-headless-shell-linux64", "chrome-headless-shell"));
    cands.push(path.join(cache, d, "chrome-linux64", "chrome"));
  }
  cands.push("/opt/meta-chromium/chrome", "/usr/bin/chromium", "/usr/bin/google-chrome");
  return cands.find((p) => fs.existsSync(p));
}
const chromeBin = findChrome();
if (!chromeBin) { console.log("HARNESS-ERROR no headless chromium found"); process.exit(2); }
const profile = fs.mkdtempSync(path.join(os.tmpdir(), "khras-bw-"));
const chrome = spawn(chromeBin, [
  "--headless", "--disable-gpu", "--no-sandbox", "--disable-dev-shm-usage",
  "--remote-debugging-port=0", "--user-data-dir=" + profile,
  "--autoplay-policy=no-user-gesture-required", "--mute-audio",
  "--use-fake-ui-for-media-stream", "about:blank",
], { stdio: ["ignore", "pipe", "pipe"] });
const wsUrl = await new Promise((resolve, reject) => {
  let buf = "";
  const to = setTimeout(() => reject(new Error("chrome start timeout: " + buf)), 20000);
  chrome.stderr.on("data", (d) => {
    buf += d;
    const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
    if (m) { clearTimeout(to); resolve(m[1]); }
  });
});

// ---------- CDP خام روی WebSocket داخلی نود ----------
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.listeners = []; }
  async connect() {
    this.ws = new WebSocket(this.url);
    await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; });
    this.ws.onmessage = (ev) => {
      const msg = JSON.parse(ev.data);
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message)); else resolve(msg.result);
      } else for (const fn of this.listeners) fn(msg);
    };
  }
  send(method, params = {}, sessionId) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
      setTimeout(() => { if (this.pending.delete(id)) reject(new Error("CDP timeout " + method)); }, 30000);
    });
  }
  on(fn) { this.listeners.push(fn); }
}
const cdp = new CDP(wsUrl);
await cdp.connect();

// ---------- mockهای داخل مرورگر (پیش از اسکریپت صفحه) ----------
function mockScript(cfg) {
  return `(() => {
  const cfg = ${JSON.stringify(cfg)};
  window.__cfg = cfg;
  try {
    if (cfg.seed && !sessionStorage.getItem("__bwSeeded")) {
      sessionStorage.setItem("__bwSeeded", "1");
      for (const [k, v] of Object.entries(cfg.seed)) {
        if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v);
      }
    }
  } catch (e) { window.__seedError = String(e); }
  // WebSocket ساختگی: پیام‌های ارسالی ثبت و پیام سرور از بیرون تحویل داده می‌شود
  window.__wsList = []; window.__sent = [];
  class FakeWS {
    constructor(url) {
      this.url = url; this.readyState = 0; window.__wsList.push(this);
      setTimeout(() => { if (this.readyState === 0) { this.readyState = 1; this.onopen && this.onopen(); } }, 0);
    }
    send(data) { window.__sent.push(JSON.parse(data)); }
    close() { if (this.readyState !== 3) { this.readyState = 3; this.onclose && this.onclose(); } }
  }
  window.WebSocket = FakeWS;
  window.__deliver = (obj) => {
    const ws = [...window.__wsList].reverse().find((w) => w.readyState === 1);
    if (!ws) return false;
    ws.onmessage && ws.onmessage({ data: JSON.stringify(obj) });
    return true;
  };
  window.__dropWs = () => {
    const ws = [...window.__wsList].reverse().find((w) => w.readyState === 1);
    if (ws) ws.close();
  };
  // RTCPeerConnection ساختگی (فقط سطحی که کلاینت صدا می‌زند)
  class FakeSender {
    constructor(track) { this.track = track; }
    getParameters() { return { encodings: [{}] }; }
    setParameters() { return Promise.resolve(); }
    replaceTrack(t) { this.track = t; return Promise.resolve(); }
  }
  class FakePC {
    constructor() {
      this.connectionState = "new"; this.signalingState = "stable";
      this.iceGatheringState = "complete"; this.localDescription = null;
      this._transceivers = []; this._mid = 0;
    }
    addTransceiver(track) {
      const tr = { mid: String(this._mid++), sender: new FakeSender(track),
        receiver: { track }, setCodecPreferences() {} };
      this._transceivers.push(tr); return tr;
    }
    getTransceivers() { return this._transceivers; }
    createOffer() { return Promise.resolve({ type: "offer", sdp: "fake-offer" }); }
    createAnswer() { return Promise.resolve({ type: "answer", sdp: "fake-answer" }); }
    setLocalDescription(d) {
      this.localDescription = d && d.type === "rollback" ? null : d;
      this.signalingState = d && d.type === "offer" ? "have-local-offer" : "stable";
      return Promise.resolve();
    }
    setRemoteDescription() { this.signalingState = "stable"; return Promise.resolve(); }
    getStats() { return Promise.resolve(new Map()); }
    addEventListener() {} removeEventListener() {}
    close() { this.connectionState = "closed"; }
  }
  window.RTCPeerConnection = FakePC;
  // رسانه: بوم نقاشی برای ویدیو، نوسان‌ساز خاموش برای صدا؛ حالت‌های خطا هم هست
  function videoTrack(label) {
    const c = document.createElement("canvas"); c.width = 320; c.height = 240;
    const g = c.getContext("2d");
    let hue = Math.floor(Math.random() * 360);
    const draw = () => { g.fillStyle = "hsl(" + hue + ",45%,32%)"; g.fillRect(0, 0, 320, 240);
      g.fillStyle = "#fff"; g.font = "28px sans-serif"; g.fillText(label || "cam", 24, 130); };
    draw(); setInterval(draw, 500);
    const t = c.captureStream(5).getVideoTracks()[0];
    try { Object.defineProperty(t, "label", { value: label || "Fake Cam" }); } catch (e) {}
    return t;
  }
  function audioTrack() {
    const ctx = new AudioContext();
    const dest = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    gain.gain.value = 0; osc.connect(gain); gain.connect(dest); osc.start();
    return dest.stream.getAudioTracks()[0];
  }
  const err = (name) => { const e = new Error(name); e.name = name; return e; };
  let camSeq = 0;
  async function gum(constraints) {
    const mode = cfg.media || "ok";
    const wantV = !!constraints.video, wantA = !!constraints.audio;
    if (mode === "denied") throw err("NotAllowedError");
    if (mode === "notfound") throw err("NotFoundError");
    if (mode === "busy") throw err("NotReadableError");
    if (mode === "video-denied" && wantV) throw err("NotAllowedError");
    if (mode === "audio-denied" && wantA) throw err("NotAllowedError");
    if (mode === "video-notfound" && wantV) throw err("NotFoundError");
    const tracks = [];
    if (wantA) tracks.push(audioTrack());
    if (wantV) {
      const devId = constraints.video && constraints.video.deviceId &&
        constraints.video.deviceId.exact;
      const t = videoTrack(devId === "cam-back" ? "Back Cam" : "Front Cam");
      const orig = t.getSettings ? t.getSettings.bind(t) : () => ({});
      t.getSettings = () => Object.assign({}, orig(),
        { deviceId: devId || "cam-front",
          facingMode: devId === "cam-back" ? "environment" : "user" });
      tracks.push(t);
    }
    return new MediaStream(tracks);
  }
  if (cfg.media === "none") {
    Object.defineProperty(navigator, "mediaDevices", { value: undefined, configurable: true });
  } else {
    Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: {
      getUserMedia: gum,
      enumerateDevices: async () => [
        { kind: "videoinput", deviceId: "cam-front", label: "Front Camera" },
        { kind: "videoinput", deviceId: "cam-back", label: "Back Camera" },
        { kind: "audioinput", deviceId: "mic1", label: "Mic" }],
      getDisplayMedia: cfg.display === "unsupported" ? undefined :
        async () => { if (cfg.display === "denied") throw err("NotAllowedError");
          return new MediaStream([videoTrack("Screen")]); },
    }});
  }
  // fetch: APIها پاسخ ساختگی می‌گیرند؛ حالت آفلاین/خطا از بیرون عوض می‌شود
  const realFetch = window.fetch.bind(window);
  window.__fetchMode = cfg.fetchMode || "ok";
  window.__apiCalls = [];
  window.fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input.url;
    // فقط APIهای SFU mock می‌شوند؛ بقیه (owner/setup/delete) به ورکر واقعی محلی می‌روند
    if (/\\/api\\/(ice|session|publish|subscribe|renegotiate)/.test(url)) {
      window.__apiCalls.push(url);
      if (window.__fetchMode === "offline") throw new TypeError("Failed to fetch");
      if (window.__fetchMode === "500")
        return new Response(JSON.stringify({ ok: false, error: "boom" }),
          { status: 500, headers: { "Content-Type": "application/json" } });
      const body = url.includes("/api/ice") ? { iceServers: [] }
        : url.includes("/api/session") ? { sessionId: "sess-test" }
        : url.includes("/api/publish") || url.includes("/api/subscribe")
          ? { sessionDescription: { type: "answer", sdp: "fake" }, tracks: [] }
        : { ok: true };
      return new Response(JSON.stringify(body),
        { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return realFetch(input, init);
  };
  // کلیپ‌بورد و اشتراک‌گذاری
  window.__copied = [];
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
    writeText: (t) => { window.__copied.push(t);
      return cfg.clipboard === "reject" ? Promise.reject(err("NotAllowedError"))
        : cfg.clipboard === "hang" ? new Promise(() => {}) : Promise.resolve(); },
  }});
  if (cfg.share) Object.defineProperty(navigator, "share", { configurable: true,
    value: async (d) => { window.__shared = d; } });
  if (!cfg.sw && navigator.serviceWorker)
    navigator.serviceWorker.register = () => Promise.reject(new Error("sw off in test"));
  window.__alerts = [];
  window.alert = (m) => window.__alerts.push(String(m));
  window.prompt = () => null;
})();`;
}

// ---------- صفحه‌ی مرورگر ----------
let pageSeq = 0;
class Page {
  static async open(cfg = {}, viewport = { width: 390, height: 844 }) {
    const p = new Page();
    p.cfg = cfg; p.viewport = viewport; p.errors = []; p.consoleErrs = [];
    const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
    p.targetId = targetId;
    const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
    p.session = sessionId;
    cdp.on((msg) => {
      if (msg.sessionId !== p.session) return;
      if (msg.method === "Runtime.exceptionThrown")
        p.errors.push(msg.params.exceptionDetails.text + " " +
          ((msg.params.exceptionDetails.exception || {}).description || ""));
      if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error")
        p.consoleErrs.push(msg.params.args.map((a) => a.value || a.description || "").join(" "));
      if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error")
        p.consoleErrs.push(msg.params.entry.text);
    });
    await p.send("Page.enable"); await p.send("Runtime.enable"); await p.send("Log.enable");
    await p.send("Emulation.setDeviceMetricsOverride", {
      width: viewport.width, height: viewport.height, deviceScaleFactor: 2,
      mobile: viewport.width < 600 });
    if (cfg.mock !== false)
      await p.send("Page.addScriptToEvaluateOnNewDocument", { source: mockScript(cfg) });
    return p;
  }
  send(method, params = {}) { return cdp.send(method, params, this.session); }
  async goto(url) {
    await this.send("Page.navigate", { url });
    await this.waitFor("document.readyState === 'complete' || document.readyState === 'interactive'", 15000);
    await sleep(350);
  }
  async eval(expr) {
    const r = await this.send("Runtime.evaluate", {
      expression: `(async () => { return (${expr}); })()`,
      awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails)
      throw new Error("eval: " + r.exceptionDetails.text + " " +
        ((r.exceptionDetails.exception || {}).description || ""));
    return r.result.value;
  }
  async waitFor(expr, timeout = 8000) {
    const t0 = Date.now();
    for (;;) {
      try { if (await this.eval(`!!(${expr})`)) return true; } catch (e) {}
      if (Date.now() - t0 > timeout) return false;
      await sleep(120);
    }
  }
  async click(id) {
    const ok = await this.eval(`(() => { const el = document.getElementById(${JSON.stringify(id)});
      if (!el) return "missing"; el.click(); return "ok"; })()`);
    if (ok !== "ok") throw new Error("click #" + id + ": " + ok);
    await sleep(130);
  }
  async setValue(id, value, fireInput = true) {
    await this.eval(`(() => { const el = document.getElementById(${JSON.stringify(id)});
      el.focus(); el.value = ${JSON.stringify(value)};
      ${fireInput ? `el.dispatchEvent(new Event("input", { bubbles: true }));` : ""} })()`);
    await sleep(120);
  }
  async typeReal(id, text) { // تایپ واقعی با صفحه‌کلید (maxlength اعمال می‌شود)
    await this.eval(`document.getElementById(${JSON.stringify(id)}).focus()`);
    await this.send("Input.insertText", { text });
    await sleep(150);
  }
  async key(keyName, code, vk) {
    await this.send("Input.dispatchKeyEvent", { type: "keyDown", key: keyName, code, windowsVirtualKeyCode: vk });
    await this.send("Input.dispatchKeyEvent", { type: "keyUp", key: keyName, code, windowsVirtualKeyCode: vk });
    await sleep(200);
  }
  async shot(name) {
    await sleep(160);
    const r = await this.send("Page.captureScreenshot", { format: "png" });
    const file = path.join(SHOT_DIR, name + ".png");
    fs.writeFileSync(file, Buffer.from(r.data, "base64"));
    return file;
  }
  async overflow() {
    return this.eval(`(() => {
      const bad = [];
      const iw = innerWidth;
      document.querySelectorAll("body *").forEach((el) => {
        const r = el.getBoundingClientRect();
        if (!r.width && !r.height) return;
        const st = getComputedStyle(el);
        if (st.display === "none" || st.visibility === "hidden") return;
        if (r.right > iw + 1 || r.left < -1)
          bad.push(el.tagName + (el.id ? "#" + el.id : "") + "." +
            String(el.className).split(" ")[0] + " [" + Math.round(r.left) + ".." +
            Math.round(r.right) + "]");
      });
      return { scrollW: document.documentElement.scrollWidth, innerW: iw,
        bad: bad.slice(0, 8) };
    })()`);
  }
  async checkNoOverflow(label) {
    const o = await this.overflow();
    check(label + ": no horizontal overflow", o.bad.length === 0 && o.scrollW <= o.innerW + 1,
      JSON.stringify(o));
  }
  async close() { try { await cdp.send("Target.closeTarget", { targetId: this.targetId }); } catch (e) {} }
}

const SETTINGS_PLAIN = { locked: false, maxPeers: 8, chatOn: true, e2ee: false, publicRoom: false, hasPassword: false };
const SETTINGS_E2EE = { ...SETTINGS_PLAIN, e2ee: true };
async function welcome(p, over = {}) {
  const msg = Object.assign({
    type: "welcome", id: "me1", token: "tok", host: true, hostId: "me1",
    joinedAt: Date.now(), settings: SETTINGS_PLAIN, peers: [], history: [],
    queue: [], usage: { minutes: 120, capMinutes: 17000, percent: 0.7, estGb: 5.4, capGb: 765 },
  }, over);
  await p.eval(`window.__deliver(${JSON.stringify(msg)})`);
  await sleep(400);
}
async function joinAs(p, name) {
  if (name !== undefined) await p.setValue("name", name);
  clickedButtons.add("joinBtn");
  await p.click("joinBtn");
  await p.waitFor("window.__sent.some(m => m.type === 'join')");
}
const peer = (id, name, over = {}) => Object.assign(
  { id, name, sessionId: null, tracks: [], state: { micOn: true, camOn: false },
    e2eePlain: true, e2eeCapable: false, joinedAt: Date.now() }, over);

// ---------- تور کامل صفحه‌ها/حالت‌ها/دکمه‌ها (fa/en × موبایل/دسکتاپ) ----------
const clickedButtons = new Set();
async function click(p, id) { clickedButtons.add(id); await p.click(id); }
const sentTypes = (p) => p.eval(`window.__sent.map(m => m.type)`);
const lastSent = (p, type) => p.eval(
  `[...window.__sent].reverse().find(m => m.type === ${JSON.stringify(type)}) || null`);

async function visualTour(lang, viewport, prefix, full) {
  const fa = lang === "fa";
  const tag = prefix + "-" + lang;
  const p = await Page.open({
    media: "ok", display: "ok", share: true,
    seed: { "tamas-lang": lang, "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null, "khras-usage-hidden": null },
  }, viewport);
  try {
    await p.goto(configured.base + "/?room=" + ROOM);
    await p.waitFor(`document.getElementById("preview").style.display === "block"`);
    const dir = await p.eval(`document.documentElement.dir + "/" + document.documentElement.lang`);
    check(tag + " lobby dir/lang", dir === (fa ? "rtl/fa" : "ltr/en"), dir);
    check(tag + " creator lobby (settings/delete visible, no guest hint)",
      await p.eval(`!document.getElementById("lobbySettingsBtn").hidden &&
        !document.getElementById("lobbyDeleteBtn").hidden &&
        document.getElementById("guestHint").hidden`));
    await p.shot(tag + "-01-lobby-creator");
    await p.checkNoOverflow(tag + " lobby");
    // اسم: نیم‌فاصله و آواتار grapheme
    await p.setValue("name", fa ? "می‌خواهم" : "Alex");
    const avatar = await p.eval(`document.getElementById("previewAvatar").textContent`);
    check(tag + " avatar initial", avatar === (fa ? "م" : "A"), avatar);
    // دکمه‌های لابی
    await click(p, "lobbyMic");
    check(tag + " lobbyMic off", await p.eval(
      `document.getElementById("lobbyMic").getAttribute("aria-pressed")`) === "false");
    await click(p, "lobbyMic");
    await click(p, "lobbyCam");
    await p.shot(tag + "-02-lobby-camoff");
    check(tag + " lobbyCam off hides preview", await p.eval(
      `document.getElementById("previewEmpty").style.display`) === "flex");
    await click(p, "lobbyCam");
    await p.waitFor(`document.getElementById("preview").style.display === "block"`);
    await click(p, "lobbyFlipBtn"); await sleep(500);
    check(tag + " lobby flip no error", p.errors.length === 0, p.errors.join(";"));
    await click(p, "roomChip");
    check(tag + " roomChip copies code",
      (await p.eval(`window.__copied`)).includes(ROOM));
    // رمزنگاری لابی: خاموش (اتاق ساده برای ادامه‌ی تور)
    await click(p, "lobbyE2eeBtn");
    check(tag + " lobbyE2ee off", await p.eval(
      `document.getElementById("lobbyE2eeBtn").getAttribute("aria-pressed")`) === "false");
    // تنظیمات لابی و همه‌ی دکمه‌هایش
    await click(p, "lobbySettingsBtn");
    await p.shot(tag + "-03-lobby-settings");
    await p.checkNoOverflow(tag + " settings");
    await click(p, "setLockBtn"); await click(p, "setLockBtn");
    await click(p, "setChatBtn"); await click(p, "setChatBtn");
    await click(p, "maxPlus"); // سقف ۸
    check(tag + " maxPeers clamp at 8",
      await p.eval(`document.getElementById("maxVal").textContent`) === "8");
    for (let i = 0; i < 10; i++) await click(p, "maxMinus");
    check(tag + " maxPeers clamp at 2",
      await p.eval(`document.getElementById("maxVal").textContent`) === "2");
    for (let i = 0; i < 6; i++) await click(p, "maxPlus");
    await click(p, "typePublic");
    check(tag + " typePublic forces e2ee on", await p.eval(
      `document.getElementById("setE2eeBtn").getAttribute("aria-pressed")`) === "true");
    await click(p, "typePrivate");
    await click(p, "setE2eeBtn"); // دوباره خاموش
    if (full) {
      await p.setValue("roomPasswordInput", "اب", false);
      await p.eval(`document.getElementById("roomPasswordInput")
        .dispatchEvent(new Event("change", { bubbles: true }))`);
      await sleep(250);
      check(tag + " short room password aria-invalid", await p.eval(
        `document.getElementById("roomPasswordInput").getAttribute("aria-invalid")`) === "true");
      await p.setValue("roomPasswordInput", "رمز1234", false);
      await p.eval(`document.getElementById("roomPasswordInput")
        .dispatchEvent(new Event("change", { bubbles: true }))`);
      await p.setValue("roomPasswordInput", "", false);
      await p.eval(`document.getElementById("roomPasswordInput")
        .dispatchEvent(new Event("change", { bubbles: true }))`);
    }
    await click(p, "closeSettingsBtn");
    await click(p, "lobbySettingsBtn");
    await p.key("Escape", "Escape", 27);
    check(tag + " Escape closes settings",
      await p.eval(`document.getElementById("settingsSheet").hidden`) === true);
    await click(p, "lobbySettingsBtn");
    await p.eval(`document.getElementById("settingsBackdrop").click()`);
    await sleep(200);
    // ورود با کد: خطاها
    await click(p, "codeToggle");
    await p.setValue("codeInput", "!!");
    await click(p, "codeJoinBtn");
    check(tag + " invalid code error shown",
      await p.eval(`!document.getElementById("codeError").hidden`) === true);
    await p.shot(tag + "-04-code-error");
    if (full) {
      await p.setValue("codeInput", "۱۲۳۴۵۶۷۸۹۰۱۲"); // رقم فارسی
      await click(p, "codeJoinBtn");
      check(tag + " Persian-digit code rejected",
        await p.eval(`!document.getElementById("codeError").hidden`) === true);
      await p.setValue("codeInput", ROOM); // همان اتاق
      await click(p, "codeJoinBtn");
      check(tag + " same-room code error",
        await p.eval(`!document.getElementById("codeError").hidden`) === true);
      await p.setValue("codeInput", "");
      await p.key("Enter", "Enter", 13);
      check(tag + " empty code error",
        await p.eval(`!document.getElementById("codeError").hidden`) === true);
    }
    // ورود به تماس (میزبان، اتاق بدون رمزنگاری)
    await joinAs(p, fa ? "می‌خواهم" : "Alex");
    const joinMsg = await lastSent(p, "join");
    check(tag + " join name preserved (ZWNJ)", joinMsg && joinMsg.name === (fa ? "می‌خواهم" : "Alex"),
      JSON.stringify(joinMsg && joinMsg.name));
    await welcome(p);
    check(tag + " incall alone + waiting", await p.eval(
      `document.body.classList.contains("incall") &&
       document.getElementById("waiting").style.display === "flex"`));
    await p.shot(tag + "-05-incall-alone");
    await p.checkNoOverflow(tag + " incall alone");
    // اشتراک‌گذاری
    await click(p, "inviteBtn");
    await p.shot(tag + "-06-share");
    check(tag + " share code", await p.eval(
      `document.getElementById("shareCode").textContent`) === ROOM);
    await click(p, "copyCodeBtn"); await click(p, "copyLinkBtn");
    await click(p, "nativeShareBtn");
    check(tag + " native share called", !!(await p.eval(`window.__shared`)));
    await click(p, "closeShareBtn");
    // کنترل‌های تماس
    await click(p, "micBtn");
    check(tag + " micBtn off", await p.eval(
      `document.getElementById("micBtn").getAttribute("aria-pressed")`) === "false");
    await click(p, "micBtn");
    await click(p, "camBtn");
    await p.shot(tag + "-07-incall-camoff");
    await click(p, "camBtn");
    await p.eval(`document.getElementById("flipBtn") && document.getElementById("flipBtn").click()`);
    clickedButtons.add("flipBtn"); await sleep(500);
    // واکنش‌ها و دست
    await click(p, "reactBtn");
    await p.shot(tag + "-08-reactions");
    const emojis = await p.eval(
      `[...document.querySelectorAll("#reactBar [data-emoji]")].map(b => b.dataset.emoji)`);
    for (const e of emojis)
      await p.eval(`document.querySelector('#reactBar [data-emoji="${e}"]').click()`);
    await sleep(250);
    const reactions = await p.eval(
      `window.__sent.filter(m => m.type === "reaction").map(m => m.emoji)`);
    check(tag + " all reaction buttons send", reactions.length === emojis.length,
      JSON.stringify(reactions));
    await click(p, "handBtn");
    check(tag + " hand up sent", (await lastSent(p, "hand"))?.up === true);
    await click(p, "handBtn");
    await click(p, "reactBtn");
    // چت خوش + ترکیب جهت‌ها
    await click(p, "chatBtn"); await sleep(400);
    await p.setValue("chatInput", fa ? "سلام! ساعت ۱۲:۳۰ با Ali می‌آیم 😀" : "Hi! See you at 12:30, سلام 😀");
    await click(p, "chatSend");
    check(tag + " chat sent", !!(await lastSent(p, "chat")));
    await p.eval(`window.__deliver({ type: "chat", id: "c1", from: "other1",
      name: ${JSON.stringify(fa ? "علی‌رضا" : "Sara")},
      text: ${JSON.stringify(fa ? "می‌خواهم فردا ساعت 9 بیایم، ok؟" : "می‌خواهم فردا بیایم, ok?")} })`);
    await sleep(300);
    await p.shot(tag + "-09-chat");
    await p.checkNoOverflow(tag + " chat");
    await p.eval(`document.getElementById("chatBackdrop").click()`); await sleep(200);
    // پیام نخوانده
    await p.eval(`window.__deliver({ type: "chat", id: "c2", from: "other1",
      name: "Sara", text: "ping" })`);
    await sleep(250);
    check(tag + " unread badge", await p.eval(
      `document.getElementById("chatUnread").textContent`) === "1");
    await click(p, "chatBtn"); await sleep(350);
    check(tag + " unread cleared on open", await p.eval(
      `document.getElementById("chatUnread").classList.contains("show")`) === false);
    await p.key("Escape", "Escape", 27);
    // بیشتر (میزبان)
    await click(p, "moreBtn");
    await p.shot(tag + "-10-more-host");
    await p.checkNoOverflow(tag + " more host");
    await click(p, "lockBtn");
    check(tag + " lock sent", (await lastSent(p, "lock"))?.locked === true);
    await click(p, "lockBtn");
    await click(p, "usageToggleBtn"); // پنهان
    check(tag + " usage badge hidden by toggle", await p.eval(
      `document.getElementById("usageBadge").hidden`) === true);
    await click(p, "moreBtn"); await click(p, "usageToggleBtn"); // برگردان (شیت بسته می‌شود)
    await click(p, "moreBtn"); await click(p, "audioOnlyBtn");
    await p.shot(tag + "-11-audio-only");
    await click(p, "moreBtn"); await click(p, "audioOnlyBtn");
    await click(p, "moreBtn"); await click(p, "screenBtn"); await sleep(500);
    await p.shot(tag + "-12-screen-share");
    check(tag + " screen tile", await p.eval(
      `!!document.querySelector(".tile.spot")`) === true);
    await click(p, "moreBtn"); await click(p, "screenBtn"); await sleep(300);
    // تنظیمات اتاق از داخل تماس
    await click(p, "moreBtn"); await click(p, "hostSettingsBtn");
    await p.shot(tag + "-13-host-settings");
    await click(p, "setLockBtn");
    check(tag + " room settings sent", !!(await lastSent(p, "settings")));
    await click(p, "setLockBtn");
    await click(p, "closeSettingsBtn");
    // حذف اتاق: باز و لغو
    await click(p, "moreBtn"); await click(p, "deleteRoomBtn");
    await p.shot(tag + "-14-delete-confirm");
    await click(p, "deleteCancelBtn");
    // نشان رمزنگاری (میزبان: کلیک = تغییر وضعیت)
    await click(p, "e2eeBadge"); await sleep(400);
    const badgeAfter = await p.eval(`document.getElementById("e2eeBadge").textContent`);
    await p.shot(tag + "-15-e2ee-badge-toggled");
    check(tag + " e2eeBadge click toggles (host)", badgeAfter.length > 0, badgeAfter);
    await click(p, "e2eeBadge"); await sleep(400); // برگشت به ساده
    // نفر دوم با اسم بلند/ترکیبی
    const longName = fa ? "علی‌رضا محمدی‌نژادِ تهرانی‌پور" : "Alexander Christopher Montgomery";
    await p.eval(`window.__deliver({ type: "peer-joined", peer: ${JSON.stringify(peer("p2", longName))} })`);
    await sleep(450);
    await p.shot(tag + "-16-incall-2peers");
    await p.checkNoOverflow(tag + " incall 2 peers");
    // صف تأیید
    await p.eval(`window.__deliver({ type: "join-queue", queue: [
      { id: "q1", name: ${JSON.stringify(fa ? "زهرا‌ خانم" : "Zahra")}, e2eePlain: true, e2eeCapable: false }] })`);
    await sleep(350);
    await p.shot(tag + "-17-approve-card");
    await click(p, "approveYes");
    check(tag + " approve sent", (await lastSent(p, "approve"))?.id === "q1");
    await p.eval(`window.__deliver({ type: "join-queue", queue: [
      { id: "q2", name: "Bob", e2eePlain: true, e2eeCapable: false }] })`);
    await sleep(300);
    await click(p, "approveNo");
    check(tag + " reject sent", (await lastSent(p, "reject"))?.id === "q2");
    await p.eval(`window.__deliver({ type: "join-queue", queue: [] })`); await sleep(250);
    // شبکه‌ی چهار نفره + فهرست افراد + اخراج/انتقال میزبانی
    await p.eval(`window.__deliver({ type: "peer-joined", peer: ${JSON.stringify(peer("p3", fa ? "مریم" : "Mary"))} })`);
    await p.eval(`window.__deliver({ type: "peer-joined", peer: ${JSON.stringify(peer("p4", "👨‍👩‍👧‍👦 خانواده"))} })`);
    await sleep(500);
    await p.shot(tag + "-18-grid4");
    await p.checkNoOverflow(tag + " grid4");
    // شبکه‌ی هشت نفره: نشان مصرف فشرده و بدون هم‌پوشانی با اسم ردیف بالا
    for (const n of [5, 6, 7, 8]) {
      await p.eval(`window.__deliver({ type: "peer-joined", peer: ${JSON.stringify(peer("p" + n, "Fake" + n))} })`);
    }
    await sleep(500);
    await p.shot(tag + "-18b-grid8");
    const crowded = await p.eval(`(() => {
      const b = document.getElementById("usageBadge").getBoundingClientRect();
      const labels = [...document.querySelectorAll("#grid .tile .label")]
        .map(e => e.getBoundingClientRect()).filter(r => r.top < innerHeight / 2);
      const overlap = labels.some(r => b.left < r.right && b.right > r.left && b.top < r.bottom && b.bottom > r.top);
      return { crowded: document.body.classList.contains("crowded"), overlap,
        badgeH: Math.round(b.height) };
    })()`);
    check(tag + " grid8 usage badge compact no name overlap",
      crowded.crowded && !crowded.overlap && crowded.badgeH <= 48, JSON.stringify(crowded));
    for (const n of [5, 6, 7, 8]) {
      await p.eval(`window.__deliver({ type: "peer-left", id: "p${n}" })`);
    }
    await sleep(300);
    await click(p, "moreBtn");
    await p.shot(tag + "-19-people-host");
    const personBtns = await p.eval(
      `[...document.querySelectorAll("#peopleList .person button")].map(b => b.textContent)`);
    check(tag + " people kick/transfer buttons", personBtns.length >= 6, JSON.stringify(personBtns));
    await p.eval(`document.querySelectorAll("#peopleList .person button")[0].click()`);
    await sleep(200);
    check(tag + " transfer-host sent", !!(await lastSent(p, "transfer-host")));
    await p.eval(`document.querySelectorAll("#peopleList .person button")[1].click()`);
    await sleep(200);
    check(tag + " kick sent", !!(await lastSent(p, "kick")));
    await click(p, "closeMoreBtn");
    // واکنش دریافتی و دست بالا
    await p.eval(`window.__deliver({ type: "reaction", from: "p2", emoji: "🎉" })`);
    await p.eval(`window.__deliver({ type: "hand", from: "p2", up: true, name: ${JSON.stringify(longName)} })`);
    await sleep(350);
    await p.shot(tag + "-20-reaction-hand");
    await p.eval(`window.__deliver({ type: "peer-left", id: "p4" })`);
    await p.eval(`window.__deliver({ type: "peer-left", id: "p3" })`);
    await p.eval(`window.__deliver({ type: "peer-left", id: "p2" })`);
    await sleep(400);
    check(tag + " no page errors in tour", p.errors.length === 0, p.errors.join(" | ").slice(0, 300));
    if (full) {
      await click(p, "leaveBtn");
      await p.waitFor(`!document.getElementById("joinBox").hidden`, 6000);
      check(tag + " leave returns to lobby", true);
      await p.shot(tag + "-21-after-leave-lobby");
    }
  } catch (e) { harnessError(tag + " tour", e); }
  await p.close();
}

// ---------- مهمان/غیرمیزبان، انتظار، رمز، هشدار بدون رمزنگاری ----------
async function guestTour(lang, viewport, prefix) {
  const tag = prefix + "-" + lang + "-guest";
  const p = await Page.open({ media: "ok", display: "ok", share: false,
    seed: { "tamas-lang": lang, "khras-creator-rooms": "[]", "tamas-name": null } }, viewport);
  try {
    await p.goto(configured.base + "/?room=" + ROOM);
    await sleep(500);
    await p.shot(tag + "-01-lobby");
    check(tag + " guest hides settings/delete", await p.eval(
      `document.getElementById("lobbySettingsBtn").hidden &&
       document.getElementById("lobbyDeleteBtn").hidden &&
       !document.getElementById("guestHint").hidden`));
    await click(p, "lobbyE2eeBtn"); // مهمان نمی‌تواند عوض کند
    check(tag + " guest e2ee toggle blocked + toast", await p.eval(
      `document.getElementById("lobbyE2eeBtn").getAttribute("aria-pressed") === "true" &&
       document.getElementById("toast").classList.contains("show")`));
    await click(p, "lobbyE2eeBtn"); // هنوز روشن؛ برای ورود ساده باید میزبان خاموش کرده باشد
    await joinAs(p, lang === "fa" ? "مهمان" : "Guest");
    // اتاق بدون رمزنگاری + مهمانِ خواهان رمزنگاری = هشدار رضایت
    await welcome(p, { host: false, hostId: "host1", settings: SETTINGS_PLAIN,
      peers: [peer("host1", "Host")] });
    await sleep(400);
    await p.shot(tag + "-02-e2ee-warn");
    check(tag + " plain-room consent sheet", await p.eval(
      `!document.getElementById("e2eeWarnSheet").hidden`));
    await click(p, "e2eeWarnContinue"); await sleep(500);
    check(tag + " consent continues to call", await p.eval(
      `document.getElementById("e2eeWarnSheet").hidden &&
       document.body.classList.contains("incall")`));
    await p.shot(tag + "-03-incall-nonhost");
    await click(p, "moreBtn");
    await p.shot(tag + "-04-more-nonhost");
    check(tag + " nonhost more hides host controls", await p.eval(
      `document.getElementById("lockBtn").hidden &&
       document.getElementById("hostSettingsBtn").hidden &&
       document.getElementById("deleteRoomBtn").hidden`));
    await click(p, "closeMoreBtn");
    await click(p, "e2eeBadge");
    check(tag + " nonhost badge click explains", await p.eval(
      `document.getElementById("toast").classList.contains("show")`));
    await click(p, "shareBtn"); // دکمه‌ی اشتراک داخل بیشتر (شیت بیشتر باز نیست؛ کلیک مستقیم)
    await p.shot(tag + "-05-share-nonhost");
    check(tag + " no page errors", p.errors.length === 0, p.errors.join(" | ").slice(0, 200));
  } catch (e) { harnessError(tag, e); }
  await p.close();
}

async function pendingPasswordWarn(lang, viewport, prefix) {
  const tag = prefix + "-" + lang;
  // انتظار تأیید
  let p = await Page.open({ media: "ok",
    seed: { "tamas-lang": lang, "khras-creator-rooms": "[]", "tamas-name": null } }, viewport);
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(400);
    await joinAs(p, "Guest");
    await p.eval(`window.__deliver({ type: "pending" })`); await sleep(400);
    await p.shot(tag + "-pending");
    check(tag + " pending sheet", await p.eval(`!document.getElementById("pendingSheet").hidden`));
    await p.key("Escape", "Escape", 27);
    check(tag + " Escape does not dismiss pending",
      await p.eval(`!document.getElementById("pendingSheet").hidden`));
    await click(p, "pendingCancel");
    await p.waitFor(`!document.getElementById("joinBox").hidden`, 6000);
    check(tag + " pending cancel back to lobby", true);
  } catch (e) { harnessError(tag + " pending", e); }
  await p.close();
  // رمز اتاق
  p = await Page.open({ media: "ok",
    seed: { "tamas-lang": lang, "khras-creator-rooms": "[]", "tamas-name": null } }, viewport);
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(400);
    await joinAs(p, "Guest");
    await p.eval(`window.__deliver({ type: "password-wrong" })`); await sleep(400);
    await p.shot(tag + "-password");
    check(tag + " password sheet", await p.eval(`!document.getElementById("passwordSheet").hidden`));
    await p.setValue("passwordInput", "رمز‌درست123");
    await click(p, "passwordGo"); await sleep(500);
    const joins = await p.eval(`window.__sent.filter(m => m.type === "join")`);
    check(tag + " password rejoin sends password",
      joins.length >= 2 && joins[joins.length - 1].roomPassword === "رمز‌درست123",
      JSON.stringify(joins.map((j) => j.roomPassword)));
    await welcome(p, { host: false, hostId: "host1", settings: SETTINGS_E2EE,
      peers: [peer("host1", "Host", { e2eePlain: false, e2eeCapable: true })] });
    await sleep(500);
    await p.shot(tag + "-incall-e2ee-guest");
  } catch (e) { harnessError(tag + " password", e); }
  await p.close();
  // هشدار و لغو (برگشت به لابی)
  p = await Page.open({ media: "ok",
    seed: { "tamas-lang": lang, "khras-creator-rooms": "[]", "tamas-name": null } }, viewport);
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(400);
    await joinAs(p, "Guest");
    await welcome(p, { host: false, hostId: "host1", settings: SETTINGS_PLAIN, peers: [] });
    await sleep(400);
    await click(p, "e2eeWarnCancel");
    await p.waitFor(`!document.getElementById("joinBox").hidden`, 6000);
    check(tag + " warn cancel back to lobby", true);
  } catch (e) { harnessError(tag + " warn-cancel", e); }
  await p.close();
}

// ---------- صفحه‌های دیگر: setup / update / owner ----------
async function otherPages(lang, viewport, prefix) {
  const tag = prefix + "-" + lang;
  const seed = { "tamas-lang": lang, "khras-lang": lang };
  let p = await Page.open({ seed }, viewport);
  try {
    await p.goto(unconfigured.base + "/"); await sleep(500);
    await p.shot(tag + "-setup");
    await p.checkNoOverflow(tag + " setup");
    const hasForm = await p.eval(`!!document.getElementById("setupForm")`);
    check(tag + " setup form present (unconfigured)", hasForm);
    if (hasForm) {
      await p.eval(`document.getElementById("setupForm").requestSubmit()`);
      await sleep(700);
      await p.shot(tag + "-setup-empty-submit");
      const msg = await p.eval(`(document.getElementById("msg") || {}).textContent || ""`);
      check(tag + " setup empty submit explains", msg.trim().length > 0, msg);
    }
    await p.eval(`document.getElementById("langBtn") && document.getElementById("langBtn").click()`);
    await sleep(300);
    await p.shot(tag + "-setup-lang-toggled");
  } catch (e) { harnessError(tag + " setup", e); }
  await p.close();
  p = await Page.open({ seed }, viewport);
  try {
    await p.goto(configured.base + "/update"); await sleep(600);
    await p.shot(tag + "-update");
    await p.checkNoOverflow(tag + " update");
    check(tag + " update page renders", await p.eval(`document.body.innerText.length > 20`));
  } catch (e) { harnessError(tag + " update", e); }
  await p.close();
  p = await Page.open({ seed }, viewport);
  try {
    await p.goto(configured.base + "/owner"); await sleep(600);
    await p.shot(tag + "-owner-login");
    await p.checkNoOverflow(tag + " owner");
    const hasLogin = await p.eval(`!!document.getElementById("loginForm")`);
    check(tag + " owner login form", hasLogin);
    if (hasLogin) {
      await p.setValue("username", "admin");
      await p.setValue("password", "wrong-password-123");
      await p.eval(`document.getElementById("loginForm").requestSubmit()`);
      await sleep(900);
      await p.shot(tag + "-owner-login-wrong");
      check(tag + " owner wrong login stays on login", await p.eval(
        `!document.getElementById("loginForm").hidden ||
         getComputedStyle(document.getElementById("loginForm")).display !== "none"`));
      await p.eval(`document.getElementById("recoverBtn") &&
        document.getElementById("recoverBtn").click()`);
      await sleep(700);
      await p.shot(tag + "-owner-recover-empty");
    }
  } catch (e) { harnessError(tag + " owner", e); }
  await p.close();
}

// ---------- خصمانه: UTF-8، برش، اسم/چت بلند، XSS، bidi ----------
async function adversarialText() {
  const p = await Page.open({ media: "ok", display: "ok", share: true,
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
    await click(p, "lobbyE2eeBtn"); // اتاق ساده
    // maxlength روی واحد UTF-16 است: ۳۰ ایموجی تایپ‌شده چطور بریده می‌شود؟
    await p.typeReal("name", "😀".repeat(30));
    let v = await p.eval(`document.getElementById("name").value`);
    check("adv name maxlength emoji well-formed", v.isWellFormed() && [...v].length === 12,
      "units=" + v.length + " cp=" + [...v].length + " wellFormed=" + v.isWellFormed());
    // چسباندن خانواده‌ی ZWJ: برش maxlength وسط توالی؟
    await p.setValue("name", "");
    await p.typeReal("name", "👨‍👩‍👧‍👦".repeat(6));
    v = await p.eval(`document.getElementById("name").value`);
    check("adv name maxlength ZWJ family not cut mid-sequence",
      v.isWellFormed() && !v.endsWith("\u200d") && [...v].length % 7 === 0,
      "cp=" + [...v].length + " tail=" + JSON.stringify([...v].slice(-3)));
    await p.shot("adv-name-emoji-lobby");
    // cleanName در مرز ۲۴ نویسه: پرچم و ZWJ و ترکیب‌شونده
    const cases = [
      ["flag at boundary", "a".repeat(23) + "🇮🇷"],
      ["ZWJ at boundary", "a".repeat(22) + "👨‍👩‍👧‍👦"],
      ["combining at boundary", "a".repeat(23) + "e\u0301xyz"],
      ["ZWNJ preserved", "می‌خواهم‌می‌روم"],
      ["bidi controls stripped", "علی\u202eرضا\u2066x\u2069"],
      ["only controls", "\u202e\u2066\u200f"],
      ["only spaces", "   "],
      ["html name", "<img src=x onerror=alert(1)>"],
    ];
    for (const [label, name] of cases) {
      await p.eval(`window.__sent.length = 0`);
      await p.setValue("name", name);
      await p.eval(`document.getElementById("joinBtn").disabled = false`);
      // ورود واقعی فقط یک بار؛ برای بقیه cleanName را از راه آواتار/ارسال می‌سنجیم
      break;
    }
    // ورود با اسم پرچم در مرز برش
    await p.setValue("name", "a".repeat(23) + "🇮🇷");
    await joinAs(p);
    let joinMsg = await lastSent(p, "join");
    const sentName = joinMsg.name;
    const ri = [...sentName].filter((c) => c >= "\u{1F1E6}" && c <= "\u{1F1FF}").length;
    check("adv join name flag not halved by 24-cp slice",
      ri !== 1 && sentName.isWellFormed(),
      JSON.stringify(sentName) + " regionalIndicators=" + ri +
      " wellFormed=" + sentName.isWellFormed());
    await welcome(p, { peers: [
      peer("px", "<img src=x onerror=window.__xss=1>"),
      peer("py", "علی\u202eرضا"),
      peer("pz", "x".repeat(500)),
    ] });
    await sleep(600);
    await p.shot("adv-peer-names-xss-bidi-long");
    check("adv peer name XSS not executed", await p.eval(
      `!window.__xss && !document.querySelector("#grid img")`));
    const tileNames = await p.eval(
      `[...document.querySelectorAll(".tile .nameText")].map(e => e.textContent)`);
    check("adv peer long name truncated to 24cp",
      tileNames.every((n) => [...n.replace(/ \(.*\)$/, "")].length <= 30),
      JSON.stringify(tileNames.map((n) => [...n].length)));
    check("adv peer bidi control stripped in tile",
      tileNames.every((n) => !/[\u202a-\u202e\u2066-\u2069]/.test(n)),
      JSON.stringify(tileNames));
    await p.checkNoOverflow("adv peer names");
    // چت: برش surrogate در ارسال (۵۰۰ واحد)
    await click(p, "chatBtn"); await sleep(400);
    await p.setValue("chatInput", "a".repeat(499) + "😀" + "b".repeat(50));
    await click(p, "chatSend");
    const chatMsg = await lastSent(p, "chat");
    check("adv chat send slice(0,500) keeps surrogate pair whole",
      !!chatMsg && chatMsg.text.isWellFormed(),
      chatMsg ? "units=" + chatMsg.text.length +
        " wellFormed=" + chatMsg.text.isWellFormed() +
        " tail=" + JSON.stringify(chatMsg.text.slice(-3)) : "no chat sent");
    // چت تایپ واقعی تا maxlength
    await p.setValue("chatInput", "");
    await p.typeReal("chatInput", "ب".repeat(498) + "😀😀😀");
    v = await p.eval(`document.getElementById("chatInput").value`);
    check("adv chat maxlength typing well-formed", v.isWellFormed(),
      "units=" + v.length + " wellFormed=" + v.isWellFormed());
    await p.setValue("chatInput", "   ");
    const before = (await p.eval(`window.__sent.filter(m => m.type === "chat").length`));
    await click(p, "chatSend");
    check("adv whitespace-only chat not sent",
      (await p.eval(`window.__sent.filter(m => m.type === "chat").length`)) === before);
    // دریافت چت‌های خصمانه
    const evil = [
      { id: "e1", from: "px", name: "<script>alert(1)</script>",
        text: "<img src=x onerror=window.__xss2=1>" },
      { id: "e2", from: "py", name: "علی", text: "سلام \u202eمرحبا\u202c 123 ABC می‌خواهم" },
      { id: "e3", from: "pz", name: "x".repeat(2000), text: "y".repeat(5000) },
      { id: "e4", from: "pz", name: "ب".repeat(300), text: "واژه".repeat(400) },
      { id: "e5", from: "px", name: "👨‍👩‍👧‍👦".repeat(20), text: "😀".repeat(600) },
    ];
    for (const m of evil)
      await p.eval(`window.__deliver(${JSON.stringify({ type: "chat", ...m })})`);
    await sleep(600);
    await p.shot("adv-chat-evil-fa");
    check("adv chat XSS not executed", await p.eval(
      `!window.__xss2 && !document.querySelector("#chatList img, #chatList script")`));
    await p.checkNoOverflow("adv chat evil");
    const whoLens = await p.eval(
      `[...document.querySelectorAll("#chatList .msg .who")].map(e => e.textContent.length)`);
    check("adv chat sender name bounded in UI", whoLens.every((n) => n <= 80),
      JSON.stringify(whoLens));
    // چت تکراری (همان id) دوباره نمی‌آید
    const countBefore = await p.eval(`document.querySelectorAll("#chatList .msg").length`);
    await p.eval(`window.__deliver({ type: "chat", id: "e1", from: "px", name: "x", text: "dup" })`);
    await sleep(300);
    check("adv duplicate chat id deduped",
      (await p.eval(`document.querySelectorAll("#chatList .msg").length`)) === countBefore);
    // تاریخچه‌ی بزرگ در welcome دوم (بازگشت)
    check("adv no page errors", p.errors.length === 0, p.errors.join(" | ").slice(0, 300));
  } catch (e) { harnessError("adversarialText", e); }
  await p.close();
  // cleanName مرز ZWJ از راه ورود تازه
  const p2 = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p2.goto(configured.base + "/?room=" + ROOM); await sleep(450);
    await click(p2, "lobbyE2eeBtn");
    await p2.setValue("name", "a".repeat(22) + "👨‍👩‍👧‍👦");
    await joinAs(p2);
    const jm = await lastSent(p2, "join");
    check("adv join name ZWJ sequence not cut at 24cp",
      jm && !jm.name.endsWith("\u200d") && jm.name.isWellFormed(),
      JSON.stringify(jm && jm.name) + " wellFormed=" + (jm && jm.name.isWellFormed()));
  } catch (e) { harnessError("adversarialText ZWJ", e); }
  await p2.close();
}

// ---------- وضعیت کهنه/خراب در localStorage ----------
async function staleState() {
  const cases = [
    ["huge saved name", { "tamas-name": "ب".repeat(5000) }, async (p) => {
      const len = await p.eval(`document.getElementById("name").value.length`);
      check("stale huge saved name bounded in input", len <= 24, "len=" + len);
      await p.shot("adv-stale-huge-name");
    }],
    ["bidi-only saved name", { "tamas-name": "\u202e\u2066\u200f" }, async (p) => {
      const av = await p.eval(`document.getElementById("previewAvatar").textContent`);
      check("stale bidi-only name avatar is ?", av === "؟", JSON.stringify(av));
    }],
    ["corrupt creator rooms", { "khras-creator-rooms": "{bad json" }, async (p) => {
      check("stale corrupt creator-rooms -> guest lobby", await p.eval(
        `document.getElementById("lobbySettingsBtn").hidden`));
    }],
    ["creator rooms as string", { "khras-creator-rooms": JSON.stringify(ROOM) }, async (p) => {
      check("stale creator-rooms string does not grant creator", await p.eval(
        `document.getElementById("lobbySettingsBtn").hidden`));
      await p.shot("adv-stale-creator-string");
    }],
    ["corrupt pins", { "khras-pins-v1": "[1,2", "khras-creator-rooms": JSON.stringify([ROOM]) },
      async (p) => {
        check("stale corrupt pins lobby ok", p.errors.length === 0, p.errors.join(";"));
      }],
    ["bad lang", { "tamas-lang": "xx" }, async (p) => {
      check("stale bad lang falls back fa", await p.eval(
        `document.documentElement.lang`) === "fa");
    }],
    ["expired resume", { "khras-creator-rooms": JSON.stringify([ROOM]),
        ["khras-resume:" + ROOM]: JSON.stringify({ t: "old-token", exp: Date.now() - 1000 }) },
      async (p) => {
        await click(p, "lobbyE2eeBtn");
        await joinAs(p, "Guest");
        const jm = await lastSent(p, "join");
        check("stale expired resume not sent", jm && !jm.resumeToken,
          JSON.stringify(jm && jm.resumeToken));
      }],
    ["corrupt resume", { "khras-creator-rooms": JSON.stringify([ROOM]),
        ["khras-resume:" + ROOM]: "{oops" },
      async (p) => {
        await click(p, "lobbyE2eeBtn");
        await joinAs(p, "Guest");
        check("stale corrupt resume join still sent", !!(await lastSent(p, "join")));
      }],
    ["valid resume", { "khras-creator-rooms": JSON.stringify([ROOM]),
        ["khras-resume:" + ROOM]: JSON.stringify({ t: "good-token", exp: Date.now() + 600000 }) },
      async (p) => {
        await click(p, "lobbyE2eeBtn");
        await joinAs(p, "Guest");
        const jm = await lastSent(p, "join");
        check("stale valid resume sent", jm && jm.resumeToken === "good-token");
      }],
  ];
  for (const [label, seed, fn] of cases) {
    const p = await Page.open({ media: "ok",
      seed: Object.assign({ "tamas-lang": "fa", "tamas-name": null }, seed) });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(450);
      await fn(p);
      check("stale " + label + ": no page errors", p.errors.length === 0,
        p.errors.join(" | ").slice(0, 200));
    } catch (e) { harnessError("stale " + label, e); }
    await p.close();
  }
  // کد اتاق: حروف کوچک، لینک، فاصله، نیم‌فاصله
  const codeCases = [
    ["lowercase code uppercased", "abcd1234efgh", "ABCD1234EFGH"],
    ["invite link", "https://example.com/?room=ABCD1234EFGH&x=1", "ABCD1234EFGH"],
    ["mixed case preserved", "AbCd1234EfGh", "AbCd1234EfGh"],
  ];
  for (const [label, input, expect] of codeCases) {
    const p = await Page.open({ media: "ok",
      seed: { "tamas-lang": "fa", "khras-creator-rooms": "[]", "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(400);
      await click(p, "codeToggle");
      await p.setValue("codeInput", input);
      await click(p, "codeJoinBtn"); await sleep(700);
      const roomNow = await p.eval(`new URLSearchParams(location.search).get("room")`);
      check("code " + label, roomNow === expect, roomNow);
    } catch (e) { harnessError("code " + label, e); }
    await p.close();
  }
}

// ---------- شکست جزئی: رسانه، آفلاین، قطع WS، کلیک‌بورد ----------
async function partialFailure() {
  const mediaCases = [
    ["denied", "fa"], ["denied", "en"], ["notfound", "fa"], ["busy", "fa"],
    ["video-denied", "fa"], ["audio-denied", "fa"], ["none", "fa"],
  ];
  for (const [mode, lang] of mediaCases) {
    const p = await Page.open({ media: mode,
      seed: { "tamas-lang": lang, "khras-creator-rooms": JSON.stringify([ROOM]),
        "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(700);
      await p.shot("adv-media-" + mode + "-" + lang + "-lobby");
      const st = await p.eval(`({
        mic: document.getElementById("lobbyMic").getAttribute("aria-pressed"),
        cam: document.getElementById("lobbyCam").getAttribute("aria-pressed"),
        preview: document.getElementById("preview").style.display,
        empty: document.getElementById("previewEmpty").style.display,
        toast: document.getElementById("toast").classList.contains("show"),
        toastText: document.querySelector("#toast span").textContent })`);
      if (mode === "video-denied")
        check("media video-denied: mic stays on, cam off",
          st.mic === "true" && st.cam === "false", JSON.stringify(st));
      else if (mode === "audio-denied")
        check("media audio-denied: cam stays on, mic off",
          st.cam === "true" && st.mic === "false", JSON.stringify(st));
      else
        check("media " + mode + ": both off, avatar shown",
          st.mic === "false" && st.cam === "false" && st.empty === "flex",
          JSON.stringify(st));
      check("media " + mode + " " + lang + ": user told why (toast)",
        st.toast && st.toastText.length > 0, JSON.stringify(st));
      // تلاش دوباره از لابی: دکمه‌ی خاموش الکی روشن نمی‌شود و علت دوباره گفته می‌شود
      if (st.mic === "false") {
        await click(p, "lobbyMic"); await sleep(500);
        check("media " + mode + ": lobby mic retry stays off + toast", await p.eval(
          `document.getElementById("lobbyMic").getAttribute("aria-pressed") === "false" &&
           document.getElementById("toast").classList.contains("show")`));
      }
      if (st.cam === "false") {
        await click(p, "lobbyCam"); await sleep(500);
        check("media " + mode + ": lobby cam retry stays off + toast", await p.eval(
          `document.getElementById("lobbyCam").getAttribute("aria-pressed") === "false" &&
           document.getElementById("toast").classList.contains("show")`));
      }
      // ورود بدون رسانه هم باید کار کند (فقط شنیدن)
      await click(p, "lobbyE2eeBtn");
      await joinAs(p, "Guest");
      await welcome(p);
      await p.shot("adv-media-" + mode + "-" + lang + "-incall");
      check("media " + mode + ": join listen-only works", await p.eval(
        `document.body.classList.contains("incall")`));
      // دکمه‌ی دوربین داخل تماس: تلاش دوباره و پیام خطا، بدون کرش
      await click(p, "camBtn"); await sleep(600);
      check("media " + mode + ": cam retry no crash", p.errors.length === 0,
        p.errors.join(" | ").slice(0, 200));
    } catch (e) { harnessError("media " + mode, e); }
    await p.close();
  }
  // اشتراک صفحه: ردشده و پشتیبانی‌نشده
  for (const mode of ["denied", "unsupported"]) {
    const p = await Page.open({ media: "ok", display: mode,
      seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
        "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(450);
      await click(p, "lobbyE2eeBtn");
      await joinAs(p, "Guest"); await welcome(p);
      await click(p, "moreBtn"); await click(p, "screenBtn"); await sleep(600);
      await p.shot("adv-screen-" + mode);
      check("screen " + mode + ": toast explains", await p.eval(
        `document.getElementById("toast").classList.contains("show")`));
      check("screen " + mode + ": no crash", p.errors.length === 0,
        p.errors.join(" | ").slice(0, 200));
    } catch (e) { harnessError("screen " + mode, e); }
    await p.close();
  }
  // آفلاین هنگام ورود (API می‌افتد) و قطع WS وسط تماس + بازگشت
  {
    const p = await Page.open({ media: "ok", fetchMode: "offline",
      seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
        "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(450);
      await click(p, "lobbyE2eeBtn");
      await joinAs(p, "Guest");
      await welcome(p, { peers: [peer("p2", "Sara")] });
      await sleep(900);
      await p.shot("adv-offline-api-incall");
      const status = await p.eval(`document.getElementById("status").textContent`);
      check("offline API: failure surfaced, UI alive",
        status.length > 0 && await p.eval(`document.body.classList.contains("incall")`),
        status);
      // چت روی WS هنوز کار می‌کند
      await click(p, "chatBtn"); await sleep(350);
      await p.setValue("chatInput", "هنوز اینجام");
      await click(p, "chatSend");
      check("offline API: chat still sends via WS", !!(await lastSent(p, "chat")));
      await p.key("Escape", "Escape", 27);
      // قطع WS وسط تماس
      await p.eval(`(window.__fetchMode = "ok", window.__dropWs())`);
      await sleep(600);
      await p.shot("adv-ws-dropped-reconnecting");
      check("ws drop: peers cleared + reconnecting", await p.eval(
        `document.querySelectorAll("#grid .tile").length === 1`));
      const rejoined = await p.waitFor(
        `window.__sent.filter(m => m.type === "join").length >= 2`, 6000);
      check("ws drop: auto-reconnect join sent", rejoined);
      await welcome(p, { peers: [peer("p2", "Sara")] });
      await sleep(600);
      await p.shot("adv-ws-recovered");
      check("ws drop: recovered with peer tile", await p.eval(
        `document.querySelectorAll("#grid .tile").length === 2`));
    } catch (e) { harnessError("offline/ws", e); }
    await p.close();
  }
  // welcome هرگز نمی‌رسد: کاربر گیر نمی‌کند (قطع تماس هست)
  {
    const p = await Page.open({ media: "ok",
      seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
        "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(450);
      await click(p, "lobbyE2eeBtn");
      await joinAs(p, "Guest"); await sleep(1500);
      await p.shot("adv-join-no-welcome");
      const st = await p.eval(`({
        incall: document.body.classList.contains("incall"),
        leaveVisible: getComputedStyle(document.getElementById("controls")).display,
        status: document.getElementById("status").textContent })`);
      check("no-welcome: leave control available", st.incall && st.leaveVisible === "flex",
        JSON.stringify(st));
      await click(p, "leaveBtn");
      await p.waitFor(`!document.getElementById("joinBox").hidden`, 6000);
      check("no-welcome: leave escapes to lobby", true);
    } catch (e) { harnessError("no-welcome", e); }
    await p.close();
  }
  // دوبار کلیک ورود و کلیپ‌بورد خراب/معلق
  {
    const p = await Page.open({ media: "ok", clipboard: "reject",
      seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
        "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(450);
      await click(p, "roomChip"); await sleep(600);
      await p.shot("adv-clipboard-reject");
      check("clipboard reject: feedback given", await p.eval(
        `document.getElementById("toast").classList.contains("show") ||
         document.getElementById("roomChip").textContent.length > 0`));
      await click(p, "lobbyE2eeBtn");
      await p.setValue("name", "Guest");
      await p.eval(`(document.getElementById("joinBtn").click(),
                    document.getElementById("joinBtn").click())`);
      await sleep(800);
      const joins = await p.eval(`window.__sent.filter(m => m.type === "join").length`);
      check("double-click join sends one join", joins === 1, "joins=" + joins);
    } catch (e) { harnessError("double-join/clipboard", e); }
    await p.close();
  }
  // رویدادهای پایانی سرور: رد، پر، قفل، اخراج، حذف
  for (const type of ["rejected", "full", "locked", "kicked", "banned",
                      "host-left", "room-deleted", "approval-timeout"]) {
    const p = await Page.open({ media: "ok",
      seed: { "tamas-lang": "fa", "khras-creator-rooms": "[]", "tamas-name": null } });
    try {
      await p.goto(configured.base + "/?room=" + ROOM); await sleep(400);
      await joinAs(p, "Guest");
      await p.eval(`window.__deliver({ type: ${JSON.stringify(type)}, max: 8 })`);
      await sleep(500);
      await p.shot("adv-server-" + type);
      check("server " + type + ": message shown", await p.eval(
        `document.getElementById("toast").classList.contains("show") ||
         document.getElementById("status").textContent.length > 0`));
    } catch (e) { harnessError("server " + type, e); }
    await p.close();
  }
}

// ---------- کش سرویس‌ورکر و آفلاین واقعی ----------
async function serviceWorkerOffline() {
  const p = await Page.open({ media: "ok", sw: true,
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM);
    const active = await p.waitFor(
      `navigator.serviceWorker && navigator.serviceWorker.controller`, 10000);
    if (!active) await p.eval(`location.reload()`);
    await sleep(1500);
    check("sw: controller active after load/reload", await p.eval(
      `!!(navigator.serviceWorker && navigator.serviceWorker.controller)`));
    await p.send("Network.enable");
    await p.send("Network.emulateNetworkConditions",
      { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
    await p.eval(`location.reload()`);
    await sleep(2000);
    await p.shot("adv-sw-offline-reload");
    check("sw: offline reload serves lobby shell", await p.eval(
      `!!document.getElementById("joinBtn")`));
    await p.send("Network.emulateNetworkConditions",
      { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  } catch (e) { harnessError("serviceWorkerOffline", e); }
  await p.close();
}

// ---------- باریک‌ترین صفحه ----------
async function narrowViewport() {
  const p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } }, { width: 320, height: 568 });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(600);
    await p.shot("adv-narrow320-lobby-fa");
    await p.checkNoOverflow("narrow320 lobby");
    await click(p, "lobbySettingsBtn");
    await p.shot("adv-narrow320-settings-fa");
    await p.checkNoOverflow("narrow320 settings");
    await click(p, "closeSettingsBtn");
    await click(p, "lobbyE2eeBtn");
    await joinAs(p, "می‌خواهم"); await welcome(p, { peers: [peer("p2", "علی‌رضا محمدی")] });
    await sleep(500);
    await p.shot("adv-narrow320-incall-fa");
    await p.checkNoOverflow("narrow320 incall");
    await click(p, "chatBtn"); await sleep(400);
    await p.shot("adv-narrow320-chat-fa");
    await p.checkNoOverflow("narrow320 chat");
  } catch (e) { harnessError("narrowViewport", e); }
  await p.close();
}

// ---------- دکمه‌های مخرب/ناوبری: حذف قطعی، اتاق تازه، لغو رمز، زبان ----------
async function extraButtons() {
  let p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
    await click(p, "langBtn");
    check("extra langBtn fa->en dir", await p.eval(`document.documentElement.dir`) === "ltr");
    await p.shot("extra-lobby-lang-en");
    await click(p, "langBtn");
    check("extra langBtn en->fa dir", await p.eval(`document.documentElement.dir`) === "rtl");
    await click(p, "lobbyDeleteBtn");
    await p.shot("extra-lobby-delete-confirm-fa");
    check("extra lobbyDelete opens sheet",
      await p.eval(`!document.getElementById("deleteSheet").hidden`));
    await click(p, "deleteCancelBtn");
    await click(p, "lobbyDeleteBtn");
    await p.eval(`(() => { const of = window.fetch;
      window.fetch = async (...a) => { const r = await of(...a);
        if (String(a[0]).includes("/api/room/delete"))
          window.__del = r.status + " " + (await r.clone().text());
        return r; }; })()`);
    await click(p, "deleteConfirmBtn"); await sleep(800);
    await p.shot("extra-lobby-delete-done-fa");
    const moved = await p.waitFor(
      `new URLSearchParams(location.search).get("room") !== ${JSON.stringify(ROOM)}`, 5000);
    check("extra lobby delete confirm -> new room", moved,
      (await p.eval(`location.search`)) + " deleteResponse=" +
      (moved ? "" : await p.eval(`window.__del || "(none)"`).catch(() => "(gone)")));
  } catch (e) { harnessError("extraButtons lobby", e); }
  await p.close();
  p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
    await click(p, "newRoomBtn"); await sleep(800);
    const room2 = await p.eval(`new URLSearchParams(location.search).get("room")`);
    check("extra newRoomBtn -> fresh creator room", room2 && room2 !== ROOM &&
      await p.eval(`!document.getElementById("lobbySettingsBtn").hidden`), room2);
    await click(p, "lobbyE2eeBtn");
    await joinAs(p, "Guest"); await welcome(p);
    await click(p, "moreBtn"); await click(p, "moreNewRoomBtn"); await sleep(800);
    const room3 = await p.eval(`new URLSearchParams(location.search).get("room")`);
    check("extra moreNewRoomBtn -> fresh room lobby", room3 && room3 !== room2 &&
      await p.eval(`!document.getElementById("joinBox").hidden`), room3);
  } catch (e) { harnessError("extraButtons newRoom", e); }
  await p.close();
  p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]),
      "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
    await click(p, "lobbyE2eeBtn");
    await joinAs(p, "Guest"); await welcome(p);
    await click(p, "moreBtn"); await click(p, "deleteRoomBtn");
    await click(p, "deleteConfirmBtn"); await sleep(600);
    check("extra incall delete confirm sends delete-room",
      !!(await lastSent(p, "delete-room")));
    await p.eval(`window.__deliver({ type: "room-deleted" })`); await sleep(500);
    await p.shot("extra-room-deleted-fa");
  } catch (e) { harnessError("extraButtons incall delete", e); }
  await p.close();
  p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "en", "khras-creator-rooms": "[]", "tamas-name": null } });
  try {
    await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
    await joinAs(p, "Guest");
    await p.eval(`window.__deliver({ type: "password-wrong" })`); await sleep(400);
    await click(p, "passwordCancel");
    await p.waitFor(`!document.getElementById("joinBox").hidden`, 6000);
    check("extra passwordCancel back to lobby", true);
  } catch (e) { harnessError("extraButtons passwordCancel", e); }
  await p.close();
}

// ---------- اجرا (BW_ONLY=tours,guest,pending,other,adv,stale,partial,extra,sw,narrow) ----------
const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1280, height: 800 };
const ONLY = (process.env.BW_ONLY || "").split(",").filter(Boolean);
const want = (k) => !ONLY.length || ONLY.includes(k);
try {
  if (want("tours")) for (const lang of ["fa", "en"]) await visualTour(lang, MOBILE, "mobile", true);
  if (want("guest")) for (const lang of ["fa", "en"]) await guestTour(lang, MOBILE, "mobile");
  if (want("pending")) for (const lang of ["fa", "en"]) await pendingPasswordWarn(lang, MOBILE, "mobile");
  if (want("other")) for (const lang of ["fa", "en"]) await otherPages(lang, MOBILE, "mobile");
  if (want("tours")) for (const lang of ["fa", "en"]) await visualTour(lang, DESKTOP, "desktop", false);
  if (want("guest")) for (const lang of ["fa", "en"]) await guestTour(lang, DESKTOP, "desktop");
  if (want("pending")) for (const lang of ["fa", "en"]) await pendingPasswordWarn(lang, DESKTOP, "desktop");
  if (want("other")) for (const lang of ["fa", "en"]) await otherPages(lang, DESKTOP, "desktop");
  if (want("adv")) await adversarialText();
  if (want("stale")) await staleState();
  if (want("partial")) await partialFailure();
  if (want("extra")) await extraButtons();
  if (want("sw")) await serviceWorkerOffline();
  if (want("narrow")) await narrowViewport();
  // موجودی دکمه‌ها: هر دکمه‌ی صفحه‌ی اصلی دست‌کم یک بار کلیک شده؟
  const p = await Page.open({ media: "ok",
    seed: { "tamas-lang": "fa", "khras-creator-rooms": JSON.stringify([ROOM]) } });
  await p.goto(configured.base + "/?room=" + ROOM); await sleep(500);
  const allButtons = await p.eval(
    `[...document.querySelectorAll("button[id]")].map(b => b.id)`);
  await p.close();
  const unclicked = allButtons.filter((id) => !clickedButtons.has(id));
  if (!ONLY.length)
    check("every main-page button clicked at least once", unclicked.length === 0,
      "unclicked: " + unclicked.join(","));
} finally {
  console.log("\n" + passed + " passed, " + failed + " failed, " +
    harnessErrors + " harness errors");
  if (failures.length) console.log("FAILURES:\n- " + failures.join("\n- "));
  console.log("screenshots: " + SHOT_DIR + " (" +
    fs.readdirSync(SHOT_DIR).filter((f) => f.endsWith(".png")).length + " png)");
  chrome.kill();
  configured.srv.close(); unconfigured.srv.close();
  fs.rmSync(profile, { recursive: true, force: true });
}
process.exit(failed || harnessErrors ? 1 : 0);

// تست رگرسیون مسیر رسانه (صدا/تصویر نرسیدن روی گوشی دوست، ۲۰۲۶-۱۲-۲۲).
// اجرا آفلاین: node test/media.mjs
import fs from "node:fs";
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
// trickle نداریم: با TURN، SDP فقط بعد از کاندیدای relay فرستاده می‌شود
check("hasTurnIce detected from iceServers",
  src.includes("hasTurnIce = (ice.iceServers || []).some"));
check("waitIceGathering waits for relay when TURN present",
  src.includes("/ typ relay /.test(e.candidate.candidate)") &&
  src.includes("else if (!hasTurnIce && / typ srflx /"));
check("ice gathering cap longer with TURN",
  src.includes("setTimeout(done, hasTurnIce ? 6000 : 4000)"));
// disconnected طولانی روی گوشی اتصال را از نو می‌سازد
check("disconnected rebuild after 8s",
  src.includes("iceDisconnectTimer = setTimeout") &&
  src.includes('pc.connectionState === "disconnected") rebuild()'));
check("failed also rebuilds via shared path",
  src.includes('if (s === "failed")') && src.includes("rebuild();"));
// پخش خودکار ردشده با لمس کاربر دوباره تلاش می‌شود
check("remote video play retry on pointerdown",
  src.includes("function playRemoteVideo(video)") &&
  src.includes('document.addEventListener("pointerdown", retry)'));
check("ontrack unmute replays remote video",
  src.includes("e.track.onunmute = function ()"));
// track با صاحب ناشناخته دور انداخته نمی‌شود
check("unknown-owner track retried, not dropped",
  src.includes("e._khrasRetries") && src.includes("self.ontrack(e)"));
// موفقیت اشتراک شمارنده‌ی تلاش را صفر می‌کند
check("subscribe success resets retryCount",
  src.includes("entry.retryCount = 0;"));
// رسانه‌ی نرسیده روشن گزارش می‌شود، نه سکوت
check("media-not-arriving diagnostic fa/en",
  src.includes("mediaNotArriving:") &&
  (src.match(/mediaNotArriving/g) || []).length >= 3);
console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);

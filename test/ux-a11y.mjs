// تست رگرسیون UX/دسترسی‌پذیری و حالت‌های امنیتیِ دیده‌شدنی (راندهای ۷۶ تا ۱۰۰).
// اجرا آفلاین: node test/ux-a11y.mjs
import fs from "node:fs";
const src = fs.readFileSync(new URL("../src/worker.js", import.meta.url), "utf8");
let passed = 0, failed = 0;
function check(name, ok) {
  console.log((ok ? "PASS" : "FAIL") + " " + name);
  if (ok) passed++; else failed++;
}
// دکمه‌های خصوصی/عمومی نباید زیر قانون دکمه‌ی گردِ stepper له شوند
check("typeBtn not crushed by stepper ctl button rule",
  src.includes(".stepper .ctl button.typeBtn { width:auto; height:auto;"));
check("room type row wraps on narrow screens",
  src.includes("#roomTypeRow { flex-wrap:wrap; }"));
// ردیف هویت عوض‌شده: اسم و دکمه‌ی قبول هویت نباید از صفحه بیرون بزنند
check("person row wraps (identity-changed actions stay on screen)",
  src.includes("flex-wrap:wrap; background:#141414") &&
  src.includes(".person .nm { flex:1 1 110px; min-width:0;"));
// Escape شیت تنظیمات را می‌بندد؛ شیت‌های امنیتی لغو صریح دارند
check("Escape closes settings sheet",
  src.includes('$("settingsSheet").hidden = true;'));
check("Tab trapped inside open modal sheet",
  src.includes('document.querySelector(".sheetWrap:not([hidden])")'));
// وضعیت لابی (رمز کوتاه، خطای دوربین) باید دیده شود، نه در #status پنهان
check("lobby status shows toast (not hidden #status only)",
  src.includes("if (quiet) return; // در لابی هم") &&
  src.includes("body:not(.incall) #toast"));
// aria-pressed روی همه‌ی کلیدهای روشن/خاموش
for (const id of ["lobbyMic", "lobbyCam", "setLockBtn", "setChatBtn",
                  "setE2eeBtn", "typePrivate", "typePublic", "handBtn"]) {
  check("aria-pressed synced: " + id,
    src.includes('$("' + id + '").setAttribute("aria-pressed"'));
}
check("reactBtn aria-expanded synced",
  src.includes('$("reactBtn").setAttribute("aria-expanded", open'));
check("guest e2ee badge is not a toggle",
  src.includes('else badge.removeAttribute("aria-pressed");'));
// برچسب ورودی‌ها (فقط placeholder کافی نیست) و پیوند خطای کد
for (const id of ["name", "codeInput", "chatInput", "roomPasswordInput", "passwordInput"]) {
  const ms = src.match(new RegExp('<input id="' + id + '"[^>]*>', "g")) || [];
  check("input has aria-label: " + id,
    ms.some((m) => m.includes("data-i18n-aria=")));
}
check("code input describedby its error",
  src.includes('aria-describedby="codeError"'));
// آواتار ایموجی/حرف‌های astral نباید نیم‌جفت surrogate شود
check("grapheme-safe avatar initial",
  src.includes("function firstGrapheme(text)") &&
  src.includes('initial.textContent = firstGrapheme(name)'));
check("no charAt(0) avatar initial left",
  !src.includes('initial.textContent = (name || "؟").trim().charAt(0);'));
// فوکوس امن در هشدار بدون رمزنگاری = دکمه‌ی لغو
check("e2ee warn focuses safe cancel button",
  (src.match(/\$\("e2eeWarnCancel"\)\.focus\(\{ preventScroll: true \}\);/g) || []).length >= 2);
// حرکت کمتر + فوکوس دیده‌شدنی صفحه‌کلید
check("prefers-reduced-motion honoured",
  src.includes("@media (prefers-reduced-motion: reduce)"));
check("focus-visible outline", src.includes("button:focus-visible"));
// لابی در ارتفاع کم/زوم اسکرول می‌شود و بالایش بریده نمی‌شود
check("lobby bar scrolls on short viewports",
  src.includes("max-height:calc(100dvh - 84px); overflow-y:auto;"));
// رمز کوتاه اتاق: aria-invalid
check("short room password marked aria-invalid",
  src.includes('$("roomPasswordInput").setAttribute("aria-invalid", "true");'));
// واکنش‌ها برچسب فارسی/انگلیسی دارند، نه فقط انگلیسی
check("reaction labels localized",
  src.includes('data-i18n-aria="reactLove"') && src.includes('reactLove: "قلب"') &&
  src.includes('reactLove: "Love"'));
check("guest link lobby hides settings/delete/panel", src.includes('["lobbySettingsBtn","lobbyDeleteBtn","settingsUpdateBtn","settingsOwnerBtn"]') && src.includes("invitedHint"));
check("creator rooms tracked", src.includes("khras-creator-rooms"));
check("panel room info readable not JSON", !src.includes("JSON.stringify(d.room.settings)"));
check("crowded 7-8 usage badge compact", src.includes('body.crowded #usageBadge') && src.includes('classList.toggle("crowded", remotes >= 6)'));
check("more sheet opens at top without focus scroll", src.includes('querySelector(".sheet").scrollTop = 0') && src.includes('$("closeMoreBtn").focus({ preventScroll: true })'));
console.log(passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);

<p align="center"><img src="logo.svg" width="84" height="84" alt="Khras logo"></p>

# خراس (Khras)

«خراس» در گویش سیستانی (زابلی) یعنی گفت‌وگو.

> 🤖 این پروژه صفر تا صد با هوش مصنوعی ساخته شده است.
> This project was built from zero to finish entirely by AI.

[فارسی](#فارسی) · [English](#english)

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/SPARKY-CR/khras)

## فارسی

اتاق تماس صوتی و تصویری گروهیِ خودمان روی Cloudflare — بدون حساب، بدون نصب اپ، فقط با یک لینک. رابط کاربری فارسی و انگلیسی دارد.

این پروژه صفر تا صد با هوش مصنوعی ساخته شده است: طراحی، کد، تست و مستندات.

### چرا؟

سرویس‌های تماس موجودند، اما بعضی جاها فیلترند و تماسشان فیلترشکن می‌خواهد. تماس روی Cloudflare برگزار می‌شود که فیلتر نیست؛ پس برای ورود به تماس فیلترشکن لازم نیست. جزئیات و دلیل‌ها در [سند معماری](ARCHITECTURE.md) است.

### چطور کار می‌کند؟

| بخش | کارش |
|---|---|
| صفحه‌ی اتاق | فارسی/انگلیسی، سبک AMOLED (مشکی واقعی؛ ویدیو برجسته می‌شود و باتری گوشی‌های OLED کمتر مصرف می‌شود)، تمام‌صفحه با دکمه‌های شناور و تصویر خودت کوچک در گوشه؛ منوی اشتراک‌گذاری داخل تماس با کیو‌آر کدِ ساخته‌شده روی خود گوشی (بدون سرویس بیرونی)، کپی لینک و کد اتاق |
| Worker | صفحه، اجازه‌ی ورود و صحبت با SFU از طرف مرورگر؛ کلید محرمانه هرگز به مرورگر نمی‌رسد |
| Durable Object | یک نمونه برای هر اتاق: حضور، اسم‌ها، سقف ۸ نفر، معرفی trackها |
| Cloudflare Realtime SFU | مرکز تماس؛ هر گوشی صدا و تصویرش را یک بار می‌فرستد و SFU برای بقیه پخش می‌کند |
| Cloudflare Realtime TURN | راه پشتیبان برای شبکه‌هایی که اتصال مستقیم را نمی‌گذارند؛ اعتبار کوتاه‌عمر از طرف Worker صادر می‌شود |

ورود با لینک یا کد اتاق است؛ کد ساخته‌شده ۱۲ حرف تصادفی و حدس‌نزدنی است. در اتاق عمومی کد مثل دعوت‌نامه است (هرکس آن را داشته باشد مستقیم وارد می‌شود)؛ اتاق خصوصی تأیید میزبان می‌خواهد و رمز اتاق هم می‌تواند رویش باشد. هر نفر بعد از ورود یک توکن کوتاه‌عمر می‌گیرد و فراخوانی‌های API فقط با همان توکن پذیرفته می‌شوند. مهمان با همان لینک دعوت وارد می‌شود و به پنل مالک نیازی ندارد؛ تنظیمات اتاق، حذف اتاق، آپدیت و پنل مالک در لابی مهمان دیده نمی‌شوند. در اتاق خصوصی، صف تأیید میزبان با ورود و هم‌گام‌سازی دوره‌ای دوباره فرستاده می‌شود تا کارت تأیید بعد از قطعی/بازگشت میزبان گم نشود.

### رایگان ماندن

Worker و Durable Object روی پلن رایگان‌اند. SFU و TURN با هم ماهی ۱۰۰۰ گیگابایت ترافیک خروجی رایگان دارند (برای تماس ۵ نفره‌ی باکیفیت حدود ۱۰۰ ساعت در ماه) و بعد از آن هزینه دارد؛ یک سقف مصرف داخلیِ برآوردی (حدود ۱۷٬۰۰۰ دقیقه‌ی شرکت‌کننده در ماه، با فرض تقریباً ۴۵ مگابایت خروجی برای هر دقیقه یعنی حدود ۷۶۵ گیگابایت) پیش از رسیدن به قسمت پولی، ورود تازه را می‌بندد. این سقف اندازه‌گیری واقعی ترافیک کلادفلر نیست؛ مصرف واقعی با کیفیت تصویر، اشتراک صفحه و حالت فقط‌صدا فرق می‌کند، پس سقف ممکن است کمی زودتر یا دیرتر از مصرف واقعی عمل کند. این ۱۰۰۰ گیگابایت سهمیه‌ی مشترک کل حساب است: هر SFU app یا کلید TURN دیگری روی همان حساب هم از همین سهمیه می‌خورد و خراس مصرف آن‌ها را نمی‌بیند. سقف داخلی هم تضمین قطعیِ صورتحساب صفر نیست؛ برآورد است و هنگام ورود بررسی می‌شود، پس اگر برآورد دیر عمل کند، تماس‌های در حال انجام از سقف رد شوند، یا مصرف دیگری روی حساب سهمیه را خورده باشد، امکان هزینه هست. برای اطمینان، هشدار صورتحساب (billing alert) کلادفلر را روشن کنید و مصرف را در داشبورد زیر نظر بگیرید. مقدار مصرف ماه (دقیقه، برآورد گیگ و درصد سقف) همیشه بالای صفحه فقط برای میزبان نمایش داده می‌شود و هر ۳۰ ثانیه به‌روز می‌شود؛ میزبان می‌تواند نشان مصرف را پنهان کند و از منوی «بیشتر» برگرداند و این انتخاب روی گوشی خودش ذخیره می‌شود. عدد نمایش‌داده‌شده برآوردی از دقیقه‌های شرکت‌کننده است، نه بایت‌های دقیق صورت‌حساب کلادفلر؛ آمار دقیق مصرف SFU از راه API عمومی در دسترس نیست.

### راه‌اندازی

پنج راه، از راحت به فنی:

**راه ۰ — بده ایجنتت انجام بدهد (راحت‌ترین):** این پرامپت را کپی کن و به ایجنت هوش مصنوعی خودت بده؛ خودش کلون و دیپلوی و راه‌اندازی و تست را انجام می‌دهد و در پایان لینک‌ها را می‌دهد. فقط توکن کم‌اجازه را از تو می‌خواهد (با لینک آماده). متن کامل در [`AGENT-SETUP.md`](AGENT-SETUP.md):

```text
خراس را برای من روی حساب Cloudflare خودم راه بینداز: https://github.com/SPARKY-CR/khras

قوانین:
- فقط از من یک توکن API کلادفلر با کمترین اجازه‌ها بخواه؛ لینک آماده‌ی ساختش را بده تا خودم بسازم: https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22b711942448db4b0aace44d1312f9fdb0%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%5D&name=Khras%20setup
  اجازه‌ها: Workers Scripts: Edit، Calls: Edit، Account Settings: Read؛ فقط همان یک حساب، کوتاه‌ترین انقضا.
- توکن را هرگز در چت، لاگ، فایل، گیت یا هیچ سرویس دیگری نگذار و به هیچ‌کس نده؛ فقط با ورودی مخفی بگیر و مستقیم به Cloudflare و ورکر خودم برسان. اگر نمی‌توانی امن بگیری، از من بخواه خودم در صفحه‌ی راه‌اندازی ورکر خودم بچسبانم.
- ریپو را کلون کن، README را بخوان و فقط یک Worker دیپلوی کن (نه ورکر جدا برای نصب).
- راه‌اندازی را کامل کن: اپ SFU و کلید TURN بساز، secretها و توکن ذخیره‌شده را روی همان ورکر بگذار تا آپدیت بعدی فقط کلید مالک بخواهد.
- نشانی ورکر را تا پایان نصب پخش نکن.
- بعد از نصب بررسی کن: صفحه‌ی اصلی (لابی) باز شود، /owner پنل مالک بیاید و /update صفحه‌ی آپدیت بیاید؛ تست‌های ریپو را اجرا کن.
- در پایان فقط این‌ها را به من بده: لینک خراس، لینک پنل مالک (/owner)، کلید مالک (یک بار نشان داده می‌شود؛ نگهش دارم)، و رمز اولیه‌ی تصادفی پنل را اگر هنگام نصب ساخته شد فقط به خودم بده تا نگهش دارم و در اولین ورود عوضش کنم؛ هیچ رمز پیش‌فرض عمومی‌ای وجود ندارد.
- اگر خطا شد: علت را ساده بگو، نیمه‌کاره رها نکن، منابع ساخته‌شده‌ی اضافی را پاک کن و قدم بعدی را بگو. توکن منقضی/کم‌اجازه، workers.dev فعال‌نشده و نام تکراری ورکر را بررسی کن.
```

**راه ۱ — دکمه‌ی یک‌کلیکی + راه‌اندازی داخل خود خراس (راحت‌ترین):** دکمه‌ی «Deploy to Cloudflare» بالای همین صفحه را بزنید، وارد حساب رایگان Cloudflare خودتان شوید و تأیید کنید؛ هیچ مقداری از شما خواسته نمی‌شود. بعد نشانی ورکرتان را باز کنید: تا وقتی مرکز تماس تنظیم نشده، خود خراس صفحه‌ی راه‌اندازی نشان می‌دهد. آنجا با [لینک آماده‌ی ساخت توکن](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22b711942448db4b0aace44d1312f9fdb0%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%5D&name=Khras%20setup) یک توکن کم‌اجازه بسازید (اجازه‌ها از پیش انتخاب شده‌اند: Workers Scripts: Edit، Calls: Edit، Account Settings: Read؛ فقط همان یک حساب) و توکن را فقط در همان صفحه، روی ورکر خودتان بچسبانید. خراس خودش اپ SFU و کلید TURN را می‌سازد و secretهای خودش را می‌گذارد؛ بعد از آن صفحه‌ی راه‌اندازی برای همیشه قفل می‌شود. توکن به‌صورت secret روی همین ورکر شما ذخیره می‌شود تا آپدیت‌های بعدی فقط کلید مالک بخواهند و توکن تازه لازم نباشد؛ لاگ نمی‌شود و هر وقت خواستید از صفحه‌ی `/update` با دکمه‌ی «حذف توکن ذخیره‌شده» یا از داشبورد حذفش کنید. توکن را هرگز در هیچ صفحه‌ی دیگری نچسبانید.

توجه: دکمه‌ی دیپلوی فقط خود خراس را راه می‌اندازد؛ ربات تلگرام جزو آن نیست و جداگانه از پوشه‌ی `bot/` دیپلوی می‌شود (راهنما در `bot/README.md`).

**راه ۲ — نصب سبک، روی همه‌ی سیستم‌ها (بدون نصب هیچ‌چیز):** هر سیستمی که bash و curl داشته باشد کار می‌کند — ترموکس گوشی، لینوکس، مک و ویندوز با WSL یا Git Bash؛ اسکریپت با همان bash و curl کار می‌کند و هیچ‌چیز دیگری نصب نمی‌کند (نه git، نه Node، نه Python، نه wrangler). سورس Worker را از گیت‌هاب می‌گیرد، اپ SFU و کلید TURN را می‌سازد، دیپلوی می‌کند و لینک آماده را نشان می‌دهد. همان توکن کم‌اجازه‌ی راه ۳ لازم است؛ اسکریپت پیش از خواستن توکن، لینک آماده‌ی ساخت توکن با اجازه‌های ازپیش‌انتخاب‌شده را چاپ می‌کند و سعی می‌کند در مرورگر بازش کند و توکن با ورودی مخفی خواسته می‌شود و به‌صورت secret روی ورکر شما ذخیره می‌شود تا آپدیت فقط کلید مالک بخواهد (کلید مالک در پایان نصب یک بار نشان داده می‌شود):

```bash
curl -fsSL https://raw.githubusercontent.com/SPARKY-CR/khras/main/setup.sh -o setup.sh && bash setup.sh
```

**راه ۳ — اسکریپت کامل خودکار (یک دستور، با git و Node):** خودش SFU app و کلید TURN می‌سازد، دیپلوی می‌کند و لینک آماده را نشان می‌دهد. فقط یک توکن API کلادفلر با کمترین اجازه‌ها لازم دارد (Workers Scripts: Edit، Cloudflare Realtime: Edit، Account Settings: Read)؛ توکن را فقط برای همان یک حساب بسازید؛ به‌صورت secret روی ورکر شما ذخیره می‌شود تا آپدیت فقط کلید مالک بخواهد و هر وقت خواستید از صفحه‌ی `/update` حذفش کنید. اسکریپت پیش از خواستن توکن، لینک آماده‌ی ساخت توکن با اجازه‌های ازپیش‌انتخاب‌شده را چاپ می‌کند و سعی می‌کند در مرورگر بازش کند؛ توکن با ورودی مخفی خواسته می‌شود و آن را در متغیر محیطی یا خط فرمان نگذارید:

```bash
git clone https://github.com/SPARKY-CR/khras && cd khras
./setup-full.sh
```

**راه ۴ — دستی:** کلیدها را فقط به‌صورت secret بگذارید، هرگز داخل کد یا فایل کانفیگ:

`wrangler.toml` هیچ secretی را اجباری نکرده است (تا دکمه‌ی دیپلوی ورکر را بالا بیاورد و صفحه‌ی راه‌اندازی نشان دهد)؛ در راه دستی بهتر است secretها با همان دیپلوی اول بروند تا اصلاً پنجره‌ی «ورکر بدون تنظیمات» باز نشود و نشانی را هم تا پایان نصب پخش نکنید. فایل موقت را با `mktemp` بسازید، پیش از نوشتن هر مقداری `chmod 600` کنید و مقدارها را با ورودی مخفی (`read -rs`) بگیرید تا نه در تاریخچه‌ی شل بمانند، نه در آرگومان هیچ دستوری دیده شوند. secret را هرگز با heredoc ننویسید:

```bash
f=$(mktemp)
chmod 600 "$f"
trap 'rm -f "$f"' EXIT
read -r  SFU_APP_ID
read -rs SFU_APP_SECRET; echo
read -r  TURN_KEY_ID        # اختیاری؛ خالی بگذارید اگر ندارید
read -rs TURN_KEY_SECRET; echo
printf 'SFU_APP_ID=%s\nSFU_APP_SECRET=%s\n' "$SFU_APP_ID" "$SFU_APP_SECRET" > "$f"
[ -n "$TURN_KEY_ID" ] && printf 'TURN_KEY_ID=%s\n' "$TURN_KEY_ID" >> "$f"
[ -n "$TURN_KEY_SECRET" ] && printf 'TURN_KEY_SECRET=%s\n' "$TURN_KEY_SECRET" >> "$f"
for v in "$SFU_APP_ID" "$SFU_APP_SECRET" "$TURN_KEY_ID" "$TURN_KEY_SECRET"; do
  case "$v" in *[!A-Za-z0-9_-]*) echo "unexpected character in a secret; stop" >&2; exit 1;; esac
done
unset SFU_APP_ID SFU_APP_SECRET TURN_KEY_ID TURN_KEY_SECRET
npx wrangler deploy --secrets-file "$f"
rm -f "$f"; trap - EXIT
```

بعد از دیپلوی اول، عوض‌کردن هر secret با `npx wrangler secret put <NAME>` انجام می‌شود (مقدار را با ورودی مخفی می‌خواهد).

**پنل مالک:** نشانی ورکرتان را با `/owner` باز کنید. هنگام راه‌اندازی داخل ورکر می‌توانید نام کاربری و رمز پنل را خودتان بگذارید (فقط هش PBKDF2 نمک‌دار رمز به‌صورت secret می‌ماند)؛ اگر خالی بگذارید، نام کاربری `admin` با یک رمز اولیه‌ی تصادفی مخصوص همان نصب ساخته می‌شود و فقط در پایان نصب یک بار نشان داده می‌شود؛ نگهش دارید و در اولین ورود عوضش کنید. هیچ رمز پیش‌فرض عمومی‌ای وجود ندارد. نصب قدیمی/اسکریپتیِ بدون نام‌ورمز فقط با کلید مالک وارد پنل می‌شود تا نام‌ورمز بگذارید. تا نام کاربری و رمز تازه نگذارید هیچ کار دیگری در پنل (آپدیت، حذف توکن، حذف اتاق، دیدن مصرف) انجام نمی‌شود. در پنل نسخه و آپدیت، وضعیت/حذف توکن ذخیره‌شده، مصرف ماه، بررسی و حذف اتاق و تغییر نام کاربری/رمز هست. ورود ناموفق محدودیت نرخ و قفل موقت دارد و نشست کوکی httpOnly است؛ کلید مالک راه بازیابی است.

**آپدیت آسان:** در تنظیمات اتاق یا منوی «بیشتر» میزبان دکمه‌ی «آپدیت خراس» را بزنید، یا نشانی ورکرتان را با `/update` باز کنید (مثلاً `https://khras.<subdomain>.workers.dev/update`). صفحه نسخه‌ی فعلی و آخرین نسخه را نشان می‌دهد؛ فقط «کلید مالک» را بزنید (هنگام نصب یک بار نشان داده شده و فقط هش آن روی ورکر است) و خراس با توکن ذخیره‌شده‌ی نصب، آخرین `src/worker.js` را از ریپوی رسمی می‌گیرد و خودش را دوباره دیپلوی می‌کند. secretها و Durable Object و اتاق‌ها می‌مانند. توکن تازه فقط وقتی لازم است که توکن ذخیره‌شده نباشد یا منقضی شده باشد (لینک تمپلیت آماده روی همان صفحه هست) و آن هم ذخیره می‌شود. نصب‌های قدیمی در اولین آپدیت با توکن تازه، کلید مالک می‌گیرند و توکنشان ذخیره می‌شود. هر وقت خواستید، دکمه‌ی «حذف توکن ذخیره‌شده» در همان صفحه توکن را از ورکر پاک می‌کند. اگر همین حالا آخرین نسخه باشید، چیزی دیپلوی نمی‌شود.

### تست

```bash
node test/bot.mjs        # ربات تلگرام با API جعلی؛ بدون شبکه
node test/e2ee.mjs       # واحد رمزنگاری سرتاسری: فریم، چت، چرخش کلید، دستکاری
node test/password.mjs   # امنیت رمز اتاق: PBKDF2 و سقف تلاش (بخش زنده با دادن نشانی ورکر)
node test/audit.mjs      # رگرسیون ممیزی: ورود، تأیید، اخراج، محدودیت نرخ (آفلاین)
./setup-full.sh --self-test   # تست آفلاین اسکریپت نصب کامل
./setup.sh --self-test   # تست آفلاین نصب سبک
node test/setup.mjs      # راه‌اندازی داخل ورکر با API جعلی؛ بدون شبکه
node test/update.mjs     # آپدیت داخل ورکر با API جعلی؛ بدون شبکه
node test/sfu.mjs https://<your-worker>.workers.dev            # زنده: صفحه، حضور، API و session واقعی SFU
node test/host-settings.mjs https://<your-worker>.workers.dev  # زنده: قوانین میزبان و تنظیمات اتاق
```

تست‌های زنده صفحه، ورود دو کلاینت به اتاق، احراز هویت API، گرفتن ICE (و TURN فقط اگر روی آن ورکر تنظیم شده باشد)، ساخت session واقعی روی SFU و قوانین میزبان را بررسی می‌کنند و با هر شکست خروجی غیرصفر می‌دهند. صدا و تصویر واقعی فقط با گوشی واقعی قابل تست است.

### امکانات

| امکان | توضیح |
|---|---|
| لابی پیش از ورود | پیش‌نمایش محلی و کلید میکروفون/دوربین؛ تصویر خودکار فرستاده نمی‌شود و فقط با روشن کردن دوربین منتشر می‌شود |
| چت داخل تماس | با نشان پیام خوانده‌نشده و تاریخچه‌ی همان اتاق (حداکثر ۱۰۰ پیام؛ با خالی شدن اتاق پاک می‌شود) |
| اشتراک صفحه | با چیدمان برجسته (spotlight)؛ روی مرورگر گوشی که پشتیبانی نکند صادقانه گفته می‌شود |
| واکنش و دست بلند کردن | ایموجی شناور روی کاشی هر نفر |
| گوینده‌ی فعال | حلقه‌ی کهربایی دور کاشی کسی که حرف می‌زند |
| فقط صدا (کم‌مصرف) | تصویر نه فرستاده می‌شود نه گرفته |
| چرخوندن دوربین | جلو/پشت بدون قطع تماس |
| اتصال دوباره‌ی خودکار | قطع شدن شبکه، ورود دوباره به همان اتاق |
| کنترل میزبان | اولین نفری که وارد اتاق شود میزبان است: تنظیمات پیش از ورود (قفل، حداکثر نفرات، چت)، قفل و بیرون کردن و واگذاری میزبانی؛ غیرمیزبان کنترل‌ها را نمی‌بیند و اگر میزبان بدون واگذاری برود، قدیمی‌ترین عضو میزبان می‌شود  پایان و حذف اتاق برای همه با تأیید (تنظیمات، رمز، چت و ممنوعیت‌ها پاک می‌شوند و کد اتاق برای همیشه بسته می‌شود)؛ دکمه‌ی «اتاق تازه بساز» در لابی و منوی بیشتر کد تازه می‌سازد؛ |
| PWA | قابل نصب روی گوشی؛ فقط پوسته‌ی برنامه کش می‌شود، نه رسانه و API |
| رمزنگاری سرتاسری (پیش‌فرض روشن) | دکمه‌اش جلوی چشم در لابی است و میزبان وسط تماس هم از نشان بالای اتاق عوضش می‌کند؛ اتاق خصوصی با تأیید میزبان یا عمومی با ورود مستقیم؛ کلید روی گوشی‌ها می‌ماند و با هر ورود/خروج می‌چرخد؛ رمز اتاق اختیاری |
| ورود با کد و چیدمان‌ها | ورود با لینک، کد اتاق یا کیو‌آر؛ چیدمان از ۱ تا ۸ نفر (تصویر شناور، شبکه و حالت برجسته برای اشتراک صفحه) |

### امنیت

- session هر نفر به خودش و اتاقش قفل است؛ انتشار فقط روی session خودت و اشتراک فقط روی trackهای اعلام‌شده‌ی همان اتاق ممکن است. نام trackها را سرور می‌سازد.
- کد اتاق با قالب ۱۰ تا ۳۲ نویسه (`A-Za-z0-9-`) پذیرفته می‌شود؛ کد ساخته‌شده‌ی خود خراس ۱۲ حرف تصادفی است و همان پیشنهاد می‌شود، چون کد دست‌سازِ قابل‌حدس (مثل اسم یا تاریخ) را هرکس می‌تواند امتحان کند. اتاق خالی بعد از مدتی منقضی می‌شود، ولی خود کد بعداً دوباره قابل استفاده است و لینک برای همیشه باطل نمی‌شود.
- سقف مصرف داخلی ماهانه برآوردی است و برای بستن ورود تازه پیش از ترافیک پولی طراحی شده، اما تضمین قطعیِ صورتحساب صفر نیست (بخش «رایگان ماندن»)؛ محدودیت نرخ ورود و API بر اساس IP و اتاق.
- توکن ورود ۶ ساعت اعتبار دارد، در هدر `Authorization: Bearer` فرستاده می‌شود و تا وقتی در تماس حاضرید با ping دوره‌ای تمدید می‌شود (تماس طولانی وسط راه نمی‌افتد)؛ اعتبار TURN یک ساعت است و هنگام بازسازی اتصال تازه گرفته می‌شود.
- هدرهای امنیتی: CSP، `frame-ancestors 'none'`، `Referrer-Policy: no-referrer`، `nosniff` و Permissions-Policy محدود به خود سایت.
- چت فقط به‌صورت متن نمایش داده می‌شود (بدون اجرای HTML) و سقف طول و نرخ دارد.
- **رمزنگاری سرتاسری (E2EE) پیش‌فرض روشن است؛** دکمه‌اش جلوی چشم در لابی است و میزبان وسط تماس هم از نشان بالای اتاق روشن/خاموشش می‌کند (بقیه فقط وضعیت را می‌بینند). در اتاق رمزنگاری‌شده، صدا، تصویر و چت روی گوشی قفل می‌شوند و کلادفلر فقط بسته‌ی قفل‌شده جابه‌جا می‌کند. هر گوشی جفت‌کلید خودش را می‌سازد و کلید خصوصی از گوشی بیرون نمی‌رود. اتاق **خصوصی** یعنی هر تازه‌وارد تأیید میزبان می‌خواهد و کلید اتاق فقط بعد از تأیید، فقط برای گوشی او فرستاده می‌شود؛ اتاق **عمومی** یعنی هرکس لینک یا کد را داشته باشد مستقیم وارد می‌شود و کلید خودکار می‌رسد. نوع اتاق را میزبان هر وقت می‌تواند عوض کند و با خصوصی شدن، کلید می‌چرخد. با هر ورود و خروج هم کلید عوض می‌شود: تازه‌وارد گذشته و رفته آینده را نمی‌خواند. رمز اتاق اختیاری است و فقط هش PBKDF2 نمک‌دارش روی سرور می‌ماند؛ بعد از ۱۰ تلاش اشتباه از یک منبع (یا ۲۰۰ تا در کل اتاق) در ۱۰ دقیقه، رمز اصلاً بررسی نمی‌شود تا پنجره بگذرد، پس حدس‌زدن متوقف می‌شود. هر دستگاه یک هویت امضای پایدار دارد: درخواست ورود، توزیع کلید اتاق و تغییر تنظیمات امنیتی میزبان امضا می‌شوند و هر گوشی امضای بقیه را خودش می‌سنجد؛ اثر انگشت هویت (۹۶ بیت) روی کارت تأیید میزبان از روی کلید حساب می‌شود و هویت همتایان روی خود دستگاه پین می‌شود؛ عوض‌شدن هویت هشدار می‌دهد و تا تأیید صریح، کلید دوره برای آن نفر فرستاده نمی‌شود. خاموش‌شدن رمزنگاری یا ورود به اتاق بدون رمزنگاری رضایت صریح هر مهمان را می‌خواهد، منتظرها با عمومی‌شدن اتاق خودکار وارد نمی‌شوند و عضوی که پیش از خصوصی/رمزنگاری‌شدن اتاق تأیید نشده به صف تأیید برمی‌گردد. کد تأیید اتاق ۶۴ بیتی از هویت همه‌ی اعضای رمزنگاری‌شده ساخته می‌شود. MLS (RFC 9420) بررسی و اسپایک شد، ولی کتابخانه‌ی مرورگری آماده‌اش (ts-mls) ممیزی امنیتی نشده است، پس تا ممیزی مستقل پیش‌فرض نمی‌شود؛ جزئیات در MLS-RESEARCH.md.
- مرورگری که رمزنگاری را پشتیبانی نکند هشدار روشن می‌گیرد و فقط با انتخاب خودش بدون رمزنگاری وارد می‌شود؛ نشان «بدون رمزنگاری سرتاسری» برای همه در اتاق دیده می‌شود و هیچ ورود بی‌صدای بدون قفلی وجود ندارد.
- مرز صادقانه: اسم‌ها، زمان ورود/خروج و IPها برای کلادفلر دیده می‌شوند. محتوای صدا، تصویر و چت فقط در اتاق رمزنگاری‌شده از کلادفلر پنهان است؛ وقتی میزبان E2EE را خاموش کند، کلادفلر وسط مسیر است و از نظر فنی به محتوای صدا، تصویر و چت دسترسی دارد و متن چت روی سرور خوانا می‌ماند. هر شرکت‌کننده می‌تواند از صفحه‌اش فیلم بگیرد. چون صفحه از سرور می‌آید، اعتماد به کد صفحه همان محدودیت همه‌ی E2EEهای تحت وب است؛ کد متن‌باز است تا بررسی شود.

### وضعیت

- نسخه‌ی SFU ساخته و دیپلوی شده است؛ تست خودکار بالا پاس می‌شود.
- ربات تلگرام برای فرستادن لینک در پوشه‌ی `bot/` آماده است؛ یک Worker جداست (`bot/wrangler.toml`) و به توکن BotFather، نشانی خراس و `WEBHOOK_SECRET` اجباری نیاز دارد (راه‌اندازی در `bot/README.md`). اتاقی که ربات می‌سازد پیش‌فرض E2EE دارد و خصوصی است و اولین واردشونده میزبان و صاحب تنظیمات است؛ ربات همین را در پیامش می‌گوید.
- رمزنگاری سرتاسری، تأیید میزبان، اتاق عمومی/خصوصی و رمز اتاق ساخته و با تست خودکار و مرورگر هدلس سنجیده شده‌اند؛ اندازه‌گیری روی گوشی واقعی ضعیف و سافاری واقعی هنوز مانده است.

### الهام و اعتبار

ایده‌ی این پروژه از [meeting.rs](https://github.com/meeting-rs/meeting.rs) الهام گرفته شده است: یک اتاق ملاقات خصوصی WebRTC روی Cloudflare Workers. تماس یک پیاده‌سازی مستقل است (Worker جاوااسکریپتی + Cloudflare Realtime SFU برای تماس گروهی) و هیچ کدی از meeting.rs کپی نشده است. meeting.rs تحت مجوز GPL-3.0 منتشر شده و کد تماس، کار اصلی خودمان و تحت مجوز MIT است.

### مجوز

MIT — [LICENSE](LICENSE). فونت وزیرمتن تحت مجوز OFL-1.1 است.

---

## English

"Khras" means "conversation" in the Sistani (Zaboli) dialect.

Our own group audio/video call room on Cloudflare — no account, no app install, just a link. The UI is available in Persian and English.

This project was built from zero to finish entirely by AI: design, code, tests, and documentation.

### Why?

Call services already exist, but in some places they are filtered and need a VPN to work. Khras runs on Cloudflare, which is not filtered, so joining a call needs no VPN. Details and reasoning are in the [architecture document](ARCHITECTURE.md) (Persian).

### How it works

| Part | Role |
|---|---|
| Room page | Persian/English, AMOLED style (true black; video stands out and OLED phones use less battery), full-screen with floating controls and a small self-view in the corner; in-call share menu with a QR code generated on the phone itself (no external service), copy link and room code |
| Worker | Serves the page, authorizes entry, and talks to the SFU on the browser's behalf; the secret key never reaches the browser |
| Durable Object | One instance per room: presence, names, 8-person cap, published-track announcements |
| Cloudflare Realtime SFU | The call center; each phone sends its audio/video once and the SFU distributes it to everyone else |
| Cloudflare Realtime TURN | Fallback for networks that block direct connections; short-lived credentials are issued by the Worker |

Entry is by room link or room code; generated codes are 12 random, hard-to-guess characters. In a public room the code is an invite (anyone holding it joins directly); a private room needs host approval and can also have a room password. After joining, each person gets a short-lived token, and API calls are accepted only with that token. Guests join with the invite link alone and never need the owner panel; room settings, room deletion, update and the owner panel are hidden in the guest lobby. In a private room the host approval queue is resent on host join and every periodic sync, so the approval card is not lost after a disconnect or host return.

### Staying free

The Worker and Durable Object run on the free plan. SFU and TURN share 1,000 GB/month of free egress (roughly 100 hours of five-person high-quality calls) and cost money beyond that; an internal, estimated usage cap (~17,000 participant-minutes/month, assuming roughly 45 MB of egress per minute, i.e. about 765 GB) stops new joins before paid territory. The cap is not a measurement of real Cloudflare egress; actual usage varies with video quality, screen sharing and audio-only mode, so it may trip a little early or late relative to real usage. The 1,000 GB is a shared allowance for the whole account: any other SFU app or TURN key on the same account eats from the same allowance, and Khras cannot see that usage. The internal cap is also not a hard zero-bill guarantee; it is an estimate checked when people join, so if the estimate trips late, calls already in progress run past it, or other account usage has consumed the allowance, a bill is possible. For safety, turn on Cloudflare billing alerts and watch usage in the dashboard. The host always sees the current monthly usage (minutes, estimated GB and percent of the cap) at the top of the room, updated every 30 seconds; other participants do not see it. The host can hide the usage badge and bring it back from the More menu, and that choice is stored on their own device. The displayed figure is an estimate derived from participant-minutes, not exact Cloudflare billing bytes; exact SFU usage analytics are not available through a public API.

### Setup

Five ways, easiest first:

**Way 0 — let your AI agent do it (easiest):** copy this prompt to your AI agent; it clones, deploys, sets up and tests everything and gives you the final links. It only asks you for a least-privilege token (ready-made link included). Full text in [`AGENT-SETUP.md`](AGENT-SETUP.md):

```textSet up Khras for me on my own Cloudflare account: https://github.com/SPARKY-CR/khras

Rules:
- Ask me only for a least-privilege Cloudflare API token; give me this ready-made link so I create it myself: https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22b711942448db4b0aace44d1312f9fdb0%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%5D&name=Khras%20setup
  Permissions: Workers Scripts: Edit, Calls: Edit, Account Settings: Read; only that one account, shortest expiry.
- Never put the token in chat, logs, files, git, or any other service, and never share it; take it only via hidden input and send it directly to Cloudflare and my own Worker. If you cannot take it safely, ask me to paste it myself into my own Worker's setup page.
- Clone the repo, read the README, and deploy exactly one Worker (no separate installer Worker).
- Complete setup: create the SFU app and TURN key, set the secrets and the stored token on that same Worker so future updates need only the owner key.
- Do not share the Worker URL until setup is finished.
- After setup verify: the main page (lobby) loads, /owner shows the owner panel, and /update shows the update page; run the repo tests.
- At the end give me only: my Khras link, the owner panel link (/owner), the owner key (shown once; I must keep it), and the random initial panel password if one was generated at setup, given only to me to keep and change on first login; there is no public default password.
- If something fails: explain the cause simply, do not leave it half-done, clean up extra resources you created, and tell me the next step. Check for an expired/under-privileged token, workers.dev not enabled, and a duplicate Worker name.
```

**Way 1 — one-click button + in-worker setup (easiest):** click "Deploy to Cloudflare" at the top of this page, sign in to your free Cloudflare account, and confirm; nothing is asked of you. Then open your Worker URL: until the call center is configured, Khras itself serves a setup page. There, create a least-privilege token with the [ready-made token link](https://dash.cloudflare.com/?to=/:account/api-tokens&permissionGroupKeys=%5B%7B%22key%22%3A%22e086da7e2179491d91ee5f35b3ca210a%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22b711942448db4b0aace44d1312f9fdb0%22%2C%22type%22%3A%22edit%22%7D%2C%7B%22key%22%3A%22c1fde68c7bcc44588cbb6ddbc16d6480%22%2C%22type%22%3A%22read%22%7D%5D&name=Khras%20setup) (permissions pre-selected: Workers Scripts: Edit, Calls: Edit, Account Settings: Read; that one account only) and paste the token only into that page, on your own Worker. Khras creates the SFU app and TURN key and sets its own secrets; after that the setup page locks forever. The token is stored as a secret on your Worker so future updates need only your owner key, not a fresh token; it is never logged, and you can delete it any time with “Delete stored token” on `/update` or in the dashboard. Never paste the token into any other page.

Note: the deploy button sets up Khras itself only; the Telegram bot is not part of it and is deployed separately from the `bot/` folder (see `bot/README.md`).

**Way 2 — lite setup, any system (installs nothing):** works anywhere bash and curl exist — Termux on Android, Linux, macOS, and Windows via WSL or Git Bash; the script uses that bash and curl and installs nothing else (no git, Node, Python, or wrangler). It downloads the Worker source from GitHub, creates the SFU app and TURN key, deploys, and prints your ready URL. It needs the same least-privilege token as Way 3; before asking, the script prints the ready-made token link with permissions pre-selected and tries to open it in your browser, then asks with hidden input; the token is stored as a secret on your Worker so updates need only the owner key (shown once at the end of setup):

```bash
curl -fsSL https://raw.githubusercontent.com/SPARKY-CR/khras/main/setup.sh -o setup.sh && bash setup.sh
```

**Way 3 — full automatic script (one command, with git and Node):** creates the SFU app and TURN key, deploys, and prints your ready URL. Needs a Cloudflare API token with least-privilege permissions only (Workers Scripts: Edit, Cloudflare Realtime: Edit, Account Settings: Read); scope it to that one account; it is stored as a secret on your Worker so updates need only the owner key, and you can delete it any time from `/update`. Before asking, the script prints the ready-made token link with permissions pre-selected and tries to open it in your browser; the token is asked with hidden input — never put it in an environment variable or on a command line:

```bash
git clone https://github.com/SPARKY-CR/khras && cd khras
./setup-full.sh
```

**Way 4 — manual:** set the keys only as secrets, never in code or config files:

`wrangler.toml` declares no required secrets (so the deploy button can bring the Worker up and show the setup page); on the manual route, carry the secrets with the first deploy anyway so there is no unconfigured-Worker window, and do not share the URL until setup is done. Create the temporary file with `mktemp`, `chmod 600` it before writing any value, and read values with hidden input (`read -rs`) so they land neither in shell history nor in any command's arguments. Never write secrets with a heredoc:

```bash
f=$(mktemp)
chmod 600 "$f"
trap 'rm -f "$f"' EXIT
read -r  SFU_APP_ID
read -rs SFU_APP_SECRET; echo
read -r  TURN_KEY_ID        # optional; leave empty if you have none
read -rs TURN_KEY_SECRET; echo
printf 'SFU_APP_ID=%s\nSFU_APP_SECRET=%s\n' "$SFU_APP_ID" "$SFU_APP_SECRET" > "$f"
[ -n "$TURN_KEY_ID" ] && printf 'TURN_KEY_ID=%s\n' "$TURN_KEY_ID" >> "$f"
[ -n "$TURN_KEY_SECRET" ] && printf 'TURN_KEY_SECRET=%s\n' "$TURN_KEY_SECRET" >> "$f"
for v in "$SFU_APP_ID" "$SFU_APP_SECRET" "$TURN_KEY_ID" "$TURN_KEY_SECRET"; do
  case "$v" in *[!A-Za-z0-9_-]*) echo "unexpected character in a secret; stop" >&2; exit 1;; esac
done
unset SFU_APP_ID SFU_APP_SECRET TURN_KEY_ID TURN_KEY_SECRET
npx wrangler deploy --secrets-file "$f"
rm -f "$f"; trap - EXIT
```

After the first deploy, change any secret with `npx wrangler secret put <NAME>` (it prompts with hidden input).

**Owner panel:** open your Worker URL with `/owner`. During in-Worker setup you may choose the panel username and password (only a salted PBKDF2 hash stays as a secret); if you leave them empty, username `admin` gets a random initial password unique to that install, shown only once at the end of setup; keep it and change it on first login. There is no public default password. Older/script installs with no credentials enter the panel only with the owner key to set credentials. No other panel action (update, token revoke, room deletion, usage) works until you set a new username and password. The panel shows version/update, stored-token status/revoke, monthly usage, room inspection/deletion, and username/password change. Failed logins are rate-limited with temporary lockout and the session is an httpOnly cookie; the owner key is the recovery path.

**Easy update:** tap “Update Khras” in room settings or the host More menu, or open your Worker URL with `/update` (for example `https://khras.<subdomain>.workers.dev/update`). The page shows the current and latest versions; just enter your owner key (shown once at setup; only its hash stays on the Worker) and Khras uses the stored setup token to fetch the latest `src/worker.js` from the official repo and redeploy itself. Secrets, the Durable Object and rooms stay. A fresh token is only needed when none is stored or it expired (the ready token-template link is on that page), and it is stored too. Older installs get an owner key on their first update with a fresh token, and that token is stored. Any time you want, “Delete stored token” on the same page removes the token from the Worker. If you are already on the latest version, nothing is deployed.

### Test

```bash
node test/bot.mjs        # Telegram bot against a fake API; no network
node test/e2ee.mjs       # E2EE unit test: frames, chat, key rotation, tampering
node test/password.mjs   # room-password security: PBKDF2 and attempt caps (live part with a worker URL)
node test/audit.mjs      # audit regression: joins, approval, kicks, rate limits (offline)
./setup-full.sh --self-test   # offline full setup-script tests
./setup.sh --self-test   # offline lite setup tests
node test/setup.mjs      # in-worker setup against a fake API; no network
node test/update.mjs     # in-worker update against a fake API; no network
node test/sfu.mjs https://<your-worker>.workers.dev            # live: page, presence, API, real SFU session
node test/host-settings.mjs https://<your-worker>.workers.dev  # live: host rules and room settings
```

The live tests check the page, two clients joining a room, API authentication, ICE retrieval (TURN only when configured on that Worker), creating a real SFU session, and the host rules, and exit nonzero on any failure. Real audio/video can only be tested on real phones.

### Features

| Feature | What it does |
|---|---|
| Pre-join lobby | Local preview with mic/camera toggles; video is never sent automatically and publishes only when you turn the camera on |
| In-call chat | Unread badge plus room history (last 100 messages; deleted when the room empties) |
| Screen sharing | Spotlight layout; honestly reported as unsupported where the phone browser lacks it |
| Reactions and raise hand | Floating emoji on each person's tile |
| Active speaker | Amber ring around whoever is talking |
| Audio only (data saver) | Video is neither sent nor received |
| Camera flip | Front/back without dropping the call |
| Auto-reconnect | Network drops rejoin the same room |
| Host controls | The first person to enter the room is host: pre-join settings (lock, max participants, chat), lock, remove, hand over host, and end/delete the room for everyone (with confirmation; settings, password, chat and bans are wiped and the deleted room code stays permanently closed and cannot recreate a room); a New room button mints a fresh code from the lobby or More menu; non-hosts never see the controls, and if the host leaves without handing over, the longest-present member becomes host |
| PWA | Installable; only the app shell is cached, never media or API |
| End-to-end encryption (on by default) | Prominent toggle in the lobby; the host can also switch it mid-call from the room badge; private room with host approval or public room with direct join; keys stay on phones and rotate on every join/leave; optional room password |
| Join by code & layouts | Join by link, room code, or QR; layouts for 1–8 people (floating self-view, grid, and spotlight for screen sharing) |

### Security

- Each person's SFU session is locked to them and their room; publishing is allowed only on your own session and subscribing only to tracks announced in the same room. Track names are generated by the server.
- Room codes of 10–32 characters (`A-Za-z0-9-`) are accepted; Khras-generated codes are 12 random characters and are the recommended choice, because a hand-picked guessable code (a name, a date) can be tried by anyone. Empty rooms expire, but the code itself can be reused later — links are not permanently invalidated.
- The internal monthly usage cap is an estimate designed to stop new joins before paid egress, not a hard zero-bill guarantee (see "Staying free"); join and API rate limits per IP and per room.
- Join tokens last 6 hours, travel in the `Authorization: Bearer` header, and renew via the periodic ping while you stay in the call (long calls do not drop mid-way); TURN credentials last 1 hour and are re-fetched when the connection is rebuilt.
- Security headers: CSP, `frame-ancestors 'none'`, `Referrer-Policy: no-referrer`, `nosniff`, and a self-only Permissions-Policy.
- Chat renders as text only (no HTML execution) with length and rate caps.
- **End-to-end encryption (E2EE) is on by default;** its toggle is prominent in the lobby and the host can switch it mid-call from the room badge (others only see the state). In an encrypted room, audio, video and chat are locked on the phone and Cloudflare only moves locked packets. Each phone makes its own key pair and the private key never leaves it. A **private** room means every newcomer needs host approval and the room key is sent only after approval, only to their phone; a **public** room means anyone with the link or code joins directly and gets the key automatically. The host can switch the room type anytime; switching to private rotates the key. The key also rotates on every join and leave: newcomers cannot read the past, leavers cannot read the future. The optional room password is stored only as a salted PBKDF2 hash; after 10 wrong attempts from one source (or 200 across the room) within 10 minutes, the password is not checked at all until the window passes, so guessing stops. Each device has a persistent signing identity: join requests, room-key distribution and host security-setting changes are signed and every phone verifies peers itself; the 96-bit identity fingerprint on the approval card is computed from the key, peer identities are pinned on-device, and an identity change warns and blocks epoch keys until explicitly trusted. Turning encryption off or joining an unencrypted room needs each guest's explicit consent, pending guests are never auto-admitted, and members admitted before the room became private/encrypted return to the approval queue. The 64-bit room verification code derives from all encrypted members' identities. MLS (RFC 9420) was researched and spiked, but its ready browser library (ts-mls) has no security audit, so it is not the default until independently audited; see MLS-RESEARCH.md.
- A browser without encryption support gets a clear warning and joins unencrypted only by its own explicit choice; the "no end-to-end encryption" badge is visible to everyone and there is no silent unencrypted path.
- Honest limits: names, join/leave times and IPs are visible to Cloudflare. Audio, video and chat content is hidden from Cloudflare only in an encrypted room; when the host turns E2EE off, Cloudflare sits in the middle and technically has access to audio, video and chat content, and chat text stays readable on the server. Any participant can record their screen. Because the page comes from the server, trusting the page code is the same limit as every web E2EE; the code is open source so it can be checked.

### Status

- The SFU version is built and deployed; the automated test above passes.
- The Telegram invite bot is ready in `bot/`; it is a separate Worker (`bot/wrangler.toml`) needing a BotFather token, your Khras URL, and a mandatory `WEBHOOK_SECRET` (setup in `bot/README.md`). A room it creates has E2EE on and is private by default, and the first person to enter is host and owns the settings; the bot says so in its message.
- End-to-end encryption, host approval, public/private rooms and room password are built and checked with automated and headless-browser tests; measuring on a real weak phone and real Safari still remains.

### Inspiration and credit

This project was inspired by [meeting.rs](https://github.com/meeting-rs/meeting.rs) — the idea of a private WebRTC meeting room on Cloudflare Workers. Khras is an independent implementation (a JavaScript Worker + Cloudflare Realtime SFU for group calls), and no code was copied from meeting.rs. meeting.rs is released under GPL-3.0; the Khras code is our own original work under the MIT license.

### License

MIT — [LICENSE](LICENSE). The Vazirmatn font is under the OFL-1.1 license.

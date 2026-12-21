# ربات تلگرام خراس (Khras Telegram bot)

ربات فقط لینک اتاق می‌سازد و در گروه می‌فرستد؛ خود تماس در مرورگر گوشی باز می‌شود
(ربات نمی‌تواند وارد تماس خود تلگرام شود و دوربین/میکروفون داخل مینی‌اپ قابل اعتماد نیست).

اتاقی که ربات می‌سازد به‌صورت پیش‌فرض رمزنگاری سرتاسری (E2EE) دارد و خصوصی
است (مهمان‌ها تأیید میزبان می‌خواهند) و خود ربات هم همین را در پیامش می‌گوید.
اولین نفری که وارد اتاق شود میزبان می‌شود و تنظیمات اتاق، از جمله E2EE و رمز
اتاق، دست اوست.

## راه‌اندازی

1. در تلگرام به [@BotFather](https://t.me/BotFather) پیام بدهید و با `/newbot` یک ربات تازه بسازید.
2. سه secret لازم است و هر سه اجباری‌اند؛ ربات بدون `WEBHOOK_SECRET` هیچ آپدیتی را قبول نمی‌کند:

| secret | مقدار |
|---|---|
| `BOT_TOKEN` | توکنی که BotFather می‌دهد |
| `APP_URL` | نشانی خراس، فقط مبدأ https بدون مسیر و کوئری، مثل `https://khras.example.workers.dev` |
| `WEBHOOK_SECRET` | یک رشته‌ی تصادفی بلند، مثل خروجی `openssl rand -hex 32` |

چون این secretها در `bot/wrangler.toml` اجباری اعلام شده‌اند، دیپلوی اول باید
آن‌ها را همراهش ببرد. فایل موقت را با `mktemp` بسازید، پیش از نوشتن هر مقداری
`chmod 600` کنید و مقدارها را با ورودی مخفی (`read -rs`) بگیرید تا نه در
تاریخچه‌ی شل بمانند، نه در آرگومان دستوری دیده شوند. secret را هرگز با
heredoc یا داخل ریپو ننویسید:

```bash
f=$(mktemp)
chmod 600 "$f"
read -rs BOT_TOKEN; echo
read -r  APP_URL
read -rs WEBHOOK_SECRET; echo
printf 'BOT_TOKEN=%s\nAPP_URL=%s\nWEBHOOK_SECRET=%s\n' \
  "$BOT_TOKEN" "$APP_URL" "$WEBHOOK_SECRET" > "$f"
case "$BOT_TOKEN" in [0-9]*:[A-Za-z0-9_-]*) ;; *) echo "bad BOT_TOKEN shape" >&2; exit 1;; esac
case "$WEBHOOK_SECRET" in *[!A-Za-z0-9_-]*|"") echo "WEBHOOK_SECRET: use openssl rand -hex 32" >&2; exit 1;; esac
case "$APP_URL" in https://*[!A-Za-z0-9.:/-]*|*://*/*/*) echo "APP_URL must be a bare https origin" >&2; exit 1;; esac
unset BOT_TOKEN APP_URL WEBHOOK_SECRET
cd bot
npx wrangler deploy --secrets-file "$f"
rm -f "$f"
```

بعد از دیپلوی اول، عوض‌کردن هر secret با `npx wrangler secret put <NAME>` در همین پوشه انجام می‌شود (مقدار را با ورودی مخفی می‌خواهد).

اختیاری ولی پیشنهادی برای گروه‌ها: نام کاربری ربات را در `bot/wrangler.toml`
به‌صورت var بگذارید تا `/khras@YourBot` هم کار کند (دستور خطاب به ربات‌های دیگر
همیشه نادیده گرفته می‌شود؛ بدون این var فقط `/khras` ساده پذیرفته می‌شود):

```toml
[vars]
BOT_USERNAME = "YourBot"
```

توجه: var فقط با دیپلوی دوباره اعمال می‌شود؛ بعد از گذاشتن یا عوض‌کردنش در
همین پوشه `npx wrangler deploy` بزنید (secretها سر جایشان می‌مانند).

3. وب‌هوک را وصل کنید. توکن و secret را نه در کوئری نشانی بگذارید (در لاگ‌ها
می‌مانند) و نه در آرگومان `curl` (در فهرست پروسه‌ها دیده می‌شود)؛ هر دو از
ورودی مخفی خوانده و با `curl -K -` از راه stdin به curl داده می‌شوند.
`allowed_updates` را هم فقط روی `message` بگذارید تا تلگرام آپدیت اضافه نفرستد:

```bash
read -rs BOT_TOKEN; echo
read -rs WEBHOOK_SECRET; echo
case "$BOT_TOKEN" in [0-9]*:[A-Za-z0-9_-]*) ;; *) echo "bad BOT_TOKEN shape" >&2; exit 1;; esac
case "$WEBHOOK_SECRET" in *[!A-Za-z0-9_-]*|"") echo "WEBHOOK_SECRET: use openssl rand -hex 32" >&2; exit 1;; esac
printf 'url = "https://api.telegram.org/bot%s/setWebhook"\ndata-urlencode = "url=https://khras-bot.example.workers.dev/"\ndata-urlencode = "secret_token=%s"\ndata-urlencode = "allowed_updates=[\\"message\\"]"\n' \
  "$BOT_TOKEN" "$WEBHOOK_SECRET" | curl -sS -K -
echo
unset BOT_TOKEN WEBHOOK_SECRET
```

پاسخ باید `"ok":true` داشته باشد؛ اگر نداشت، وب‌هوک وصل نشده است و خطای داخل
پاسخ را برطرف کنید و دوباره بزنید. نشانی وب‌هوک باید نشانی واقعی Worker ربات
شما باشد (خروجی `wrangler deploy` نشانش می‌دهد).

4. ربات را به گروه اضافه کنید؛ هرکس `/khras` بزند (یا `/khras شب‌نشینی` با اسم دلخواه)، لینک اتاق تازه در گروه می‌آید.

---

The bot only creates a room link and posts it in the group; the call itself opens
in the phone browser (a bot cannot join Telegram's own calls, and camera/mic
inside a mini-app is unreliable).

Note: a room the bot creates **is** end-to-end encrypted and private by
default (guests need host approval), and the bot says so in its message. The
first person to enter becomes host and controls the room settings, including
E2EE and setting a room password.

## Setup

1. Message [@BotFather](https://t.me/BotFather) and create a new bot with `/newbot`.
2. Three secrets are required, and all three are mandatory — the bot refuses
   every update when `WEBHOOK_SECRET` is unset:

| Secret | Value |
|---|---|
| `BOT_TOKEN` | the token BotFather gives you |
| `APP_URL` | your Khras URL, a bare https origin with no path or query, e.g. `https://khras.example.workers.dev` |
| `WEBHOOK_SECRET` | a long random string, e.g. the output of `openssl rand -hex 32` |

Because these are declared as required in `bot/wrangler.toml`, the first deploy
must carry them along. Create the temporary file with `mktemp`, `chmod 600` it
before writing any value, and read values with hidden input (`read -rs`) so
they land neither in shell history nor in any command's arguments. Never write
secrets with a heredoc or inside the repo:

```bash
f=$(mktemp)
chmod 600 "$f"
read -rs BOT_TOKEN; echo
read -r  APP_URL
read -rs WEBHOOK_SECRET; echo
printf 'BOT_TOKEN=%s\nAPP_URL=%s\nWEBHOOK_SECRET=%s\n' \
  "$BOT_TOKEN" "$APP_URL" "$WEBHOOK_SECRET" > "$f"
case "$BOT_TOKEN" in [0-9]*:[A-Za-z0-9_-]*) ;; *) echo "bad BOT_TOKEN shape" >&2; exit 1;; esac
case "$WEBHOOK_SECRET" in *[!A-Za-z0-9_-]*|"") echo "WEBHOOK_SECRET: use openssl rand -hex 32" >&2; exit 1;; esac
case "$APP_URL" in https://*[!A-Za-z0-9.:/-]*|*://*/*/*) echo "APP_URL must be a bare https origin" >&2; exit 1;; esac
unset BOT_TOKEN APP_URL WEBHOOK_SECRET
cd bot
npx wrangler deploy --secrets-file "$f"
rm -f "$f"
```

After the first deploy, change any secret with `npx wrangler secret put <NAME>` from this folder (it prompts with hidden input).

Optional but recommended for groups: set the bot username as a var in
`bot/wrangler.toml` so `/khras@YourBot` also works (commands addressed to other
bots are always ignored; without the var only bare `/khras` is accepted):

```toml
[vars]
BOT_USERNAME = "YourBot"
```

Note: a var only takes effect on redeploy; after setting or changing it, run
`npx wrangler deploy` from this folder (secrets stay in place).

3. Point the webhook at the bot worker. Never put the token or secret in a URL
query string (they end up in logs) or in `curl`'s arguments (visible in the
process list); both are read with hidden input and handed to curl on stdin via
`curl -K -`. Set `allowed_updates` to `message` only so Telegram sends nothing
extra:

```bash
read -rs BOT_TOKEN; echo
read -rs WEBHOOK_SECRET; echo
case "$BOT_TOKEN" in [0-9]*:[A-Za-z0-9_-]*) ;; *) echo "bad BOT_TOKEN shape" >&2; exit 1;; esac
case "$WEBHOOK_SECRET" in *[!A-Za-z0-9_-]*|"") echo "WEBHOOK_SECRET: use openssl rand -hex 32" >&2; exit 1;; esac
printf 'url = "https://api.telegram.org/bot%s/setWebhook"\ndata-urlencode = "url=https://khras-bot.example.workers.dev/"\ndata-urlencode = "secret_token=%s"\ndata-urlencode = "allowed_updates=[\\"message\\"]"\n' \
  "$BOT_TOKEN" "$WEBHOOK_SECRET" | curl -sS -K -
echo
unset BOT_TOKEN WEBHOOK_SECRET
```

The response must contain `"ok":true`; if it does not, the webhook is not set —
fix the error in the response and run it again. The webhook URL must be your
bot Worker's real URL (printed by `wrangler deploy`).

4. Add the bot to your group; anyone sending `/khras` (or `/khras movie night` for a titled room) gets a fresh room link.

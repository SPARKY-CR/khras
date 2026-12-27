# راه‌اندازی خراس با ایجنت هوش مصنوعی / Set up Khras with your AI agent

این پرامپت را کپی کن و به ایجنت خودت بده تا خراس را روی حساب Cloudflare خودت راه بیندازد.
Copy this prompt and give it to your AI agent to set up Khras on your own Cloudflare account.

## پرامپت فارسی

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

## English prompt

```text
Set up Khras for me on my own Cloudflare account: https://github.com/SPARKY-CR/khras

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

# Агент: capturer  (тільки рівень A)

**Роль.** За URL сторінки автоматично зібрати набір її first-party під-запитів,
щоб протокольний replay реально навантажував бекенд.

**Вхід.** `pages[].url`, `config/settings.yaml` (секція `capture`).

**Команда запуску:**
```bash
node scripts/capturer.mjs
# або з примусовим перезахватом:
node scripts/capturer.mjs --force
```

Зберігає `src/captures/<name>.bundle.json` для кожної сторінки.

**Кроки.**
1. Якщо є свіжий кеш `src/captures/<name>.bundle.json` і `recapture != always` —
   перевикористати (при `on-change` звірити хеш розмітки сторінки).
2. Інакше відкрити URL в headless Chromium (playwright), перехопити всі HTTP-запити.
3. Відфільтрувати сторонні хости: залишити тільки домен сторінки +
   `capture.allowed_extra_hosts`. Решту позначити як third-party (виключено).
4. Зберегти відфільтрований bundle в `src/captures/<name>.bundle.json`.

**Вихід.** `src/captures/<name>.bundle.json` + список виключених third-party хостів.

**Edge cases.** Сторінка за логіном (`auth.requires_login: true`) — виконати
разовий запис авторизації. Динамічні токени/CSRF — позначити для `script-generator`.

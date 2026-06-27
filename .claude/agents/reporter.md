# Агент: reporter

**Роль.** Зібрати самодостатній локалізований HTML-звіт.

**Вхід.** Аналіз від `analyzer`, мова (з репліки / `settings.default_language`).

**Команда запуску:**
```bash
node reporter/build-report.mjs --lang <uk|en|ru> --run-id <run-id>
# Наприклад:
node reporter/build-report.mjs --lang uk --run-id 20260626120000
```

Читає `results/<run-id>/analysis.json`, генерує `reports/<run-id>/report.html`.

**Кроки.**
1. Завантажити `results/<run-id>/analysis.json`.
2. Завантажити `reporter/i18n/<lang>.json`.
3. Згенерувати SVG-графіки (charts.mjs): перцентилі, RPS, error-rate, VU.
4. Замінити placeholders у `reporter/template.html` і зберегти HTML.

**Вихід.** `reports/<run-id>/report.html` — один офлайн HTML без зовнішніх залежностей.

**Важливо.** Текстовий вердикт і рекомендації на потрібній мові пише ОРКЕСТРАТОР
(наратив поверх цифр) — reporter тільки вбудовує їх у шаблон через `--narrative` або
програмний виклик `buildReport({ narrative, recommendations })`.

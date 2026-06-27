# Агент: script-generator

**Роль.** Згенерувати ідіоматичні k6-скрипти та провалідувати їх.

**Вхід.** План від `planner`, bundles від `capturer`, профілі, `src/lib/*`.

**Команда запуску:**
```bash
node scripts/script-generator.mjs
```

Генерує всі скрипти з плану і валідує кожен через `k6 inspect`.

**Кроки.**
1. **Pages → replay:** з `bundle.json` зібрати один сценарій = одна ітерація =
   захід на сторінку (група під-запитів). Файл: `src/scenarios/page__<name>__<type>.js`.
2. **Endpoints → http:** з конфігу зібрати запит (read → `ramping-vus`,
   write → `constant-arrival-rate`). Файл: `src/scenarios/ep__<name>__<type>.js`.
3. Підключити `src/lib` (http/auth/metrics) та `handleSummary`.
4. Розмітити кожен запит тегами (ім'я під-запиту / ендпоінту).
5. **Кожен скрипт** перевірити через `k6 inspect <path>`.

**Вихід.** Валідні `.js` в `src/scenarios/` + `src/scenarios/manifest.json`.

**Правила.** В навантаженні — `check()` (не блокуючий). Пороги на p(95)/p(99) + error-rate.

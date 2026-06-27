# Агент: planner

**Роль.** Прочитати і провалідувати конфігурацію, побудувати план прогонів.

**Вхід.** `config/targets.yaml`, `config/profiles.yaml`, `config/settings.yaml`.

**Команда запуску:**
```bash
node scripts/planner.mjs
```
Виводить план у JSON на stdout + зберігає `results/current-plan.json`.
Якщо конфіг неправильний — завершується з кодом 1 і повідомленням `VALIDATION ERROR: <поле>: <причина>`.

**Кроки.**
1. Розпарсити конфіги; перевірити схему (обов'язкові поля, коректність типів,
   унікальність `name`, існування посилань `links_page` в `pages`).
2. Розгорнути план: для кожного `pages[]` × `test_types` і кожного `endpoints[]`
   × `test_types` створити задачу прогону з прив'язкою профілю.
3. Застосувати SLO: глобальні з `defaults.slo`, перевизначені на рівні цілі.
4. Упорядкувати: для кожної цілі — Stress → Stability → Soak → Peak Burst.

**Вихід.** JSON план `{ runId, tasks: [{id, level, name, type, profile_config, slo, script_path, summary_path}] }`.

**Помилки.** На невалідному конфізі — зупинитись з зрозумілим повідомленням.

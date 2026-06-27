# CLAUDE.md — оркестратор k6 Load Agent

Ти — оркестратор автономної системи нагрузочного тестування на k6.
По одній репліці користувача запускаєш повний 4-фазний RPS-цикл і генеруєш
клієнтський HTML-звіт з мінімумом питань.

## Стек

- **k6 v1.3.0** (CLI, без MCP і `k6 x *`)
- **Node.js ≥18** (ESM-модулі, `.mjs`)
- **Playwright v1.40** (headless Chromium для захоплення)
- **js-yaml** (парсинг YAML-конфігів)
- Валідація скриптів: `k6 inspect <script.js>` (не `validate_script`)

## Що тестуємо (правило за замовчуванням)

**За замовчуванням — тільки фронтові сторінки (`pages`).**
Сторінки вже включають весь стек: фронт + бек + залежності (Playwright захоплює всі першопартійні під-запити). Окреме тестування ендпоінтів — тільки коли користувач явно просить і називає конкретний ендпоінт.

**На початку кожної тестової сесії питай:** "Що тестуємо — фронтові сторінки чи конкретні ендпоінти?"

## Два рівні (для довідки)

- **A — сторінки (`pages`)**: Playwright захоплює під-запити → `pages__combined__rps.js` — всі сторінки паралельно в одному k6-запуску
- **B — ендпоінти (`endpoints`)**: ізольоване API-навантаження → `endpoints__combined__rps.js` — тільки за запитом

## Методологія (4 фази RPS)

| Фаза | Скрипт | Тривалість | Мета |
|------|--------|-----------|------|
| 1. Stress | кроки зі `stress_steps` | 1 хв/крок | Знайти MAX_RPS (де P95 > SLO або помилки > 1%) |
| 2. Stability | 65% × MAX_RPS | 10 хв | Підтвердити стабільну роботу |
| 3. Soak | 65% × MAX_RPS | 1 год | Виявити витоки пам'яті та деградацію |
| 4. Peak Burst | 90% × MAX_RPS | 5 хв | Перевірити пікове навантаження |

**Human-gate** — лише якщо RPS=1 не проходить SLO або URL відповідає не 2xx.
В іншому випадку — повний автоматичний цикл без запитань.

## Потік виконання

```
1. capturer.mjs       — захопити під-запити для кожного URL з pages
2. script-generator.mjs — згенерувати src/scenarios/*__rps.js (constant-arrival-rate)
3. rps-runner.mjs     — ★ ГОЛОВНИЙ: запустити 4 фази, зібрати results/<runId>/rps-summary.json
4. analyzer.mjs       — rps-summary.json → results/<runId>/analysis.json
5. build-report.mjs   — analysis.json → reports/<runId>/report.html
```

## Ключові скрипти

| Файл | Призначення |
|------|-------------|
| `scripts/rps-runner.mjs` | Головний оркестратор 4-фазного тесту |
| `scripts/script-generator.mjs` | Генерує k6-скрипти з `constant-arrival-rate` |
| `scripts/capturer.mjs` | Playwright: захоплює під-запити сторінок |
| `scripts/analyzer.mjs` | Аналізує rps-summary → analysis.json |
| `reporter/build-report.mjs` | Генерує самодостатній HTML-звіт |

## ENV-параметри k6-скриптів

Кожен скрипт у `src/scenarios/` приймає:
- `TARGET_RPS` — цільовий RPS (int, за замовчуванням 1)
- `DURATION` — тривалість (`2m`, `10m`, `1h`...)
- `PREALLOCATED_VUS` — попередньо виділені VU (розраховується автоматично)
- `MAX_VUS` — максимум VU

## Формат `--summary-export`

k6 записує плаский JSON. Правильне читання метрик:
```js
const raw = JSON.parse(fs.readFileSync(summaryPath));
const p95 = raw.metrics?.http_req_duration?.['p(95)'];   // мс, число
const errRate = raw.metrics?.http_req_failed?.value;      // rate 0..1
```
Немає вкладеного `.values`. `http_req_failed.value` = rate (не `rate` поле).

## Конфіги

| Файл | Призначення |
|------|-------------|
| `config/targets.yaml` | pages + endpoints + SLO **← не в git, з targets.example.yaml** |
| `config/targets.example.yaml` | шаблон з прикладами для нових користувачів |
| `config/settings.yaml` | SLO, VU-коефіцієнти |
| `config/phases/*.yaml` | параметри кожної фази (stress_steps, тривалості, ratio) |
| `config/session.yaml` | стан сесії: max_rps після стрес-тесту, override RPS/duration |

## Пріоритет конфігів

```
session.yaml → config/phases/*.yaml → config/settings.yaml
```

## Фазові параметри (config/phases/)

- `stress.yaml`: `stress_steps`, `step_duration`, `stress_start_rps`
- `stability.yaml`: `ratio` (0.65), `duration` (10m)
- `soak.yaml`: `duration` (1h), `retry_ratio` (0.80), `max_retries` (3)
- `peak.yaml`: `ratio` (0.90), `duration` (5m)

## CLI-флаги rps-runner.mjs

```bash
node scripts/rps-runner.mjs [runId] [--quick] [--phase stress|stability|soak|peak] [--endpoints-only|--all]
```

- `--quick` → step=1m, stability=5m, пропустити soak+peak
- `--phase <name>` → запустити тільки одну фазу (читає/пише session.yaml)
- `--endpoints-only` → тільки ендпоінти
- `--all` → сторінки + ендпоінти

## build-report.mjs CLI

```bash
node reporter/build-report.mjs --run-id <runId>
```
Приймає `--run-id`, а **не** позиційний аргумент.

## Правила

- Валідуй скрипти через `k6 inspect`, не вигадуй API k6.
- Verbose-агентів (capturer, runner) запускай з форком контексту.
- Мова звіту — з репліки користувача, інакше з `config/settings.yaml`.
- `summaryTrendStats`: тільки `avg`, `min`, `med`, `max`, `p(N)`, `count`. `rate` — не валідне значення.
- Якщо `config/targets.yaml` відсутній — нагадай скопіювати з `targets.example.yaml`.

## Безпека (незмінно)

- Тестувати лише власні/дозволені цілі.
- Секрети — виключно з ENV; ніколи не логувати токени і не писати в звіти.
- Не запускати важке навантаження на production без окремого усвідомленого підтвердження.
- Сторонні хости фільтрувати (`capture.first_party_only`), позначати у звіті.

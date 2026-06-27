# k6 Load Agent

Автономна система нагрузочного тестування на k6. По одній репліці користувача запускає повний 4-фазний цикл і генерує клієнтський HTML-звіт.

## Методологія (4 фази RPS)

| Фаза | Назва | Тривалість | Мета |
|------|-------|-----------|------|
| 1 | **Stress** | 2 хв / крок | Знайти MAX_RPS — точку деградації (P95 > 3с або помилки > 1%) |
| 2 | **Stability** | 10 хв | Підтвердити STABLE_RPS = 65% × MAX_RPS |
| 3 | **Soak** | 1 год | Виявити витоки пам'яті та деградацію під тривалим навантаженням |
| 4 | **Peak Burst** | 5 хв | Перевірити 90% × MAX_RPS — «чорна п'ятниця» |

Human-gate лише якщо RPS=1 не проходить SLO або URL відповідає не 2xx. В іншому випадку — повний автоматичний цикл.

## Два рівні тестування

- **Level A — Сторінки (`pages`)**: headless Playwright захоплює всі першопартійні під-запити → replay через `constant-arrival-rate`
- **Level B — Ендпоінти (`endpoints`)**: ізольоване навантаження на API для локалізації проблем бекенду

## Структура проекту

```
k6-load-agent/
├── config/
│   ├── targets.yaml          # Сторінки та ендпоінти для тестування
│   ├── settings.yaml         # RPS-кроки, тривалості фаз, SLO, VU-параметри
│   └── profiles.yaml         # (legacy) профілі навантаження
│
├── scripts/
│   ├── rps-runner.mjs        # ★ Головний оркестратор — запускає всі 4 фази
│   ├── script-generator.mjs  # Генерує k6-скрипти з constant-arrival-rate
│   ├── capturer.mjs          # Playwright: захоплює під-запити сторінок
│   ├── planner.mjs           # Читає конфіги, будує план прогонів
│   └── analyzer.mjs          # Аналізує rps-summary.json → analysis.json
│
├── src/
│   ├── scenarios/            # Згенеровані k6-скрипти (git-ignored)
│   │   ├── ep__*__rps.js     # Level B: ендпоінти
│   │   └── page__*__rps.js   # Level A: сторінки
│   ├── captures/             # HAR-бандли від capturer (git-ignored)
│   │   └── *.bundle.json
│   ├── lib/
│   │   ├── http.js           # Обгортки над k6/http
│   │   ├── auth.js           # Bearer / Basic / API-key автентифікація
│   │   ├── metrics.js        # Кастомні k6-метрики
│   │   ├── thresholds.js     # Побудова порогів за SLO
│   │   └── checks.js         # Хелпери для k6 check()
│   └── summary/
│       └── handleSummary.js  # Форматер підсумку + запис summary-файлу
│
├── reporter/
│   └── build-report.mjs      # Генератор самодостатнього HTML-звіту
│
├── results/                  # Результати прогонів (git-ignored)
│   └── <runId>/
│       ├── rps-summary.json  # Сирі дані всіх фаз
│       └── analysis.json     # Оброблені метрики
│
├── reports/                  # Готові HTML-звіти (git-ignored)
│   └── <runId>/report.html
│
├── CLAUDE.md                 # Інструкції для Claude Code
├── package.json
└── .gitignore
```

## Швидкий старт

### 1. Встановлення

```bash
npm install
npx playwright install chromium
```

### 2. Налаштування цілей

Відредагуйте `config/targets.yaml`:

```yaml
pages:
  - name: home
    url: https://your-site.com/
    description: "Головна сторінка"

endpoints:
  - name: categories_api
    url: https://api.your-site.com/categories
    method: GET
    kind: read
```

### 3. Захоплення під-запитів сторінок

```bash
node scripts/capturer.mjs
# Зберігає src/captures/<name>.bundle.json
```

### 4. Генерація k6-скриптів

```bash
node scripts/script-generator.mjs
# Зберігає src/scenarios/*__rps.js + manifest.json
```

### 5. Запуск 4-фазного тесту

```bash
node scripts/rps-runner.mjs
# або з явним runId:
node scripts/rps-runner.mjs 20260626120000
```

Автоматично запускає всі фази для кожної цілі. Human-gate лише при критичних проблемах.

### 6. Аналіз і звіт

```bash
node scripts/analyzer.mjs <runId>
node reporter/build-report.mjs --run-id <runId>
# → reports/<runId>/report.html
```

## Конфігурація

### `config/targets.yaml`

```yaml
slo:
  http_req_duration_p95_ms: 3000   # SLO: P95 ≤ 3 секунди
  error_rate_max: 0.01              # SLO: помилки < 1%

pages:
  - name: <slug>
    url: <full-url>
    description: <опис>

endpoints:
  - name: <slug>
    url: <full-url>
    method: GET | POST | PUT | DELETE
    kind: read | write
    links_page: <page-name>   # пов'язана сторінка для воронки
```

### `config/settings.yaml`

```yaml
capture:
  first_party_only: true
  allowed_extra_hosts:          # додаткові першопартійні домени
    - api.your-site.com

rps_test:
  slo_p95_ms: 3000
  slo_error_rate: 0.01
  stress_steps: [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 80, 100]
  step_duration: "2m"
  stability_ratio: 0.65
  stability_duration: "10m"
  soak_duration: "1h"
  soak_retry_ratio: 0.80
  soak_max_retries: 3
  peak_burst_ratio: 0.90
  peak_burst_duration: "5m"
  vus_per_rps: 5
  max_vus: 500
  auto_continue: true
```

## Безпека

- Тестувати лише власні/дозволені цілі
- Секрети — виключно через ENV-змінні; ніколи не логувати токени
- Не запускати важке навантаження на production без окремого підтвердження
- Сторонні хости фільтруються (`capture.first_party_only`), позначаються у звіті

## Залежності

| Пакет | Версія | Призначення |
|-------|--------|-------------|
| [k6](https://k6.io) | v1.3.0+ | Рушій нагрузочного тестування |
| [playwright](https://playwright.dev) | ^1.40 | Headless браузер для захоплення |
| [js-yaml](https://github.com/nodeca/js-yaml) | ^4.1 | Парсинг YAML-конфігів |

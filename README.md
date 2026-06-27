# k6 Load Agent

Автономна система навантажувального тестування на k6. По одній репліці запускає повний 4-фазний RPS-цикл і генерує HTML-звіт.

## Методологія (4 фази RPS)

| Фаза | Тривалість | Мета |
|------|-----------|------|
| **Stress** | 1 хв / крок | Знайти MAX_RPS — поріг деградації (P95 > SLO або помилки > 1%) |
| **Stability** | 10 хв | Підтвердити STABLE_RPS = 65% × MAX_RPS |
| **Soak** | 1 год | Виявити витоки пам'яті та деградацію |
| **Peak Burst** | 5 хв | Перевірити 90% × MAX_RPS |

Human-gate — лише якщо RPS=1 не проходить SLO або URL відповідає не 2xx.

## Встановлення

**Вимоги:** Node.js ≥ 18, k6 v1.3.0+

```bash
npm install
npx playwright install chromium
```

## Швидкий старт

### 1. Налаштуй цілі

```bash
cp config/targets.example.yaml config/targets.yaml
```

Відредагуй `config/targets.yaml` — вкажи свої URL, SLO і `stress_start_rps` для кожної сторінки.

> `config/targets.yaml` є в `.gitignore` — реальні URL не потраплять у репозиторій.

### 2. Запусти тест через Claude Code

```
/rps
```

Claude сам запитає що тестуємо (сторінки чи ендпоінти), виконає захоплення під-запитів, запустить 4 фази і згенерує звіт.

### 3. Або запусти вручну

```bash
# Захопити під-запити сторінок (один раз або при зміні сторінки)
node scripts/capturer.mjs

# Згенерувати k6-скрипти
node scripts/script-generator.mjs

# Запустити повний цикл
node scripts/rps-runner.mjs

# Тільки одну фазу
node scripts/rps-runner.mjs --phase stress
node scripts/rps-runner.mjs --phase stability
node scripts/rps-runner.mjs --phase soak
node scripts/rps-runner.mjs --phase peak

# Швидка перевірка (~25 хв, без Soak і Peak)
node scripts/rps-runner.mjs --quick

# Аналіз і звіт
node scripts/analyzer.mjs <runId>
node reporter/build-report.mjs --run-id <runId>
```

## Конфігурація

### `config/targets.yaml` (не в git)

```yaml
defaults:
  base_url: "https://www.your-site.com"

slo:
  http_req_duration_p95_ms: 3000   # P95 ≤ 3 сек
  error_rate_max: 0.01              # помилки < 1%

pages:
  - name: home
    url: https://www.your-site.com/
    stress_start_rps: 8            # старт стрес-тесту з цього RPS

endpoints:
  - name: categories_api
    url: https://api.your-site.com/categories
    method: GET
    kind: read
    stress_start_rps: 16
```

Дивись повний приклад у `config/targets.example.yaml`.

### `config/phases/` — параметри фаз

| Файл | Параметри |
|------|-----------|
| `stress.yaml` | `stress_steps`, `step_duration`, `stress_start_rps` |
| `stability.yaml` | `ratio` (0.65), `duration` (10m) |
| `soak.yaml` | `duration` (1h), `retry_ratio`, `max_retries` |
| `peak.yaml` | `ratio` (0.90), `duration` (5m) |

### `config/session.yaml` — поточна сесія

Після `/stress` runner автоматично записує `max_rps`. Перед `/stability`, `/soak`, `/peak` можна вручну вказати RPS і тривалість:

```yaml
stress:
  max_rps: 32           # заповнює runner після стрес-тесту

stability:
  rps:                  # порожньо = 65% × max_rps
  duration: "2m"        # порожньо = 10m. "2m" для відладки

soak:
  duration: "5m"        # порожньо = 1h. "5m" для відладки
```

### `config/settings.yaml` — глобальні параметри

```yaml
capture:
  first_party_only: true
  allowed_extra_hosts:
    - api.your-site.com   # першопартійний API на окремому домені

rps_test:
  slo_p95_ms: 3000
  slo_error_rate: 0.01
  vus_per_rps: 5
  max_vus: 500
```

## Структура проекту

```
k6-load-agent/
├── config/
│   ├── targets.yaml          # ← твій файл (не в git, з targets.example.yaml)
│   ├── targets.example.yaml  # шаблон з прикладами
│   ├── settings.yaml         # SLO, VU-параметри
│   ├── session.yaml          # стан поточної сесії (max_rps тощо)
│   └── phases/               # тривалості і коефіцієнти кожної фази
│
├── scripts/
│   ├── rps-runner.mjs        # головний оркестратор 4 фаз
│   ├── capturer.mjs          # Playwright: захоплює під-запити сторінок
│   ├── script-generator.mjs  # генерує k6-скрипти
│   ├── planner.mjs           # завантажує і мержить всі конфіги
│   └── analyzer.mjs          # rps-summary.json → analysis.json
│
├── reporter/
│   └── build-report.mjs      # генерує самодостатній HTML-звіт
│
├── src/
│   ├── lib/                  # хелпери для k6-скриптів
│   ├── captures/             # бандли під-запитів (git-ignored)
│   └── scenarios/            # згенеровані k6-скрипти (git-ignored)
│
├── results/<runId>/          # сирі дані прогонів (git-ignored)
├── reports/<runId>/          # HTML-звіти (git-ignored)
└── .claude/commands/         # slash-команди для Claude Code
```

## Slash-команди (Claude Code)

| Команда | Дія |
|---------|-----|
| `/rps` | Повний 4-фазний цикл |
| `/stress` | Тільки Phase 1 — знайти MAX_RPS |
| `/stability` | Тільки Phase 2 — підтвердити STABLE_RPS |
| `/soak` | Тільки Phase 3 — тривала перевірка |
| `/peak` | Тільки Phase 4 — пікове навантаження |
| `/rps-capture` | Захопити під-запити сторінок |
| `/rps-report` | Згенерувати звіт з існуючих результатів |

## Безпека

- Тестувати лише власні/дозволені цілі
- Секрети — виключно через ENV; ніколи не логувати токени у звіти
- Не запускати важке навантаження на production без окремого підтвердження
- Сторонні хости фільтруються (`first_party_only: true`)

## Залежності

| Пакет | Призначення |
|-------|-------------|
| [k6](https://k6.io) v1.3.0+ | Рушій навантажувального тестування |
| [Playwright](https://playwright.dev) ^1.40 | Headless Chromium для захоплення |
| [js-yaml](https://github.com/nodeca/js-yaml) ^4.1 | Парсинг YAML |

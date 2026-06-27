Запусти повний 4-фазний RPS-тест.

Аргументи: $ARGUMENTS

## Крок 0 — уточнення (завжди)

Запитай: **"Що тестуємо — фронтові сторінки чи конкретні ендпоінти?"**

- **Сторінки (default)** → `pages__combined__rps.js` — всі сторінки паралельно, включає весь стек
- **Ендпоінти** → `endpoints__combined__rps.js` → додай `--endpoints-only`
- **Обидва** → `--all`

Якщо в $ARGUMENTS є явна вказівка (`--pages`, `--endpoints`, `--all`) — не питай.

Також запитай режим:
- `--quick` → step=1m, stability=5m, без Soak+Peak (~25-35 хв)
- (без флагів) → повний цикл (~1.5-2 год)

## Крок 1 — перевірка конфігу

Прочитай `config/targets.yaml` і `config/session.yaml`. Виведи:
- Список URL що будуть тестуватись
- SLO (P95 ms, error rate)
- Якщо в session.yaml є `stress.max_rps` — показати: "Попередній MAX_RPS = N. Запустити повний цикл заново чи конкретну фазу (/stability, /soak, /peak)?"

## Крок 2 — захоплення (тільки для сторінок)

Перевір `src/captures/` — є `*.bundle.json` для кожної сторінки?
Якщо відсутній — запусти: `node scripts/capturer.mjs`

## Крок 3 — генерація скриптів

```bash
node scripts/script-generator.mjs
```
Після генерації валідуй: `k6 inspect src/scenarios/pages__combined__rps.js`

## Крок 4 — probe URLs

`curl -s -o /dev/null -w "%{http_code}"` кожен URL. Якщо не 2xx — human-gate (зупинись і покажи помилку).

## Крок 5 — тест

Сформуй runId: `YYYYMMDD_HHMMSS`.

```bash
node scripts/rps-runner.mjs <runId> [--quick] [--endpoints-only|--all]
```

Runner автоматично:
1. Stress → знаходить MAX_RPS → записує в `config/session.yaml`
2. Stability → 65% × MAX_RPS
3. Soak → 1h (або з session.yaml → soak.duration)
4. Peak → 90% × MAX_RPS

## Крок 6 — аналіз і звіт

```bash
node scripts/analyzer.mjs <runId>
node reporter/build-report.mjs --run-id <runId>
```

Виведи абсолютний шлях до `reports/<runId>/report.html` та короткий підсумок:
- MAX_RPS, STABLE_RPS
- Статус кожної фази (PASS/FAIL)

## Альтернатива: окремі фази

Якщо потрібно запустити лише одну фазу — використай:
`/stress`, `/stability`, `/soak`, `/peak`
(читають/пишуть `config/session.yaml`)

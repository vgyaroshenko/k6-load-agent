# /peak — Фаза 4: Peak Burst Test

Короткий тест пікового навантаження: ~90% від MAX_RPS протягом 5 хвилин.
Перевіряє поведінку системи в моменти максимального навантаження.

## Що робиш

1. Прочитай `config/session.yaml`:
   - Якщо `stress.max_rps` порожнє і `peak.rps` також порожнє:
     > "⚠ Не знайдено MAX_RPS. Запусти `/stress` спочатку або вкажи `peak.rps` вручну в session.yaml."
   - Показати: `PEAK_RPS = round(MAX_RPS × 0.90) = N` (або з session.peak.rps)

2. Якщо потрібно — питання:
   - Кастомний RPS? → запиши в `session.yaml → peak.rps`
   - Кастомна тривалість (наприклад 2m)? → запиши в `session.yaml → peak.duration`

3. Сформуй runId або використай існуючий.

4. Запусти **з форком контексту**:
   ```bash
   node scripts/rps-runner.mjs <runId> --phase peak [--endpoints-only|--all]
   ```

5. Після завершення:
   - `PASS` → всі 4 фази завершено, рекомендувати `/rps-report <runId>` для генерації звіту
   - `FAIL` → показати метрики, пояснити що пік перевищує можливості системи

## Параметри в session.yaml

```yaml
peak:
  rps:       # порожньо = ratio × max_rps. Вказати число для override.
  duration:  # порожньо = "5m". "2m" для швидкого peek-тесту.
```

## Після /peak

Якщо всі фази завершено — запропонувати:
```
node scripts/analyzer.mjs <runId>
node reporter/build-report.mjs <runId>
```
або використати `/rps-report <runId>`.

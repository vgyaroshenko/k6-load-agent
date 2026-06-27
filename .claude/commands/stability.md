# /stability — Фаза 2: Stability Test

Запускає тест стабільності: навантаження ~65% від MAX_RPS протягом 10 хвилин.
Підтверджує, що система витримує тривале навантаження без деградації.

## Що робиш

1. Прочитай `config/session.yaml`. Якщо `stress.max_rps` порожнє:
   > "⚠ MAX_RPS не знайдено в session.yaml. Спочатку запусти `/stress` або встанови `stress.max_rps` вручну."
   Якщо є — показати: `MAX_RPS = N, STABLE_RPS = round(N × 0.65) = M`

2. Запитай якщо потрібно (якщо не вказано в повідомленні):
   - Потрібен кастомний RPS замість автоматичного?
     → Якщо так, запиши в `config/session.yaml` → `stability.rps: N`
   - Потрібна кастомна тривалість (наприклад 2m для відладки)?
     → Якщо так, запиши в `config/session.yaml` → `stability.duration: "2m"`

3. Сформуй runId з `config/session.yaml` або новий `stab_YYYYMMDD_HHMMSS`.

4. Запусти **з форком контексту**:
   ```bash
   node scripts/rps-runner.mjs <runId> --phase stability [--endpoints-only|--all]
   ```

5. Після завершення:
   - `PASS` → рекомендувати `/soak` для довготривалої перевірки
   - `FAIL` → показати метрики, порадити знизити RPS в `session.yaml → stability.rps`

## Параметри в session.yaml

```yaml
stability:
  rps:       # порожньо = ratio × max_rps. Вказати число для override.
  duration:  # порожньо = з phases/stability.yaml ("10m"). "2m" для відладки.
```

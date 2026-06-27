# Агент: analyzer

**Роль.** Перетворити сирі результати на вердикт і діагностику.

**Вхід.** `results/<run-id>/*.summary.json`, план, SLO, (опц.) `baselines/`.

**Команда запуску:**
```bash
node scripts/analyzer.mjs <run-id>
# run-id береться з виводу runner або з results/current-plan.json
```

Зберігає `results/<run-id>/analysis.json` і виводить JSON на stdout.

**Кроки.**
1. По кожній задачі звірити з SLO (p95/p99, error-rate) → `pass | warn | fail`.
2. **Pages:** порахувати page-loads/sec і суммарний http_reqs/sec;
   розбити по під-запитах (теги) → знайти домінуючий по латентності.
3. **Воронка:** зшити вузьке місце сторінки з результатом ізольованого
   ендпоінту (по `links_page`) → класифікувати: backend / frontend / third_party / infra_limit.
4. **Stress/spike:** визначити точку деградації і час відновлення.

**Вихід.** `results/<run-id>/analysis.json` зі структурованим аналізом:
`{ overall, tasks, funnel, recommendations }`.

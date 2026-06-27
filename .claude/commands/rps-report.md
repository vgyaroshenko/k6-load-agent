Побудуй HTML-звіт з вже наявних результатів тесту.

Аргументи: $ARGUMENTS — runId (timestamp, наприклад `20260626120000`). Якщо порожній — візьми останній з `results/`.

## Кроки

1. Визнач runId:
   - Якщо $ARGUMENTS непорожній — використай його.
   - Інакше: `ls -t results/ | head -1` — візьми найновіший.

2. Перевір наявність `results/<runId>/rps-summary.json`. Якщо файл відсутній — зупинись, виведи список наявних runId з `results/`.

3. Якщо `results/<runId>/analysis.json` відсутній — запусти `node scripts/analyzer.mjs <runId>`.

4. Запусти `node reporter/build-report.mjs --run-id <runId>`.

5. Виведи абсолютний шлях до `reports/<runId>/report.html` та короткий підсумок результатів (overall_grade, кількість цілей, MAX_RPS найслабшої).

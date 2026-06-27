/**
 * Analyzer — reads results/<runId>/rps-summary.json, produces analysis.json
 * for the reporter.
 */

import { readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function classifyResult(r) {
  if (!r.max_rps || r.max_rps === 0) return 'critical';
  if (r.max_rps <= 1)  return 'critical';
  if (r.max_rps <= 4)  return 'poor';
  if (r.max_rps <= 16) return 'fair';
  if (r.max_rps <= 32) return 'good';
  return 'excellent';
}

function stressRamp(stressResults) {
  if (!stressResults?.length) return [];
  return stressResults.map(s => ({
    rps:        s.rps,
    p95_ms:     s.metrics?.p95_ms ?? null,
    error_rate: s.metrics?.error_rate ?? null,
    pass:       s.pass,
  }));
}

function findBottleneck(results) {
  const endpoints = results.filter(r => r.level === 'endpoint');
  const pages     = results.filter(r => r.level === 'page');
  const weakest   = [...results].sort((a, b) => (a.max_rps ?? 0) - (b.max_rps ?? 0))[0];
  return {
    weakest_target: weakest?.name ?? null,
    weakest_rps:    weakest?.max_rps ?? null,
    endpoint_avg_max_rps: endpoints.length
      ? Math.round(endpoints.reduce((s, r) => s + (r.max_rps ?? 0), 0) / endpoints.length) : null,
    page_avg_max_rps: pages.length
      ? Math.round(pages.reduce((s, r) => s + (r.max_rps ?? 0), 0) / pages.length) : null,
  };
}

function buildRecommendations(results, slo) {
  const recs = [];
  for (const r of results) {
    const grade      = classifyResult(r);
    const soakFailed = r.soak && !r.soak.passed;
    const peakFailed = r.peak_burst && !r.peak_burst.pass;

    if (grade === 'critical') {
      recs.push({ target: r.name, priority: 'critical',
        text: `"${r.name}": система не витримує навіть 1 RPS в межах SLO. Потрібна термінова оптимізація — перевірте інфраструктуру, кешування, БД-запити.` });
    } else if (grade === 'poor') {
      recs.push({ target: r.name, priority: 'high',
        text: `"${r.name}": MAX_RPS=${r.max_rps} — дуже низький поріг. Розгляньте горизонтальне масштабування або оптимізацію відповіді сервера.` });
    } else if (soakFailed) {
      recs.push({ target: r.name, priority: 'high',
        text: `"${r.name}": соук-тест (1 година) не пройшов навіть після зниження RPS. Ймовірний витік пам'яті або деградація під тривалим навантаженням. Перевірте APM.` });
    } else if (peakFailed) {
      recs.push({ target: r.name, priority: 'medium',
        text: `"${r.name}": пікове навантаження (${r.peak_burst?.rps} RPS) не витримує SLO. Розгляньте burst capacity: auto-scaling або CDN-кешування.` });
    } else if (grade === 'good' || grade === 'excellent') {
      recs.push({ target: r.name, priority: 'info',
        text: `"${r.name}": MAX_RPS=${r.max_rps} — хороша продуктивність. STABLE_RPS=${r.stable_rps} — орієнтир для capacity planning.` });
    }
  }
  return recs;
}

export async function analyze(runId) {
  const summaryPath = resolve(ROOT, `results/${runId}/rps-summary.json`);
  if (!existsSync(summaryPath)) {
    throw new Error(`No rps-summary.json found for runId=${runId}. Run rps-runner first.`);
  }

  const raw = JSON.parse(await readFile(summaryPath, 'utf8'));
  const { results, slo } = raw;

  const analysisItems = results.map(r => ({
    name:        r.name,
    level:       r.level,
    grade:       classifyResult(r),
    max_rps:     r.max_rps,
    stable_rps:  r.stable_rps,
    stress_ramp: stressRamp(r.stress),
    stability: r.stability ? {
      rps:        r.stability.rps,
      p95_ms:     r.stability.metrics?.p95_ms,
      error_rate: r.stability.metrics?.error_rate,
      pass:       r.stability.pass,
    } : null,
    soak: r.soak ? {
      passed:    r.soak.passed,
      attempts:  r.soak.results?.length,
      final_rps: r.soak.results?.at(-1)?.rps,
      final_p95: r.soak.results?.at(-1)?.metrics?.p95_ms,
    } : null,
    peak_burst: r.peak_burst ? {
      rps:        r.peak_burst.rps,
      p95_ms:     r.peak_burst.metrics?.p95_ms,
      error_rate: r.peak_burst.metrics?.error_rate,
      pass:       r.peak_burst.pass,
    } : null,
  }));

  const bottleneck      = findBottleneck(results);
  const recommendations = buildRecommendations(results, slo);

  const analysis = {
    runId,
    generatedAt: new Date().toISOString(),
    slo,
    targets: analysisItems,
    bottleneck,
    recommendations,
    overall_grade: analysisItems.every(i => i.grade === 'excellent') ? 'excellent'
                 : analysisItems.every(i => ['good', 'excellent'].includes(i.grade)) ? 'good'
                 : analysisItems.some(i => i.grade === 'critical') ? 'critical'
                 : 'mixed',
  };

  const outPath = resolve(ROOT, `results/${runId}/analysis.json`);
  await writeFile(outPath, JSON.stringify(analysis, null, 2));
  process.stderr.write(`[analyzer] Analysis written → results/${runId}/analysis.json\n`);
  return analysis;
}

// CLI
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runId = process.argv[2];
  if (!runId) {
    process.stderr.write('Usage: node scripts/analyzer.mjs <runId>\n');
    process.exit(1);
  }
  try {
    const a = await analyze(runId);
    process.stdout.write(JSON.stringify(a, null, 2) + '\n');
  } catch (e) {
    process.stderr.write(`[analyzer] ERROR: ${e.message}\n`);
    process.exit(1);
  }
}

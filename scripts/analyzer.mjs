/**
 * Analyzer — reads results/<runId>/rps-summary.json, produces analysis.json
 * for the reporter.
 */

import { readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { formatDurationUk } from './duration-format.mjs';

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

// pages__combined__rps.js divides TARGET_RPS evenly across one scenario per
// page, so max_rps is already the site-wide total — this count is purely
// informational (e.g. "spread across N pages" in report copy), not a
// multiplier. per_page is the most reliable source since it's keyed by
// actual sub-target name (works for the pages level); endpoints don't emit
// per-page trends, so count stays 1 there.
function subTargetCount(r) {
  const perPage = r.stress?.[0]?.metrics?.per_page;
  return perPage ? Object.keys(perPage).length : 1;
}

function hasVuStarvation(r) {
  return !!(
    r.stress?.some(s => s.vuStarved) ||
    r.stability?.vuStarved ||
    r.soak?.results?.some(a => a.vuStarved) ||
    r.peak_burst?.vuStarved
  );
}

function stressRamp(stressResults) {
  if (!stressResults?.length) return [];
  return stressResults.map(s => ({
    rps:        s.rps,
    p95_ms:     s.metrics?.p95_ms ?? null,
    error_rate: s.metrics?.error_rate ?? null,
    pass:       s.pass,
    vu_starved: !!s.vuStarved,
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

// ── Per-page P95/TTFB matrix across RPS steps ───────────────────────────────
// Reads pg_<name>_duration / pg_<name>_ttfb Trends (emitted by
// script-generator.mjs) from each stress-ramp step to compare page-level
// performance across RPS levels, similar to a manual per-URL breakdown.

function pageVerdict(p95Ms, sloP95Ms) {
  if (p95Ms === null || p95Ms === undefined) return { label: 'Немає даних', severity: 0 };
  const ratio = p95Ms / sloP95Ms;
  if (ratio <= 0.4)  return { label: 'Стабільна, проблем немає', severity: 0 };
  if (ratio <= 1.0)  return { label: 'Працює нормально', severity: 1 };
  if (ratio <= 1.5)  return { label: 'Помірна деградація, не критично', severity: 2 };
  if (ratio <= 2.5)  return { label: 'Стабільно повільна, не масштабується', severity: 3 };
  return { label: 'Критично повільна, головне вузьке місце', severity: 4 };
}

function buildPageMatrix(results, targetPages, slo) {
  const pagesTarget = results.find(r => r.level === 'pages' && r.stress?.length);
  if (!pagesTarget) return null;

  const steps = pagesTarget.stress
    .filter(s => s.metrics?.per_page)
    .map(s => ({ rps: s.rps, per_page: s.metrics.per_page }));
  if (!steps.length) return null;

  const pageNames = new Set();
  steps.forEach(s => Object.keys(s.per_page).forEach(n => pageNames.add(n)));

  const sloP95 = slo?.http_req_duration_p95_ms ?? 3000;
  const pageMeta = new Map((targetPages || []).map(p => [p.name, p]));

  const rows = [...pageNames].map(name => {
    const meta = pageMeta.get(name);
    const per_rps = steps.map(s => ({
      rps: s.rps,
      p95_ms: s.per_page[name]?.duration_p95 ?? null,
      ttfb_p95_ms: s.per_page[name]?.ttfb_p95 ?? null,
    }));
    const worst = per_rps.reduce((a, b) => ((b.p95_ms ?? 0) > (a.p95_ms ?? 0) ? b : a), per_rps[0]);
    const verdict = pageVerdict(worst?.p95_ms, sloP95);
    const ttfbShare = (worst?.p95_ms && worst?.ttfb_p95_ms) ? worst.ttfb_p95_ms / worst.p95_ms : null;
    return {
      name,
      url: meta?.url ?? null,
      type: meta?.description ?? name,
      per_rps,
      worst_rps: worst?.rps ?? null,
      worst_p95_ms: worst?.p95_ms ?? null,
      worst_ttfb_p95_ms: worst?.ttfb_p95_ms ?? null,
      ttfb_share: ttfbShare,
      verdict: verdict.label,
      severity: verdict.severity,
    };
  }).sort((a, b) => b.severity - a.severity || (b.worst_p95_ms ?? 0) - (a.worst_p95_ms ?? 0));

  return { rps_steps: steps.map(s => s.rps), rows };
}

function buildNarrativeSummary(pageMatrix, slo) {
  if (!pageMatrix || !pageMatrix.rows.length) return null;
  const sloP95 = slo?.http_req_duration_p95_ms ?? 3000;
  const rows = pageMatrix.rows;
  const problems = rows.filter(r => r.severity >= 2);
  const healthy  = rows.filter(r => r.severity <= 1);

  const fmtMs = (v) => v === null || v === undefined ? 'н/д' : `${Math.round(v)} мс`;

  let overview;
  if (!problems.length) {
    overview = `Під час навантажувального тестування (${pageMatrix.rps_steps.join(', ')} RPS) всі перевірені сторінки залишились у межах SLO (P95 ≤ ${sloP95} мс) — критичних вузьких місць не виявлено.`;
  } else {
    const top = problems[0];
    const rest = problems.slice(1, 3);
    let s = `Під час навантажувального тестування (${pageMatrix.rps_steps.join(', ')} RPS) встановлено, що сайт працює нестабільно на окремих сторінках, тоді як більша частина URL поводиться нормально. `;
    s += `Головною причиною деградації є сторінка «${top.type}» (${top.url ?? top.name}), де P95 сягає ${fmtMs(top.worst_p95_ms)} при ${top.worst_rps} RPS, що робить її критичним вузьким місцем. `;
    if (rest.length) {
      s += `Також помітну деградацію демонструють: ${rest.map(r => `«${r.type}» (P95 ${fmtMs(r.worst_p95_ms)})`).join(', ')}. `;
    }
    if (healthy.length) {
      s += `Водночас ${healthy.map(r => `«${r.type}»`).join(', ')} працюють стабільно й не створюють додаткового навантаження на бекенд.`;
    }
    overview = s;
  }

  const ttfbHeavy = problems.filter(r => r.ttfb_share !== null && r.ttfb_share >= 0.6);
  let rootCause = null;
  if (ttfbHeavy.length) {
    rootCause = `Аналіз показує, що затримка для проблемних сторінок формується здебільшого на етапі TTFB (${ttfbHeavy.map(r => `«${r.type}»: ${Math.round(r.ttfb_share * 100)}%`).join(', ')}), що вказує на важкі SQL-вибірки, відсутність кешування або неоптимізовану серверну логіку, а не на мережеву передачу даних.`;
  } else if (problems.length) {
    rootCause = `Для проблемних сторінок частка TTFB у загальному часі відповіді помірна — деградація не є суто серверною і може бути пов'язана також із розміром відповіді або мережею.`;
  }

  const ranking = problems.map((r, i) => {
    const rpsBreakdown = r.per_rps.map(p => `${p.rps} RPS → P95 ${fmtMs(p.p95_ms)}${p.ttfb_p95_ms != null ? `, TTFB P95 ${fmtMs(p.ttfb_p95_ms)}` : ''}`).join('; ');
    return `${i + 1}. «${r.type}» (${r.url ?? r.name}) — ${r.verdict}. ${rpsBreakdown}.`;
  });

  let finalNote;
  if (!problems.length) {
    finalNote = `Сервер стабільно обробляє навантаження на всіх перевірених сторінках у заданому діапазоні RPS.`;
  } else if (healthy.length) {
    finalNote = `Проблема має локальний, а не системний характер: ${healthy.map(r => `«${r.type}»`).join(', ')} не деградують під навантаженням, тому оптимізація може бути зосереджена саме на переліченому вище переліку сторінок.`;
  } else {
    finalNote = `Деградація системна: усі ${problems.length} перевірені сторінки вже перевищують SLO на найнижчому протестованому рівні навантаження. Це вказує на спільне вузьке місце (backend, БД або інфраструктура), а не на проблему окремих сторінок.`;
  }

  return { overview, root_cause: rootCause, ranking, final_note: finalNote };
}

function buildRecommendations(results, slo, durations) {
  const recs = [];
  const soakDurationText = formatDurationUk(durations?.soak);
  for (const r of results) {
    const grade      = classifyResult(r);
    const soakFailed = r.soak && !r.soak.skipped && !r.soak.passed;
    const peakFailed = r.peak_burst && !r.peak_burst.skipped && !r.peak_burst.pass;

    if (hasVuStarvation(r)) {
      recs.push({ target: r.name, priority: 'critical',
        text: `"${r.name}": на частині кроків тестовий клієнт не встиг виділити достатньо VU (dropped_iterations > 0), навіть після автоматичного збільшення пулу. Результати цих кроків можуть відображати обмеження тестової машини, а не цілі — не робіть висновків про продуктивність цілі, поки це не усунуто (більше VU/CPU, окремий раннер).` });
    }

    if (grade === 'critical') {
      recs.push({ target: r.name, priority: 'critical',
        text: `"${r.name}": система не витримує навіть 1 RPS в межах SLO. Потрібна термінова оптимізація — перевірте інфраструктуру, кешування, БД-запити.` });
    } else if (grade === 'poor') {
      recs.push({ target: r.name, priority: 'high',
        text: `"${r.name}": MAX_RPS=${r.max_rps} — дуже низький поріг. Розгляньте горизонтальне масштабування або оптимізацію відповіді сервера.` });
    } else if (soakFailed) {
      recs.push({ target: r.name, priority: 'high',
        text: `"${r.name}": соук-тест (${soakDurationText}) не пройшов навіть після зниження RPS. Ймовірний витік пам'яті або деградація під тривалим навантаженням. Перевірте APM.` });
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
  const { results, slo, durations } = raw;

  const analysisItems = results.map(r => {
    const pageCount = subTargetCount(r);
    return {
      name:        r.name,
      level:       r.level,
      grade:       classifyResult(r),
      max_rps:     r.max_rps,
      stable_rps:  r.stable_rps,
      page_count:  pageCount,
      stress_ramp: stressRamp(r.stress),
      stability: r.stability ? {
        rps:        r.stability.rps,
        p95_ms:     r.stability.metrics?.p95_ms,
        error_rate: r.stability.metrics?.error_rate,
        pass:       r.stability.pass,
        vu_starved: !!r.stability.vuStarved,
      } : null,
      soak: r.soak?.skipped ? { skipped: true } : r.soak ? {
        passed:    r.soak.passed,
        attempts:  r.soak.results?.length,
        final_rps: r.soak.results?.at(-1)?.rps,
        final_p95: r.soak.results?.at(-1)?.metrics?.p95_ms,
        vu_starved: !!r.soak.results?.some(a => a.vuStarved),
      } : null,
      peak_burst: r.peak_burst?.skipped ? { skipped: true } : r.peak_burst ? {
        rps:            r.peak_burst.rps,
        p95_ms:         r.peak_burst.metrics?.p95_ms,
        error_rate:     r.peak_burst.metrics?.error_rate,
        pass:           r.peak_burst.pass,
        vu_starved:     !!r.peak_burst.vuStarved,
      } : null,
      any_vu_starved: hasVuStarvation(r),
    };
  });

  const bottleneck      = findBottleneck(results);
  const recommendations = buildRecommendations(results, slo, durations);

  const targetsYamlPath = resolve(ROOT, 'config/targets.yaml');
  const targetsCfg = existsSync(targetsYamlPath)
    ? yaml.load(await readFile(targetsYamlPath, 'utf8'))
    : {};
  const pageMatrix = buildPageMatrix(results, targetsCfg.pages, slo);
  const narrativeSummary = buildNarrativeSummary(pageMatrix, slo);

  const analysis = {
    runId,
    generatedAt: new Date().toISOString(),
    slo,
    durations: durations || null,
    targets: analysisItems,
    bottleneck,
    page_matrix: pageMatrix,
    narrative_summary: narrativeSummary,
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

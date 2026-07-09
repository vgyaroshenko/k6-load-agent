/**
 * Reporter — generates a self-contained, client-facing HTML report
 * from results/<runId>/analysis.json produced by the RPS methodology.
 */

import { readFile, writeFile, mkdir, readdir } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import yaml from 'js-yaml';
import { formatDurationUk } from '../scripts/duration-format.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      args[key] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    }
  }
  return args;
}

async function getLatestRunId() {
  const resultsDir = resolve(ROOT, 'results');
  if (!existsSync(resultsDir)) return null;
  const entries = await readdir(resultsDir);
  const runs = entries.filter(e => /^\d{14,15}$/.test(e)).sort().reverse();
  return runs[0] || null;
}

function getK6Version() {
  try { return execSync('k6 version', { encoding: 'utf8' }).match(/v[\d.]+/)?.[0] || 'unknown'; }
  catch { return 'unknown'; }
}

// Canvas chart element — rendered by inline JS at runtime
function canvasChart(canvasId) {
  return `<canvas id="${canvasId}" height="140" style="display:block;width:100%;height:auto" aria-label="Стрес-тест графік"></canvas>`;
}

// ── Grade helpers ─────────────────────────────────────────────────────────────
const GRADE_LABELS = {
  excellent: { uk: 'Відмінно',   cls: 'grade-excellent' },
  good:      { uk: 'Добре',      cls: 'grade-good'      },
  fair:      { uk: 'Задовільно', cls: 'grade-fair'      },
  poor:      { uk: 'Погано',     cls: 'grade-poor'      },
  critical:  { uk: 'Критично',   cls: 'grade-critical'  },
  mixed:     { uk: 'Змішано',    cls: 'grade-fair'      },
  unknown:   { uk: 'Невідомо',   cls: 'grade-fair'      },
};

function gradeBadge(grade) {
  const g = GRADE_LABELS[grade] || GRADE_LABELS.unknown;
  return `<span class="grade ${g.cls}">${g.uk}</span>`;
}

function passIcon(pass) {
  return pass ? '<span class="ok">✓ Пройшов</span>'
              : '<span class="ng">✗ Не пройшов</span>';
}

function fmt(val, unit = '') {
  if (val === null || val === undefined) return '<span style="color:#9ca3af">—</span>';
  if (unit === 'ms') return `${Math.round(val)}&nbsp;мс`;
  if (unit === '%')  return `${(val * 100).toFixed(2)}%`;
  if (unit === 'rps') return `${val}&nbsp;req/s`;
  return String(val);
}

// ── HTML generation ────────────────────────────────────────────────────────────

function renderTargetSection(t, slo, hasPageMatrix, durations) {
  const stabilityDur = formatDurationUk(durations?.stability);
  const soakDur      = formatDurationUk(durations?.soak);
  const peakDur      = formatDurationUk(durations?.peak_burst);
  const stepDur      = formatDurationUk(durations?.stress_step);
  const cid = `chart-${t.name.replace(/\W/g, '_')}`;
  const chartData = JSON.stringify(t.stress_ramp || []);
  const rampRows = (t.stress_ramp || []).map(s => `
    <tr class="${s.vu_starved ? 'row-warn' : (s.pass ? 'row-pass' : 'row-fail')}">
      <td>${s.rps}</td>
      <td>${fmt(s.p95_ms, 'ms')}</td>
      <td>${fmt(s.error_rate, '%')}</td>
      <td>${s.vu_starved ? '<span style="color:var(--warn);font-weight:700">⚠ недостовірно (VU-STARVED)</span>' : passIcon(s.pass)}</td>
    </tr>`).join('');

  const isPages = t.level === 'pages' || t.level === 'page';
  const levelLabel = isPages ? 'Сторінки (Level A)' : 'API-ендпоінт (Level B)';
  const levelColor = isPages ? '#0557A3' : '#6D28D9';
  const gradeStripColor = { excellent:'#0A7A45', good:'#0557A3', fair:'#B06A00', poor:'#C0392B', critical:'#7B1A1A', mixed:'#5A6E85', unknown:'#5A6E85' }[t.grade] || '#5A6E85';

  return `
<div class="card" id="target-${t.name}">
  <div class="card-head" style="border-left:4px solid ${gradeStripColor}">
    <h2 style="font-size:15px">${t.name}</h2>
    <span style="background:${levelColor}18;color:${levelColor};padding:2px 8px;border-radius:10px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px">${levelLabel}</span>
    ${gradeBadge(t.grade)}
  </div>
  <div class="card-body">

    <div class="kpi-row">
      <div class="kpi" style="border-left-color:${gradeStripColor}">
        <div class="kpi-label">MAX RPS</div>
        <div class="kpi-val" style="color:${t.max_rps > 0 ? 'var(--text)' : 'var(--fail)'}">${t.max_rps ?? '—'}</div>
        <div class="kpi-hint">${t.page_count > 1 ? `«стеля» сайту загалом — розподілено між ${t.page_count} сторінками` : '«стеля» сервера'}</div>
      </div>
      <div class="kpi" style="border-left-color:var(--accent)">
        <div class="kpi-label">STABLE RPS</div>
        <div class="kpi-val">${t.stable_rps ?? '—'}</div>
        <div class="kpi-hint">рекомендований ліміт (сайт загалом)</div>
      </div>
      ${t.stability ? `
      <div class="kpi" style="border-left-color:${t.stability.pass ? 'var(--pass)' : 'var(--fail)'}">
        <div class="kpi-label">Stability P95</div>
        <div class="kpi-val" style="font-size:18px">${fmt(t.stability.p95_ms, 'ms')}</div>
        <div class="kpi-hint">${passIcon(t.stability.pass)}</div>
      </div>` : ''}
      ${t.soak?.skipped ? `
      <div class="kpi" style="border-left-color:var(--muted)">
        <div class="kpi-label">Soak (${soakDur})</div>
        <div class="kpi-val" style="font-size:14px;color:var(--muted)">SKIPPED</div>
        <div class="kpi-hint">--quick режим</div>
      </div>` : t.soak ? `
      <div class="kpi" style="border-left-color:${t.soak.passed ? 'var(--pass)' : 'var(--fail)'}">
        <div class="kpi-label">Soak (${soakDur})</div>
        <div class="kpi-val" style="font-size:20px">${t.soak.passed ? '✓' : '✗'}</div>
        <div class="kpi-hint">${t.soak.attempts} спроб${t.soak.attempts !== 1 ? 'и' : 'а'}</div>
      </div>` : ''}
      ${t.peak_burst?.skipped ? `
      <div class="kpi" style="border-left-color:var(--muted)">
        <div class="kpi-label">Peak P95</div>
        <div class="kpi-val" style="font-size:14px;color:var(--muted)">SKIPPED</div>
        <div class="kpi-hint">--quick режим</div>
      </div>` : t.peak_burst ? `
      <div class="kpi" style="border-left-color:${t.peak_burst.pass ? 'var(--pass)' : 'var(--fail)'}">
        <div class="kpi-label">Peak P95</div>
        <div class="kpi-val" style="font-size:18px">${fmt(t.peak_burst.p95_ms, 'ms')}</div>
        <div class="kpi-hint">при ${t.peak_burst.rps} RPS загалом</div>
      </div>` : ''}
    </div>

    ${isPages && hasPageMatrix ? `
    <div class="explain">
      <strong>MAX RPS і STABLE RPS вище — це сумарне навантаження на весь сайт</strong>, розподілене між ${t.page_count} сторінками (по одному запиту на сторінку за раз, навантаження йде по колу). Яка саме сторінка почала деградувати першою і на якому рівні навантаження — у розділі <a href="#section-page-matrix">«Матриця сторінок»</a> нижче.
    </div>` : ''}

    <div class="chart-wrap">
      <div class="chart-title">Стрес-тест: деградація P95 при зростанні RPS</div>
      <div style="color:var(--muted);font-size:11px;margin-bottom:8px">
        Кожна точка — ${stepDur} при фіксованому RPS.
        <span style="color:var(--pass)">●</span> в межах SLO &nbsp;
        <span style="color:var(--fail)">●</span> перевищення &nbsp;
        <span style="color:var(--warn)">- -</span> ліміт P95 = ${slo.p95_ms} мс
      </div>
      <canvas id="${cid}" height="140" data-steps='${chartData}' data-slo="${slo.p95_ms}" style="display:block;width:100%;height:auto"></canvas>
    </div>

    ${rampRows ? `
    <details style="margin-bottom:16px">
      <summary style="cursor:pointer;font-size:13px;font-weight:600;color:var(--text);padding:6px 0">Детальна таблиця стрес-тесту</summary>
      <div class="tbl-wrap" style="margin-top:8px">
      <table>
        <thead><tr><th>RPS</th><th>P95</th><th>Помилки</th><th>Результат</th></tr></thead>
        <tbody>${rampRows}</tbody>
      </table>
      </div>
    </details>` : ''}

    ${t.stability ? `
    <div class="phase">
      <div class="phase-hd"><div class="phase-num">2</div><div class="phase-name">Stability — ${t.stability.rps} RPS, ${stabilityDur}</div></div>
      <div class="phase-desc">Підтверджуємо стабільну роботу при рекомендованому навантаженні. ${stabilityDur} — мінімум для виявлення нестабільності.</div>
      <div class="phase-metrics">
        <div class="pm-item"><div class="pm-lbl">P95</div><div class="pm-val">${fmt(t.stability.p95_ms, 'ms')}</div></div>
        <div class="pm-item"><div class="pm-lbl">Помилки</div><div class="pm-val">${fmt(t.stability.error_rate, '%')}</div></div>
        <div class="pm-item"><div class="pm-lbl">Результат</div><div class="pm-val">${passIcon(t.stability.pass)}</div></div>
      </div>
    </div>` : ''}

    ${t.soak?.skipped ? `
    <div class="phase">
      <div class="phase-hd"><div class="phase-num">3</div><div class="phase-name">Soak — ${soakDur} витривалості</div></div>
      <div class="phase-desc" style="color:var(--muted)">Пропущено (--quick режим) — витривалість при тривалому навантаженні не перевірялась.</div>
    </div>` : t.soak ? `
    <div class="phase">
      <div class="phase-hd"><div class="phase-num">3</div><div class="phase-name">Soak — ${soakDur} витривалості</div></div>
      <div class="phase-desc">Виявляє витоки пам'яті, накопичення з'єднань, деградацію БД — проблеми, що проявляються лише при тривалому навантаженні.</div>
      <div class="phase-metrics">
        <div class="pm-item"><div class="pm-lbl">Спроби</div><div class="pm-val">${t.soak.attempts}</div></div>
        <div class="pm-item"><div class="pm-lbl">Фін. RPS</div><div class="pm-val">${t.soak.final_rps ?? '—'}</div></div>
        <div class="pm-item"><div class="pm-lbl">Фін. P95</div><div class="pm-val">${fmt(t.soak.final_p95, 'ms')}</div></div>
        <div class="pm-item"><div class="pm-lbl">Результат</div><div class="pm-val">${passIcon(t.soak.passed)}</div></div>
      </div>
    </div>` : ''}

    ${t.peak_burst?.skipped ? `
    <div class="phase">
      <div class="phase-hd"><div class="phase-num">4</div><div class="phase-name">Peak Burst — пікове навантаження</div></div>
      <div class="phase-desc" style="color:var(--muted)">Пропущено (--quick режим) — коротке пікове навантаження не перевірялось.</div>
    </div>` : t.peak_burst ? `
    <div class="phase">
      <div class="phase-hd"><div class="phase-num">4</div><div class="phase-name">Peak Burst — ${t.peak_burst.rps} RPS, ${peakDur}</div></div>
      <div class="phase-desc">Моделювання «чорної п'ятниці». 90% від MAX RPS на ${peakDur} — перевірка здатності витримувати короткі піки.</div>
      <div class="phase-metrics">
        <div class="pm-item"><div class="pm-lbl">P95</div><div class="pm-val">${fmt(t.peak_burst.p95_ms, 'ms')}</div></div>
        <div class="pm-item"><div class="pm-lbl">Помилки</div><div class="pm-val">${fmt(t.peak_burst.error_rate, '%')}</div></div>
        <div class="pm-item"><div class="pm-lbl">Результат</div><div class="pm-val">${passIcon(t.peak_burst.pass)}</div></div>
      </div>
    </div>` : ''}
  </div>
</div>`;
}

const SEVERITY_COLOR = { 0: 'var(--pass)', 1: 'var(--pass)', 2: 'var(--warn)', 3: 'var(--fail)', 4: 'var(--fail)' };

function renderPageMatrix(pageMatrix, slo) {
  if (!pageMatrix || !pageMatrix.rows?.length) return '';

  const steps = pageMatrix.rps_steps;
  const headCols = steps.map(rps => `<th>P95 @ ${rps} RPS</th>`).join('');

  const rows = pageMatrix.rows.map(r => {
    const byRps = new Map(r.per_rps.map(p => [p.rps, p]));
    const cells = steps.map(rps => {
      const p = byRps.get(rps);
      const p95 = p?.p95_ms;
      const cls = p95 == null ? '' : (p95 <= (slo.p95_ms ?? 3000) ? 'row-pass' : 'row-fail');
      return `<td class="${cls}">${fmt(p95, 'ms')}</td>`;
    }).join('');
    const color = SEVERITY_COLOR[r.severity] || 'var(--muted)';
    return `
    <tr>
      <td><code style="font-size:12px">${r.url ?? r.name}</code></td>
      <td>${r.type}</td>
      ${cells}
      <td>${fmt(r.worst_ttfb_p95_ms, 'ms')}</td>
      <td style="color:${color};font-weight:700">${r.verdict}</td>
    </tr>`;
  }).join('');

  return `
<div class="card" id="section-page-matrix">
  <div class="card-head"><h2>Матриця сторінок (P95 по RPS)</h2></div>
  <div class="card-body">
    <div style="font-size:12px;color:var(--muted);margin-bottom:10px">
      Порівняння P95 головного запиту кожної сторінки на різних рівнях RPS (кроки стрес-тесту). Колонка TTFB — час до першого байта відповіді, взятий саме на тому кроці RPS, де загальний P95 цієї сторінки був найгіршим (не завжди це найвищий протестований RPS) — щоб показати, з чого переважно складається найгірший випадок: очікування сервера чи передача даних.
    </div>
    <div class="tbl-wrap">
    <table>
      <thead><tr><th>URL</th><th>Тип сторінки</th>${headCols}<th>TTFB P95 (найгірший)</th><th>Висновок</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
    </div>
  </div>
</div>`;
}

function renderNarrativeSummary(summary) {
  if (!summary) return '';
  const rankingHtml = summary.ranking?.length
    ? `<ol style="margin:10px 0 0 18px;padding:0;line-height:1.9;font-size:13px;color:var(--text)">
        ${summary.ranking.map(line => `<li>${line.replace(/^\d+\.\s*/, '')}</li>`).join('')}
      </ol>` : '';

  return `
<div class="card" id="section-narrative">
  <div class="card-head"><h2>Резюме результатів</h2></div>
  <div class="card-body">
    <p style="font-size:13px;line-height:1.7;color:var(--text)">${summary.overview}</p>
    ${summary.root_cause ? `<div class="explain" style="margin-top:12px">${summary.root_cause}</div>` : ''}
    ${rankingHtml}
    <p style="font-size:13px;line-height:1.7;color:var(--text);margin-top:12px"><strong>Висновок:</strong> ${summary.final_note}</p>
  </div>
</div>`;
}

function renderRecommendations(recs) {
  if (!recs?.length) return '';
  const priorityOrder = { critical: 0, high: 1, medium: 2, info: 3 };
  const sorted = [...recs].sort((a, b) => (priorityOrder[a.priority] ?? 9) - (priorityOrder[b.priority] ?? 9));
  const priorityLabel = { critical: 'КРИТИЧНО', high: 'ВАЖЛИВО', medium: 'РЕКОМЕНДАЦІЯ', info: 'ІНФО' };
  const tagClass = { critical: 'rc', high: 'rh', medium: 'rm', info: 'ri' };
  return sorted.map(r => `
    <div class="rec rec-${r.priority || 'info'}">
      <span class="rec-tag ${tagClass[r.priority] || 'ri'}">${priorityLabel[r.priority] || r.priority}</span>
      <strong>${r.target}</strong> — ${r.text}
    </div>`).join('');
}

function generateHtml(analysis, options = {}) {
  const lang = options.lang || 'uk';
  const k6v  = options.k6Version || 'unknown';
  const slo  = analysis.slo || { p95_ms: 3000, error_rate: 0.01 };
  const grade = analysis.overall_grade || 'unknown';
  const g = GRADE_LABELS[grade] || GRADE_LABELS.unknown;
  const targets = analysis.targets || [];

  const overallMsg = {
    excellent: 'Система відмінно витримує навантаження. Всі цілі пройшли всі фази тестування без перевищення SLO.',
    good:      'Система добре справляється з навантаженням. Більшість цілей пройшли всі фази. Є невеликі зони для покращення.',
    fair:      'Система задовільно справляється з навантаженням, але є проблеми при підвищеному RPS. Рекомендуємо оптимізацію.',
    poor:      'Система погано справляється з навантаженням. Стеля RPS занадто низька для production-трафіку. Потрібна оптимізація.',
    critical:  'Критичні проблеми: система не витримує мінімального навантаження. Необхідне термінове втручання.',
    mixed:     'Результати неоднорідні: одні сторінки/ендпоінти працюють нормально, інші — мають проблеми.',
    unknown:   'Дані аналізу неповні.',
  }[grade] || '';

  const tocLinks = targets.map(t =>
    `<a class="sb-link" href="#target-${t.name}">${t.name}<small>${t.level === 'page' ? 'Сторінка' : 'API'}</small></a>`
  ).join('');

  const hasPageMatrix = !!(analysis.page_matrix?.rows?.length);
  const durations = analysis.durations;
  const targetSections = targets.map(t => renderTargetSection(t, slo, hasPageMatrix, durations)).join('\n');
  const recsHtml = renderRecommendations(analysis.recommendations);
  const narrativeHtml = renderNarrativeSummary(analysis.narrative_summary);
  const pageMatrixHtml = renderPageMatrix(analysis.page_matrix, slo);

  const bottleneck = analysis.bottleneck;
  const bottleneckHtml = bottleneck ? `
<div class="card" id="section-bottleneck">
  <div class="card-head"><h2>Вузьке місце системи</h2></div>
  <div class="card-body">
    <div class="kpi-row">
      <div class="kpi" style="border-left-color:var(--fail)">
        <div class="kpi-label">Найслабша ціль</div>
        <div class="kpi-val" style="font-size:18px;color:var(--fail)">${bottleneck.weakest_target ?? '—'}</div>
        <div class="kpi-hint">MAX RPS = ${bottleneck.weakest_rps ?? '—'}</div>
      </div>
      ${bottleneck.page_avg_max_rps !== null ? `
      <div class="kpi" style="border-left-color:var(--accent)">
        <div class="kpi-label">Середній MAX RPS (сторінки)</div>
        <div class="kpi-val">${bottleneck.page_avg_max_rps}</div>
        <div class="kpi-hint">page-loads/сек</div>
      </div>` : ''}
      ${bottleneck.endpoint_avg_max_rps !== null ? `
      <div class="kpi" style="border-left-color:var(--pass)">
        <div class="kpi-label">Середній MAX RPS (API)</div>
        <div class="kpi-val">${bottleneck.endpoint_avg_max_rps}</div>
        <div class="kpi-hint">req/сек</div>
      </div>` : ''}
    </div>
  </div>
</div>` : '';

  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Звіт навантажувального тестування — ${analysis.runId}</title>
<meta name="description" content="Клієнтський звіт нагрузочного тестування за RPS-методологією (4 фази)">
<style>
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
html{scroll-behavior:smooth}
:root{
  --navy:#0D1B2A;--navy-mid:#1A3A5C;--bg:#F2F5F9;--surface:#FFFFFF;
  --border:#D8E2EE;--text:#1A2640;--muted:#5A6E85;--faint:#E8EEF5;
  --accent:#0557A3;--accent-lt:#EAF2FC;
  --pass:#0A7A45;--pass-bg:#E6F5EE;--fail:#C0392B;--fail-bg:#FCEAEA;
  --warn:#B06A00;--warn-bg:#FEF3E2;--radius:6px;
}
body{font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',system-ui,sans-serif;font-size:14px;color:var(--text);background:var(--bg);line-height:1.6;-webkit-font-smoothing:antialiased}
a{color:var(--accent);text-decoration:none}
strong{font-weight:600}
.hdr{background:var(--navy);border-bottom:3px solid var(--accent);padding:20px 32px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px}
.hdr-title{color:#fff;font-size:17px;font-weight:700;letter-spacing:-.3px;line-height:1.2}
.hdr-sub{color:#7FA5C8;font-size:11px;font-weight:500;text-transform:uppercase;letter-spacing:.8px;margin-top:3px}
.hdr-chip{font-size:11px;color:#7FA5C8;background:rgba(255,255,255,.07);border:1px solid rgba(255,255,255,.12);border-radius:4px;padding:4px 10px;margin-left:8px;font-variant-numeric:tabular-nums;white-space:nowrap}
.verdict{background:var(--surface);border-bottom:1px solid var(--border);padding:16px 32px;display:flex;align-items:center;gap:16px;flex-wrap:wrap}
.verdict-grade{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.7px;padding:3px 10px;border-radius:20px;white-space:nowrap}
.verdict-grade.mixed,.verdict-grade.unknown{background:var(--faint);color:var(--navy-mid)}
.verdict-grade.excellent,.verdict-grade.good{background:var(--pass-bg);color:var(--pass)}
.verdict-grade.fair{background:var(--warn-bg);color:var(--warn)}
.verdict-grade.poor,.verdict-grade.critical{background:var(--fail-bg);color:var(--fail)}
.verdict-desc{font-size:13px;color:var(--muted);flex:1;min-width:200px;line-height:1.55}
.shell{max-width:1160px;margin:24px auto;padding:0 24px;display:flex;gap:20px;align-items:flex-start}
.sidebar{width:180px;flex-shrink:0;position:sticky;top:16px}
.sb-box{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);padding:12px;margin-bottom:14px}
.sb-label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.6px;color:var(--muted);margin-bottom:8px}
.sb-link{display:block;padding:5px 8px;font-size:12px;color:var(--muted);border-radius:4px;line-height:1.3;transition:background .1s,color .1s}
.sb-link:hover{background:var(--faint);color:var(--accent)}
.sb-link small{display:block;font-size:10px;color:#9BAABB;margin-top:1px}
.main{flex:1;min-width:0}
.card{background:var(--surface);border:1px solid var(--border);border-radius:var(--radius);margin-bottom:16px;overflow:hidden}
.card-head{padding:12px 18px;background:var(--faint);border-bottom:1px solid var(--border);display:flex;align-items:center;gap:10px}
.card-head h2{font-size:14px;font-weight:700;color:var(--text)}
.card-body{padding:18px}
.grade{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;padding:2px 8px;border-radius:10px;white-space:nowrap}
.grade-excellent,.grade-good{background:var(--pass-bg);color:var(--pass)}
.grade-fair{background:var(--warn-bg);color:var(--warn)}
.grade-poor,.grade-critical{background:var(--fail-bg);color:var(--fail)}
.kpi-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));gap:10px;margin-bottom:18px}
.kpi{border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;border-left-width:3px}
.kpi-label{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:5px}
.kpi-val{font-size:24px;font-weight:800;line-height:1;font-variant-numeric:tabular-nums;color:var(--text);margin-bottom:3px}
.kpi-hint{font-size:11px;color:var(--muted)}
.phase{border:1px solid var(--border);border-radius:var(--radius);padding:12px 14px;margin-bottom:10px}
.phase-hd{display:flex;align-items:center;gap:8px;margin-bottom:6px}
.phase-num{width:20px;height:20px;border-radius:50%;background:var(--navy);color:#fff;font-size:10px;font-weight:800;display:flex;align-items:center;justify-content:center;flex-shrink:0}
.phase-name{font-size:12px;font-weight:700;color:var(--text)}
.phase-desc{font-size:12px;color:var(--muted);line-height:1.55}
.phase-metrics{margin-top:8px;font-size:12px;font-variant-numeric:tabular-nums;display:flex;gap:14px;flex-wrap:wrap}
.pm-item{display:flex;flex-direction:column;gap:2px}
.pm-lbl{font-size:10px;color:var(--muted);font-weight:600;text-transform:uppercase;letter-spacing:.4px}
.pm-val{font-weight:700;color:var(--text)}
.ok{color:var(--pass);font-weight:700}
.ng{color:var(--fail);font-weight:700}
.chart-wrap{background:var(--faint);border:1px solid var(--border);border-radius:var(--radius);padding:12px;margin-bottom:18px}
.chart-title{font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);margin-bottom:6px}
.tbl-wrap{overflow-x:auto;margin-bottom:16px}
table{width:100%;border-collapse:collapse;min-width:320px}
th{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);padding:7px 10px;border-bottom:2px solid var(--border);background:var(--faint);text-align:left;white-space:nowrap}
td{padding:8px 10px;border-bottom:1px solid var(--faint);font-size:13px;font-variant-numeric:tabular-nums}
.row-pass td{background:#FAFFFE}
.row-fail td{background:#FFFAFA}
.row-warn td{background:var(--warn-bg)}
tr:last-child td{border-bottom:none}
.explain{background:var(--accent-lt);border-left:3px solid var(--accent);border-radius:0 var(--radius) var(--radius) 0;padding:12px 16px;font-size:13px;color:#0D3E78;line-height:1.65;margin-bottom:16px}
.phase-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:16px}
.rec{padding:12px 14px;border-radius:0 var(--radius) var(--radius) 0;border-left:3px solid;margin-bottom:10px;font-size:13px;line-height:1.6}
.rec-critical{border-color:var(--fail);background:var(--fail-bg)}
.rec-high{border-color:var(--warn);background:var(--warn-bg)}
.rec-medium{border-color:var(--accent);background:var(--accent-lt)}
.rec-info{border-color:var(--pass);background:var(--pass-bg)}
.rec-tag{font-size:10px;font-weight:800;text-transform:uppercase;letter-spacing:.5px;margin-right:6px}
.rc{color:var(--fail)}.rh{color:var(--warn)}.rm{color:var(--accent)}.ri{color:var(--pass)}
.footer{text-align:center;font-size:11px;color:var(--muted);padding:20px;border-top:1px solid var(--border);margin-top:8px}
details summary{cursor:pointer;font-size:13px;font-weight:600;color:var(--text);padding:6px 0}
@media(max-width:760px){.shell{flex-direction:column;padding:0 12px}.sidebar{width:100%;position:static}.phase-grid{grid-template-columns:1fr}.hdr{padding:16px 18px}}
@media(prefers-reduced-motion:reduce){*{transition:none!important}}
</style>
</head>
<body>

<header class="hdr">
  <div>
    <div class="hdr-title">Звіт навантажувального тестування</div>
    <div class="hdr-sub">RPS-методологія &middot; 4 фази</div>
  </div>
  <div>
    <span class="hdr-chip">Run&nbsp;ID:&nbsp;${analysis.runId}</span>
    <span class="hdr-chip">k6&nbsp;${k6v}</span>
    <span class="hdr-chip">SLO&nbsp;P95&nbsp;&le;&nbsp;${slo.p95_ms}&thinsp;мс</span>
    <span class="hdr-chip">Помилки&nbsp;&lt;&nbsp;${(slo.error_rate * 100).toFixed(1)}%</span>
  </div>
</header>

<div class="verdict">
  <span class="verdict-grade ${grade}">${g.uk}</span>
  <strong style="font-size:15px">${g.uk} — загальна оцінка системи</strong>
  <div class="verdict-desc">${overallMsg} <span style="font-size:11px;color:#9BAABB">&mdash; ${analysis.generatedAt ? new Date(analysis.generatedAt).toLocaleString('uk-UA') : ''}</span></div>
</div>

<div class="shell">
  <nav class="sidebar">
    <div class="sb-box">
      <div class="sb-label">Зміст</div>
      <a class="sb-link" href="#section-methodology">Методологія</a>
      ${analysis.narrative_summary ? '<a class="sb-link" href="#section-narrative">Резюме результатів</a>' : ''}
      ${analysis.page_matrix ? '<a class="sb-link" href="#section-page-matrix">Матриця сторінок</a>' : ''}
      <a class="sb-link" href="#section-bottleneck">Вузьке місце</a>
    </div>
    <div class="sb-box">
      <div class="sb-label">Цілі</div>
      ${tocLinks}
    </div>
    <div class="sb-box">
      <a class="sb-link" href="#section-recs">Рекомендації</a>
    </div>
  </nav>

  <div class="main">

    <div class="card" id="section-methodology">
      <div class="card-head"><h2>Що і як ми тестували</h2></div>
      <div class="card-body">
        <div class="explain">
          <strong>4-фазне RPS-тестування</strong> знаходить реальну «стелю» продуктивності — не просто перевіряє, чи витримує система одного користувача, а визначає максимально допустиме навантаження та підтверджує стабільність при тривалій роботі.
        </div>
        <div class="phase-grid">
          <div class="phase"><div class="phase-hd"><div class="phase-num">1</div><div class="phase-name">Стрес-тест — знаходимо стелю</div></div><div class="phase-desc">Поступово збільшуємо RPS: 1→2→4→8→12→16… кожні ${formatDurationUk(durations?.stress_step)}. Фіксуємо точку, де P95 перевищує ${slo.p95_ms}&thinsp;мс або помилки перевищують ${(slo.error_rate * 100).toFixed(1)}%. Попередній рівень — <strong>MAX&nbsp;RPS</strong>.</div></div>
          <div class="phase"><div class="phase-hd"><div class="phase-num">2</div><div class="phase-name">Stability — підтверджуємо стабільність</div></div><div class="phase-desc">65% від MAX&nbsp;RPS протягом ${formatDurationUk(durations?.stability)}. Підтверджує стабільну роботу без деградації. Результат — <strong>STABLE&nbsp;RPS</strong>.</div></div>
          <div class="phase"><div class="phase-hd"><div class="phase-num">3</div><div class="phase-name">Soak — витривалість ${formatDurationUk(durations?.soak)}</div></div><div class="phase-desc">Те саме навантаження, але ${formatDurationUk(durations?.soak)}. Виявляє витоки пам'яті, накопичення з'єднань, деградацію бази даних.</div></div>
          <div class="phase"><div class="phase-hd"><div class="phase-num">4</div><div class="phase-name">Peak Burst — пікове навантаження</div></div><div class="phase-desc">90% від MAX&nbsp;RPS протягом ${formatDurationUk(durations?.peak_burst)}. Моделює «чорну п'ятницю» або раптовий наплив трафіку.</div></div>
        </div>
        <div style="font-size:12px;color:var(--muted)"><strong style="color:var(--text)">SLO (Service Level Objective)</strong> — узгоджені ліміти: P95 &le; ${slo.p95_ms}&thinsp;мс, помилки &lt; ${(slo.error_rate * 100).toFixed(1)}%.</div>
      </div>
    </div>

    ${narrativeHtml}

    ${pageMatrixHtml}

    <div id="section-bottleneck">${bottleneckHtml}</div>

    ${targetSections}

    <div class="card" id="section-recs">
      <div class="card-head"><h2>Рекомендації та висновки</h2></div>
      <div class="card-body">
        ${recsHtml || '<p style="color:var(--muted)">Без критичних рекомендацій.</p>'}
        <div style="margin-top:16px;background:var(--faint);border:1px solid var(--border);border-radius:var(--radius);padding:14px 16px;font-size:13px">
          <strong>Що ці результати означають для бізнесу:</strong>
          <ul style="margin-top:8px;padding-left:18px;line-height:2;color:var(--muted)">
            <li><strong style="color:var(--text)">STABLE RPS</strong> — сумарне навантаження на весь сайт для комфортної роботи без деградації. Орієнтир для планування ресурсів.</li>
            <li><strong style="color:var(--text)">MAX RPS</strong> — абсолютна «стеля» сайту загалом. Вище цього — P95 перевищує ${slo.p95_ms}&thinsp;мс або з'являються помилки.</li>
            <li>При маркетингових кампаніях понад STABLE&nbsp;RPS — рекомендуємо масштабування або CDN.</li>
            <li>Яка конкретна сторінка деградує першою — у розділі «Матриця сторінок».</li>
          </ul>
        </div>
      </div>
    </div>

  </div>
</div>

<footer class="footer">
  Звіт сформовано автоматично &mdash; k6 Load Agent &middot; k6 ${k6v} &middot; Run ID: ${analysis.runId}
</footer>

<script>
(function(){
  function drawChart(canvas){
    var steps=JSON.parse(canvas.dataset.steps||'[]');
    var sloP95=parseFloat(canvas.dataset.slo)||3000;
    if(!steps.length)return;
    var dpr=window.devicePixelRatio||1;
    var W=canvas.parentElement.clientWidth-24;
    if(W<200)W=460;
    var H=140;
    canvas.width=W*dpr;canvas.height=H*dpr;
    canvas.style.width=W+'px';canvas.style.height=H+'px';
    var ctx=canvas.getContext('2d');
    ctx.scale(dpr,dpr);
    var PAD={t:16,r:16,b:38,l:56};
    var iW=W-PAD.l-PAD.r,iH=H-PAD.t-PAD.b;
    var maxRps=Math.max.apply(null,steps.map(function(s){return s.rps}));
    var maxP95=Math.max(sloP95*1.3,Math.max.apply(null,steps.map(function(s){return s.p95_ms||0})));
    function xS(r){return PAD.l+(r/maxRps)*iW}
    function yS(m){return PAD.t+iH-(m/maxP95)*iH}
    ctx.strokeStyle='#E0E8F0';ctx.lineWidth=1;
    [0,sloP95/2,sloP95,maxP95].forEach(function(m){var y=yS(m);ctx.beginPath();ctx.moveTo(PAD.l,y);ctx.lineTo(PAD.l+iW,y);ctx.stroke()});
    ctx.fillStyle='#5A6E85';ctx.font='10px -apple-system,system-ui,sans-serif';ctx.textAlign='right';
    [0,sloP95,maxP95].forEach(function(m){ctx.fillText(Math.round(m),PAD.l-6,yS(m)+4)});
    ctx.strokeStyle='#D8E2EE';ctx.lineWidth=1;ctx.beginPath();ctx.moveTo(PAD.l,PAD.t);ctx.lineTo(PAD.l,PAD.t+iH);ctx.lineTo(PAD.l+iW,PAD.t+iH);ctx.stroke();
    var sloY=yS(sloP95);
    ctx.strokeStyle='#B06A00';ctx.lineWidth=1.5;ctx.setLineDash([6,4]);
    ctx.beginPath();ctx.moveTo(PAD.l,sloY);ctx.lineTo(PAD.l+iW,sloY);ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle='#B06A00';ctx.textAlign='right';ctx.font='10px -apple-system,system-ui,sans-serif';
    ctx.fillText('SLO '+sloP95+' мс',PAD.l+iW-2,sloY-4);
    var pts=steps.filter(function(s){return s.p95_ms!==null&&s.p95_ms!==undefined});
    if(pts.length>1){
      var grad=ctx.createLinearGradient(PAD.l,PAD.t,PAD.l+iW,PAD.t);
      grad.addColorStop(0,'rgba(10,122,69,.12)');grad.addColorStop(.6,'rgba(10,122,69,.07)');grad.addColorStop(1,'rgba(192,57,43,.14)');
      ctx.beginPath();ctx.moveTo(xS(pts[0].rps),PAD.t+iH);
      pts.forEach(function(s){ctx.lineTo(xS(s.rps),yS(s.p95_ms))});
      ctx.lineTo(xS(pts[pts.length-1].rps),PAD.t+iH);ctx.closePath();ctx.fillStyle=grad;ctx.fill();
      ctx.strokeStyle='#0557A3';ctx.lineWidth=2;ctx.lineJoin='round';ctx.beginPath();
      pts.forEach(function(s,i){if(i===0)ctx.moveTo(xS(s.rps),yS(s.p95_ms));else ctx.lineTo(xS(s.rps),yS(s.p95_ms))});
      ctx.stroke();
    }
    steps.forEach(function(s){
      var cx=xS(s.rps),cy=s.p95_ms!=null?yS(s.p95_ms):PAD.t+iH;
      if(s.p95_ms!=null){ctx.beginPath();ctx.arc(cx,cy,5,0,Math.PI*2);ctx.fillStyle=s.pass?'#0A7A45':'#C0392B';ctx.fill();ctx.strokeStyle='#fff';ctx.lineWidth=1.5;ctx.stroke()}
      ctx.fillStyle='#5A6E85';ctx.font='10px -apple-system,system-ui,sans-serif';ctx.textAlign='center';ctx.fillText(s.rps,cx,PAD.t+iH+18);
    });
    ctx.fillStyle='#9BAABB';ctx.font='10px -apple-system,system-ui,sans-serif';
    ctx.textAlign='center';ctx.fillText('RPS',PAD.l+iW/2,H-2);
    ctx.save();ctx.translate(11,PAD.t+iH/2);ctx.rotate(-Math.PI/2);ctx.textAlign='center';ctx.fillText('P95, мс',0,0);ctx.restore();
  }
  function initAll(){document.querySelectorAll('canvas[data-steps]').forEach(drawChart)}
  initAll();
  window.addEventListener('resize',initAll,{passive:true});
})();
</script>
</body>
</html>`;
}

export async function buildReport(options = {}) {
  const settingsRaw = await readFile(resolve(ROOT, 'config/settings.yaml'), 'utf8');
  const settings = yaml.load(settingsRaw);

  const lang  = options.lang  || settings.report?.default_language || 'uk';
  const runId = options.runId || await getLatestRunId();

  if (!runId) throw new Error('No run results found. Run tests first.');

  const analysisPath = resolve(ROOT, `results/${runId}/analysis.json`);
  if (!existsSync(analysisPath)) {
    throw new Error(`Analysis not found: results/${runId}/analysis.json. Run analyzer first.`);
  }

  const analysis = JSON.parse(await readFile(analysisPath, 'utf8'));
  const k6Version = getK6Version();

  const html = generateHtml(analysis, { lang, k6Version });

  const outPath = options.out || resolve(ROOT, `reports/${runId}/report.html`);
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, html, 'utf8');

  const relPath = outPath.replace(ROOT + '/', '');
  process.stderr.write(`[reporter] Report: ${relPath}\n`);
  return relPath;
}

// CLI entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = parseArgs(process.argv.slice(2));
  try {
    const path = await buildReport({
      lang:  args.lang,
      runId: args['run-id'],
      out:   args.out,
    });
    process.stdout.write(path + '\n');
  } catch (e) {
    process.stderr.write(`[reporter] ERROR: ${e.message}\n`);
    process.exit(1);
  }
}

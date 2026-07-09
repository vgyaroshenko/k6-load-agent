import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import { htmlReport } from 'https://raw.githubusercontent.com/benc-uk/k6-reporter/main/dist/bundle.js';

/** ===================== Цільові URL ===================== */
const URLS = [
  'https://www.ibuyfireplaces.com/',
  'https://www.ibuyfireplaces.com/category/chimney',
  'https://www.ibuyfireplaces.com/blog',
  'https://www.ibuyfireplaces.com/brands',
  'https://www.ibuyfireplaces.com/brands/buck-wood-stoves',
  'https://www.ibuyfireplaces.com/price-protection',
];
const NAME = 'ibuyfireplaces_com_multi';

/** ===================== Метрики для кожного URL ===================== */
const urlCounters = [];
const urlTrends = [];
for (let i = 0; i < URLS.length; i += 1) {
  urlCounters[i] = new Counter(`req_count_url${i + 1}`);
  urlTrends[i] = new Trend(`req_duration_url${i + 1}`, true);
}

/** ===================== Лестница RPS та автостоп ===================== */
const TIMEUNIT = '1s';
const STAGE_DUR = '10s';
const PRE_ENV = 80;
const MAX_ENV = 300;

// Ступені RPS
const TARGETS = [  4, 6, 8, 10, 12, 14, 16];

// Поріг автостопа p95 (мс)
const P95_LIMIT_MS = 3000;

/** Побудова послідовних сценаріїв (кожен — свій RPS) */
function buildSequentialScenarios() {
  const scenarios = {};
  let offsetSeconds = 0;

  for (const rps of TARGETS) {
    const scName = `rps_${rps}`;
    scenarios[scName] = {
      executor: 'constant-arrival-rate',
      rate: rps,
      timeUnit: TIMEUNIT,
      duration: STAGE_DUR,
      preAllocatedVUs: PRE_ENV,
      maxVUs: MAX_ENV,
      startTime: `${offsetSeconds}s`,
      tags: { name: NAME, rate: `rps_${rps}` },
      gracefulStop: '10s',
    };
    const dur = parseInt(String(STAGE_DUR).replace(/[^\d]/g, ''), 10);
    offsetSeconds += Number.isFinite(dur) ? dur : 30;
  }
  return scenarios;
}

/** Рівномірний вибір URL по ітераціях */
function pickUrlRoundRobin() {
  const idx = Number(__ITER) % URLS.length;
  return { idx, url: URLS[idx], tag: `url${idx + 1}` };
}

/** ===================== Опції тесту ===================== */
export const options = {
  scenarios: buildSequentialScenarios(),
  thresholds: {
    http_req_duration: [
      { threshold: `p(95)<${P95_LIMIT_MS}`, abortOnFail: true, delayAbortEval: '10s' },
    ],
    http_req_failed: ['rate<0.05'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** ===================== Тіло тесту ===================== */
export default function () {
  const stepName = (exec.scenario && exec.scenario.name) ? exec.scenario.name : 'rps_unknown';
  const { idx, url, tag } = pickUrlRoundRobin();

  const res = http.get(url, {
    tags: { name: NAME, rate: stepName, target: tag },
    timeout: '15s',
  });

  // метрики на URL — як у першому скрипті
  urlCounters[idx].add(1);
  urlTrends[idx].add(res.timings.duration);

  check(res, {
    'статус 200 або 304': (r) => r.status === 200 || r.status === 304,
  });
}

/** ===================== Українська локалізація UI ===================== */
const UA_UI = {
  'Test Report': 'Звіт тесту',
  'Detailed Metrics': 'Детальні метрики',
  'Trends & Times': 'Тренди та часи',
  'Rates': 'Частки / рейт',
  'Counters': 'Лічильники',
  'Test Run Details': 'Деталі виконання',
  'Checks & Groups': 'Перевірки та групи',
  'Other Checks': 'Інші перевірки',
  'Check Name': 'Назва перевірки',
  'Passes': 'Успіхів',
  'Fails': 'Провалів',
  '% Pass': '% успіху',
  'Total Requests': 'Усього запитів',
  'Failed Requests': 'Провальні запити',
  'Breached Thresholds': 'Порушення порогів',
  'Failed Checks': 'Неуспішні перевірки',
  'Checks': 'Перевірки',
  'Iterations': 'Ітерації',
  'Virtual Users': 'Віртуальні користувачі',
  'Requests': 'HTTP-запити',
  'Data Received': 'Отримані дані',
  'Data Sent': 'Відправлені дані',
  'Total': 'Всього',
  'Rate': 'Швидкість',
  'Avg': 'Середнє',
  'Min': 'Мін',
  'Med': 'Медіана',
  'Max': 'Макс',
  'Speed': 'Швидкість',
  'Success': 'Успішно',
  'Failed': 'Провалено',
};

const UA_METRICS = {
  http_req_duration: {
    name: 'HTTP час запиту',
    desc: 'Повний час від старту запиту до отримання всієї відповіді.',
  },
  http_req_waiting: {
    name: 'Очікування (TTFB)',
    desc: 'Час до першого байта відповіді від сервера.',
  },
  http_req_receiving: {
    name: 'Отримання відповіді',
    desc: 'Час отримання тіла відповіді після TTFB.',
  },
  http_req_sending: {
    name: 'Відправлення запиту',
    desc: 'Час передачі запиту на сервер.',
  },
  // кастомні метрики на URL
  req_duration_url1: { name: 'Час запиту URL1 (home)', desc: 'Час відповіді сторінки: головна.' },
  req_duration_url2: { name: 'Час запиту URL2 (category/chimney)', desc: 'Час відповіді сторінки: категорія chimney.' },
  req_duration_url3: { name: 'Час запиту URL3 (blog)', desc: 'Час відповіді сторінки: блог.' },
  req_duration_url4: { name: 'Час запиту URL4 (brands)', desc: 'Час відповіді сторінки: бренди.' },
  req_duration_url5: { name: 'Час запиту URL5 (brands/buck-wood-stoves)', desc: 'Час відповіді сторінки: бренд buck-wood-stoves.' },
  req_duration_url6: { name: 'Час запиту URL6 (price-protection)', desc: 'Час відповіді сторінки: price-protection.' },
  req_count_url1: { name: 'Кількість запитів URL1 (home)', desc: 'Звернення до сторінки: головна.' },
  req_count_url2: { name: 'Кількість запитів URL2 (category/chimney)', desc: 'Звернення до сторінки: категорія chimney.' },
  req_count_url3: { name: 'Кількість запитів URL3 (blog)', desc: 'Звернення до сторінки: блог.' },
  req_count_url4: { name: 'Кількість запитів URL4 (brands)', desc: 'Звернення до сторінки: бренди.' },
  req_count_url5: { name: 'Кількість запитів URL5 (brands/buck-wood-stoves)', desc: 'Звернення до сторінки: бренд buck-wood-stoves.' },
  req_count_url6: { name: 'Кількість запитів URL6 (price-protection)', desc: 'Звернення до сторінки: price-protection.' },
};

/** Приховати рядки з таблиць */
const HIDE_METRICS = [
  'dropped_iterations',
  'iteration_duration',
  'http_req_tls_handshaking',
  'http_req_connecting',
  'http_req_blocked',
  'http_req_failed',
];

/** ===================== Хелпери для HTML ===================== */
function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function replaceAll(html, dict) {
  for (const [en, ua] of Object.entries(dict)) {
    html = html.replace(new RegExp(escapeRegExp(en), 'g'), ua);
  }
  return html;
}

function localizeMetricNamesWithDesc(html) {
  for (const [key, { name, desc }] of Object.entries(UA_METRICS)) {
    const re = new RegExp(`<td><b>${escapeRegExp(key)}<\\/b><\\/td>`, 'g');
    html = html.replace(
      re,
      `<td><b>${name}</b><br><small style="color:#6b7280">${desc}</small></td>`
    );
  }
  return html;
}

function stripMetricRows(html, names) {
  for (const name of names) {
    const re = new RegExp(`<tr>\\s*<td><b>${escapeRegExp(name)}<\\/b><\\/td>[\\s\\S]*?<\\/tr>`, 'g');
    html = html.replace(re, '');
  }
  return html;
}

/** Видаляє цілі секції за заголовками <h4> */
function stripSectionsByTitles(html, titles) {
  for (const title of titles) {
    const re = new RegExp(
      `<h4[^>]*>\\s*${escapeRegExp(title)}\\s*<\\/h4>[\\s\\S]*?(?=<h4|<footer|$)`,
      'gi'
    );
    html = html.replace(re, '');
  }
  return html;
}

/** Банер із підсумком check() угорі */
function insertChecksSummary(html, { passes, fails }) {
  const total = (passes || 0) + (fails || 0);
  const passPct = total ? ((passes / total) * 100).toFixed(1) : '0.0';
  const failPct = total ? ((fails / total) * 100).toFixed(1) : '0.0';
  const banner = `
  <div style="
    margin:16px 0 24px 0;
    padding:16px 20px;
    border-radius:12px;
    box-shadow:0 6px 20px rgba(0,0,0,0.08);
    background:linear-gradient(135deg,#eef2ff,#f5f3ff);
    border:1px solid #e5e7eb;">
    <div style="font-size:18px;font-weight:700;margin-bottom:6px;">Підсумок перевірок</div>
    <div style="display:flex;gap:24px;flex-wrap:wrap;">
      <div><b>Успішно:</b> ${passPct}% <small>(${passes || 0})</small></div>
      <div><b>Провалено:</b> ${failPct}% <small>(${fails || 0})</small></div>
      <div><b>Всього перевірок:</b> ${total}</div>
    </div>
  </div>`;
  return html.replace(/<body[^>]*>/i, (m) => `${m}\n${banner}`);
}

/** ===================== Генерація звіту ===================== */
export function handleSummary(data) {
  const base = `k6-findlimit-${NAME}-ua`;

  // 1) Пер-кроковий p95 (для RPS-лестниці)
  const perStep = [];
  for (const [metricName, metric] of Object.entries(data.metrics)) {
    if (!metricName.startsWith('http_req_duration{')) continue;
    if (!metricName.includes('rate:rps_')) continue;
    const m = metricName.match(/rate:rps_(\d+)/);
    const rps = m ? Number(m[1]) : null;
    if (!rps) continue;
    const p95 = metric?.values?.['p(95)'];
    if (p95 !== undefined) perStep.push({ rps, p95 });
  }
  perStep.sort((a, b) => a.rps - b.rps);

  // перший крок з перевищенням
  let breachAt = null;
  for (const row of perStep) {
    if (row.p95 > P95_LIMIT_MS) { breachAt = row; break; }
  }

  // 2) p95 по URL у кожному кроці
  const perStepPerUrl = {};
  for (const [metricName, metric] of Object.entries(data.metrics)) {
    if (!metricName.startsWith('http_req_duration{')) continue;
    if (!metricName.includes('rate:rps_')) continue;
    if (!metricName.includes('target:')) continue;

    const rateMatch = metricName.match(/rate:rps_(\d+)/);
    const urlMatch  = metricName.match(/target:([^,}]+)/);
    if (!rateMatch || !urlMatch) continue;

    const rateKey = `rps_${Number(rateMatch[1])}`;
    const targetKey = urlMatch[1];
    const p95 = metric?.values?.['p(95)'];
    if (p95 === undefined) continue;

    if (!perStepPerUrl[rateKey]) perStepPerUrl[rateKey] = {};
    perStepPerUrl[rateKey][targetKey] = p95;
  }

  // 3) Запити на кроці з зупинкою (і загалом)
  let httpReqsTotal = data.metrics?.http_reqs?.values?.count ?? null;
  const httpReqsPerStep = {};
  const httpReqsPerStepPerUrl = {};
  for (const [metricName, metric] of Object.entries(data.metrics)) {
    if (!metricName.startsWith('http_reqs{')) continue;
    if (!metricName.includes('rate:rps_')) continue;

    const rateMatch = metricName.match(/rate:rps_(\d+)/);
    const rateKey = rateMatch ? `rps_${Number(rateMatch[1])}` : null;
    if (!rateKey) continue;

    const cnt = metric?.values?.count ?? 0;
    httpReqsPerStep[rateKey] = (httpReqsPerStep[rateKey] ?? 0) + cnt;

    const urlMatch = metricName.match(/target:([^,}]+)/);
    if (urlMatch) {
      const targetKey = urlMatch[1];
      if (!httpReqsPerStepPerUrl[rateKey]) httpReqsPerStepPerUrl[rateKey] = {};
      httpReqsPerStepPerUrl[rateKey][targetKey] =
        (httpReqsPerStepPerUrl[rateKey][targetKey] ?? 0) + cnt;
    }
  }

  // 4) Пер-URL консольна зведена (як у першому скрипті)
  const perUrl = URLS.map((u, i) => {
    const cnt = data.metrics[`req_count_url${i + 1}`]?.values?.count ?? 0;
    const p95 = data.metrics[`req_duration_url${i + 1}`]?.values?.['p(95)'];
    return { url: u, count: cnt, p95ms: Number.isFinite(p95) ? Math.round(p95) : null };
  });

  // Текстовий підсумок (у консоль та .txt)
  const lines = [];
  lines.push(`\n=== Пер-кроковий p95 (ліміт ${P95_LIMIT_MS} мс) ===`);
  if (perStep.length === 0) {
    lines.push('Немає розбивки по кроках. Перевір теги сценаріїв (rate:rps_X).');
  } else {
    for (const { rps, p95 } of perStep) {
      lines.push(`RPS ${rps}: p95=${Math.round(p95)} мс  -> ${p95 <= P95_LIMIT_MS ? 'OK' : 'ПОРУШЕНО'}`);
    }
  }

  if (Object.keys(perStepPerUrl).length) {
    lines.push(`\n=== p95 за URL у кожному кроці ===`);
    const rateKeys = Object.keys(perStepPerUrl).sort((a, b) => Number(a.split('_')[1]) - Number(b.split('_')[1]));
    for (const rateKey of rateKeys) {
      lines.push(`- ${rateKey}:`);
      const urlStats = perStepPerUrl[rateKey];
      for (const [targetKey, p95] of Object.entries(urlStats)) {
        const idx = Number(targetKey.replace('url', '')) - 1;
        const realUrl = URLS[idx] || '(невідомий URL)';
        lines.push(`    • ${targetKey} (${realUrl}) -> p95=${Math.round(p95)} мс`);
      }
    }
  }

  if (breachAt) {
    const rateKey = `rps_${breachAt.rps}`;
    const sentOnStop = httpReqsPerStep[rateKey] ?? 0;
    lines.push(`\nПерше порушення порогу на RPS=${breachAt.rps} (p95≈${Math.round(breachAt.p95)} мс).`);
    lines.push(`Запитів на цьому кроці до зупинки: ${sentOnStop}.`);
    if (httpReqsPerStepPerUrl[rateKey]) {
      lines.push('Розбивка за URL на кроці зупинки:');
      for (const [targetKey, cnt] of Object.entries(httpReqsPerStepPerUrl[rateKey])) {
        const idx = Number(targetKey.replace('url', '')) - 1;
        const realUrl = URLS[idx] || '(невідомий URL)';
        lines.push(`  • ${targetKey} (${realUrl}): ${cnt}`);
      }
    }
  } else if (perStep.length) {
    const last = perStep[perStep.length - 1].rps;
    lines.push(`\nПоріг не порушено до RPS=${last}.`);
  }

  if (httpReqsTotal !== null) {
    lines.push(`\nВсього відправлено запитів за тест: ${httpReqsTotal}.`);
  }

  lines.push(`\n=== Запити та p95 за URL (сумарно) ===`);
  for (const row of perUrl) {
    lines.push(`• ${row.url}\n   - запитів: ${row.count}\n   - p95: ${row.p95ms ?? 'н/д'} мс`);
  }
  lines.push('==========================================\n');

  const textSummary = lines.join('\n');
  console.log(textSummary);

  // Локалізуємо/чистимо HTML як у першому скрипті
  const passes = data?.metrics?.checks?.values?.passes || 0;
  const fails  = data?.metrics?.checks?.values?.fails  || 0;

  let html = htmlReport(data);
  html = replaceAll(html, UA_UI);
  html = localizeMetricNamesWithDesc(html);
  html = stripMetricRows(html, HIDE_METRICS);
  // Повністю прибираємо секції "Rates/Частки / рейт" та "Counters/Лічильники"
  html = stripSectionsByTitles(html, ['Rates', 'Частки / рейт', 'Counters', 'Лічильники']);
  html = insertChecksSummary(html, { passes, fails });

  return {
    // Красивий локалізований HTML
    [`${base}.html`]: html,

    // Повний JSON із нашими розрахунками
    [`${base}.json`]: JSON.stringify(
      {
        ...data,
        config: { URLS, TARGETS, P95_LIMIT_MS, STAGE_DUR, PRE_ENV, MAX_ENV },
        perStepP95: perStep,
        perStepPerUrlP95: perStepPerUrl,
        httpReqsTotal,
        httpReqsPerStep,
        httpReqsPerStepPerUrl,
        firstBreachAt: breachAt,
        humanSummary: textSummary,
      },
      null,
      2
    ),

    // Короткий текстовий підсумок
    [`${base}-summary.txt`]: textSummary,
  };
}

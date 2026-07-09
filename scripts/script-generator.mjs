import { writeFile, mkdir } from 'fs/promises';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { spawn } from 'child_process';
import { loadConfigs } from './planner.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

async function validateScript(scriptPath) {
  return new Promise((resolve) => {
    const proc = spawn('k6', ['inspect', scriptPath], { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.on('close', (code) => resolve(code === 0));
    proc.on('error', () => resolve(false));
  });
}

// ── Combined pages script (Level A) ─────────────────────────────────────────
// TARGET_RPS is the TOTAL load across the whole site, split evenly into one
// constant-arrival-rate scenario per page (rate = TARGET_RPS / pageCount).
// Each iteration is ONE plain request to that page's own URL — no
// sub-resource replay, no batching. This mirrors the proven, low-risk
// round-robin approach (one visit at a time, load spread across pages)
// instead of hitting every page's full asset waterfall at the full
// configured RPS simultaneously — the latter multiplies real load by the
// page count and can look like a flood to a target's WAF/rate-limiter.
// Using separate scenarios (rather than an __ITER-based round-robin inside
// one shared function) means each page's share of the rate is delivered by
// k6's own executor scheduling, not by per-VU iteration counters — so it
// doesn't skew toward whichever page happens to load fastest.
function generatePagesCombinedScript(pages, slo) {
  const p95 = slo.http_req_duration_p95_ms ?? 3000;
  const errRate = slo.error_rate_max ?? 0.01;

  const scenarioEntries = pages.map(p => `
    ${p.name}: {
      executor: 'constant-arrival-rate',
      rate: PER_PAGE_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: PRE_VUS,
      maxVUs: MAX_VUS,
      exec: 'run_${p.name}',
    },`).join('');

  // Per-page Trends — used by the report to build a P95/TTFB comparison
  // matrix per page across RPS steps.
  const trendDecls = pages.map(p =>
    `  ${p.name}: { duration: new Trend('pg_${p.name}_duration'), ttfb: new Trend('pg_${p.name}_ttfb') },`
  ).join('\n');

  const execFunctions = pages.map(p => `
export function run_${p.name}() {
  const res = http.get(${JSON.stringify(p.url)}, { tags: { page: '${p.name}' }, timeout: '10s' });
  pageTrends.${p.name}.duration.add(res.timings.duration);
  pageTrends.${p.name}.ttfb.add(res.timings.waiting);
  check(res, { '${p.name}: 2xx/3xx': (r) => r.status >= 200 && r.status < 400 });
}`).join('\n');

  const pageNames = pages.map(p => `'${p.name}'`).join(', ');
  const pageCount = pages.length;

  return `// Auto-generated — DO NOT EDIT
// Pages under test: ${pageNames}
// TARGET_RPS is the TOTAL combined load, split evenly across ${pageCount} pages —
// one plain request per page per iteration (no sub-resources/batching).

import http from 'k6/http';
import { check } from 'k6';
import { Trend } from 'k6/metrics';
import { handleSummary } from '../../src/summary/handleSummary.js';

const pageTrends = {
${trendDecls}
};

const TARGET_RPS  = parseInt(__ENV.TARGET_RPS || '1');
const DURATION    = __ENV.DURATION || '2m';
const PAGE_COUNT  = ${pageCount};
// k6's constant-arrival-rate "rate" must be an integer — at low TARGET_RPS
// (below PAGE_COUNT) an even split would round to 0, so floor at 1/page.
// This means very low ladder steps deliver slightly more total load than
// TARGET_RPS implies (e.g. TARGET_RPS=1 still sends 1 req/s to EACH page);
// that's an accepted granularity tradeoff of dividing a small integer across
// several scenarios, not a bug.
const PER_PAGE_RPS = Math.max(1, Math.round(TARGET_RPS / PAGE_COUNT));
const PRE_VUS     = Math.max(5,  parseInt(__ENV.PREALLOCATED_VUS || String(Math.ceil(TARGET_RPS * 3))));
const MAX_VUS     = Math.max(20, parseInt(__ENV.MAX_VUS           || String(Math.ceil(TARGET_RPS * 10))));

export const options = {
  scenarios: {${scenarioEntries}
  },
  thresholds: {
    http_req_failed:   ['rate<${errRate}'],
    http_req_duration: ['p(95)<${p95}'],
  },
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'count'],
};
${execFunctions}

export { handleSummary };
`;
}

// ── Combined endpoints script (Level B) ─────────────────────────────────────
// All endpoints run as parallel constant-arrival-rate scenarios in one k6 process.
function generateEndpointsCombinedScript(endpoints, slo) {
  const p95 = slo.http_req_duration_p95_ms ?? 3000;
  const errRate = slo.error_rate_max ?? 0.01;

  const scenarioEntries = endpoints.map(ep => `
    ${ep.name}: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: PRE_VUS,
      maxVUs: MAX_VUS,
      exec: 'run_${ep.name}',
    },`).join('');

  const execFunctions = endpoints.map(ep => {
    const method = (ep.method || 'GET').toLowerCase();
    const url = JSON.stringify(ep.url);
    const tag = `{ tags: { endpoint: '${ep.name}', kind: '${ep.kind || 'read'}' }, timeout: '10s' }`;
    const reqLine = (method === 'get' || method === 'head')
      ? `  http.get(${url}, ${tag});`
      : `  http.${method}(${url}, null, ${tag});`;
    return `
export function run_${ep.name}() {
${reqLine}
}`;
  }).join('\n');

  const epNames = endpoints.map(ep => `'${ep.name}'`).join(', ');

  return `// Auto-generated — DO NOT EDIT
// Endpoints under test: ${epNames}
// All endpoints run simultaneously at the same TARGET_RPS.

import http from 'k6/http';
import { handleSummary } from '../../src/summary/handleSummary.js';

const TARGET_RPS = parseInt(__ENV.TARGET_RPS || '1');
const DURATION   = __ENV.DURATION || '2m';
const PRE_VUS    = Math.max(10, parseInt(__ENV.PREALLOCATED_VUS || String(Math.ceil(TARGET_RPS * 5))));
const MAX_VUS    = Math.max(50, parseInt(__ENV.MAX_VUS           || String(Math.ceil(TARGET_RPS * 15))));

export const options = {
  scenarios: {${scenarioEntries}
  },
  thresholds: {
    http_req_failed:   ['rate<${errRate}'],
    http_req_duration: ['p(95)<${p95}'],
  },
  summaryTrendStats: ['p(50)', 'p(95)', 'p(99)', 'count'],
};
${execFunctions}

export { handleSummary };
`;
}

export async function generateRpsScripts() {
  const { targets, settings } = await loadConfigs();
  const slo = {
    http_req_duration_p95_ms: settings.rps_test?.slo_p95_ms ?? targets.slo?.http_req_duration_p95_ms ?? 3000,
    http_req_duration_p99_ms: targets.slo?.http_req_duration_p99_ms ?? 6000,
    error_rate_max: settings.rps_test?.slo_error_rate ?? targets.slo?.error_rate_max ?? 0.01,
  };

  await mkdir(resolve(ROOT, 'src/scenarios'), { recursive: true });

  const generated = [];
  const pages = targets.pages || [];
  const endpoints = targets.endpoints || [];

  // ── Level B: endpoints combined ──────────────────────────────────────────
  if (endpoints.length > 0) {
    const scriptPath = `src/scenarios/endpoints__combined__rps.js`;
    const content = generateEndpointsCombinedScript(endpoints, slo);
    await writeFile(resolve(ROOT, scriptPath), content);
    const valid = await validateScript(resolve(ROOT, scriptPath));
    if (!valid) process.stderr.write(`[script-gen] WARNING: k6 inspect failed for ${scriptPath}\n`);
    else process.stderr.write(`[script-gen] OK: ${scriptPath} (${endpoints.length} endpoints)\n`);
    generated.push({
      name: 'endpoints_combined',
      level: 'endpoints',
      scriptPath,
      targets: endpoints.map(e => e.name),
    });
  }

  // ── Level A: pages combined ──────────────────────────────────────────────
  // No Playwright capture dependency — each page is a single plain request,
  // its own URL from targets.yaml, RPS divided across all pages.
  if (pages.length > 0) {
    const scriptPath = `src/scenarios/pages__combined__rps.js`;
    const content = generatePagesCombinedScript(pages, slo);
    await writeFile(resolve(ROOT, scriptPath), content);
    const valid = await validateScript(resolve(ROOT, scriptPath));
    if (!valid) process.stderr.write(`[script-gen] WARNING: k6 inspect failed for ${scriptPath}\n`);
    else process.stderr.write(`[script-gen] OK: ${scriptPath} (${pages.length} pages, RPS divided evenly)\n`);
    generated.push({
      name: 'pages_combined',
      level: 'pages',
      scriptPath,
      targets: pages.map(p => p.name),
    });
  }

  await writeFile(
    resolve(ROOT, 'src/scenarios/manifest.json'),
    JSON.stringify({ generatedAt: new Date().toISOString(), scripts: generated }, null, 2)
  );

  process.stderr.write(`[script-gen] Generated ${generated.length} combined scripts\n`);
  return generated;
}

// CLI
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    await generateRpsScripts();
  } catch (e) {
    process.stderr.write(`[script-gen] ERROR: ${e.message}\n`);
    process.exit(1);
  }
}

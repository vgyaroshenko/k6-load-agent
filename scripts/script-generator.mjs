import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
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
// All pages run as parallel constant-arrival-rate scenarios in one k6 process.
// At TARGET_RPS=N each page gets N iterations/sec simultaneously.
function generatePagesCombinedScript(pages, bundles, slo) {
  const p95 = slo.http_req_duration_p95_ms ?? 3000;
  const errRate = slo.error_rate_max ?? 0.01;

  const scenarioEntries = pages.map(p => {
    const subCount = bundles[p.name]?.requests?.length ?? 0;
    return `
    ${p.name}: {
      executor: 'constant-arrival-rate',
      rate: TARGET_RPS,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: PRE_VUS,
      maxVUs: MAX_VUS,
      exec: 'run_${p.name}',
      // Note: each iteration = ${subCount} HTTP sub-requests to server
    },`;
  }).join('');

  const execFunctions = pages.map(p => {
    const reqs = (bundles[p.name]?.requests || []).map((req, i) => {
      const method = req.method.toUpperCase();
      const url = JSON.stringify(req.url);
      const tag = `{ tags: { page: '${p.name}', r: '${i}' }, timeout: '10s' }`;
      if (method === 'GET' || method === 'HEAD') {
        return `    http.get(${url}, ${tag});`;
      }
      const body = req.body ? JSON.stringify(req.body) : 'null';
      return `    http.${method.toLowerCase()}(${url}, ${body}, ${tag});`;
    });
    const subCount = reqs.length;
    return `
// ${p.name} — ${subCount} sub-requests per iteration
export function run_${p.name}() {
  group('${p.name}', () => {
${reqs.join('\n')}
  });
}`;
  }).join('\n');

  const pageNames = pages.map(p => `'${p.name}'`).join(', ');

  return `// Auto-generated — DO NOT EDIT
// Pages under test: ${pageNames}
// All pages run simultaneously at the same TARGET_RPS.

import http from 'k6/http';
import { group } from 'k6';
import { handleSummary } from '../../src/summary/handleSummary.js';

const TARGET_RPS = parseInt(__ENV.TARGET_RPS || '1');
const DURATION   = __ENV.DURATION || '2m';
const PRE_VUS    = Math.max(5,  parseInt(__ENV.PREALLOCATED_VUS || String(Math.ceil(TARGET_RPS * 3))));
const MAX_VUS    = Math.max(20, parseInt(__ENV.MAX_VUS           || String(Math.ceil(TARGET_RPS * 10))));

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
  if (pages.length > 0) {
    const bundles = {};
    for (const page of pages) {
      const bundlePath = resolve(ROOT, `src/captures/${page.name}.bundle.json`);
      if (existsSync(bundlePath)) {
        bundles[page.name] = JSON.parse(await readFile(bundlePath, 'utf8'));
      } else {
        process.stderr.write(`[script-gen] WARNING: no bundle for "${page.name}" — run capturer first\n`);
        bundles[page.name] = { requests: [] };
      }
    }

    const scriptPath = `src/scenarios/pages__combined__rps.js`;
    const content = generatePagesCombinedScript(pages, bundles, slo);
    await writeFile(resolve(ROOT, scriptPath), content);
    const valid = await validateScript(resolve(ROOT, scriptPath));
    if (!valid) process.stderr.write(`[script-gen] WARNING: k6 inspect failed for ${scriptPath}\n`);
    else {
      const totalReqs = pages.reduce((s, p) => s + (bundles[p.name]?.requests?.length ?? 0), 0);
      process.stderr.write(`[script-gen] OK: ${scriptPath} (${pages.length} pages, ${totalReqs} total sub-requests)\n`);
    }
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

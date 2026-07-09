/**
 * RPS Runner — 4-phase load test orchestrator
 *
 * Phase 1 (Stress):    ramp RPS until SLO fails → MAX_RPS → writes to session.yaml
 * Phase 2 (Stability): 65% × MAX_RPS for 10 min
 * Phase 3 (Soak):      STABLE_RPS for 1h (retry with 80% on fail, max 3×)
 * Phase 4 (Peak):      90% × MAX_RPS for 5 min
 *
 * Auto-continues between phases.
 * Human-gate only if: RPS=1 fails OR any URL returns non-2xx on first probe.
 *
 * CLI flags:
 *   --quick            1m steps, 5m stability, skip soak+peak
 *   --endpoints-only   test only API endpoints
 *   --all              test pages + endpoints
 *   --phase <name>     run only one phase: stress|stability|soak|peak
 *   <runId>            optional run ID (defaults to timestamp)
 */

import { spawn } from 'child_process';
import { readFile, mkdir, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import * as readline from 'readline';
import { loadConfigs, writeSession } from './planner.mjs';
import { generateRpsScripts } from './script-generator.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

// ── helpers ──────────────────────────────────────────────────────────────────

function log(msg) {
  const ts = new Date().toISOString().replace('T', ' ').slice(0, 19);
  process.stdout.write(`[${ts}] ${msg}\n`);
}

function durationToSeconds(dur) {
  const m = String(dur).match(/^(\d+)(s|m|h)$/);
  if (!m) return 120;
  const n = parseInt(m[1]);
  if (m[2] === 's') return n;
  if (m[2] === 'm') return n * 60;
  if (m[2] === 'h') return n * 3600;
  return 120;
}

async function ask(question) {
  if (!process.stdin.isTTY) {
    log(`[non-interactive] ${question.trim()} → auto-skip (no TTY)`);
    return 'no';
  }
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise((res) => {
    rl.question(question, (answer) => { rl.close(); res(answer.trim()); });
  });
}

/**
 * Run k6 with a given script, RPS, and duration.
 * Returns { exitCode, summaryPath, metrics }
 */
async function runK6(scriptPath, { rps, duration, summaryPath, runLabel, preVus, maxVus }) {
  const args = [
    'run',
    '--summary-export', summaryPath,
    '--env', `TARGET_RPS=${rps}`,
    '--env', `DURATION=${duration}`,
    '--env', `PREALLOCATED_VUS=${preVus}`,
    '--env', `MAX_VUS=${maxVus}`,
    '--env', `SUMMARY_PATH=${summaryPath}`,
    scriptPath,
  ];

  log(`▶ k6 run [${runLabel}] RPS=${rps} dur=${duration} preVUs=${preVus} maxVUs=${maxVus}`);

  const timeoutSec = durationToSeconds(duration) + 120;
  return new Promise((resolve) => {
    const proc = spawn('k6', args, {
      stdio: ['ignore', 'inherit', 'inherit'],
      timeout: timeoutSec * 1000,
    });
    proc.on('error', (err) => {
      log(`k6 spawn error: ${err.message}`);
      resolve({ exitCode: -1, summaryPath, metrics: null });
    });
    proc.on('close', async (code) => {
      const metrics = await readSummaryMetrics(summaryPath);
      resolve({ exitCode: code, summaryPath, metrics });
    });
  });
}

// Sizes preAllocatedVUs/maxVUs for a given RPS, runs k6, and — if k6 dropped
// iterations (couldn't allocate a VU fast enough to keep the arrival rate,
// e.g. because iterations are heavy multi-request page replays, not one
// lightweight call) — retries once with the VU ceiling boosted well past the
// static formula. Without this, a client-side VU shortage can silently
// masquerade as a target-side SLO failure. If iterations are STILL dropped
// after the boost, `vuStarved` is set so callers can flag the result as
// inconclusive rather than a trustworthy PASS/FAIL.
async function runK6Scaled(scriptPath, { rps, duration, summaryPath, runLabel, settings }) {
  const preVus = Math.min(settings.max_vus, Math.max(10, rps * settings.vus_per_rps));
  const maxVus = Math.min(settings.max_vus, Math.max(50, rps * settings.vus_per_rps * 3));

  let result = await runK6(scriptPath, { rps, duration, summaryPath, runLabel, preVus, maxVus });
  let dropped = result.metrics?.dropped_iterations ?? 0;

  if (dropped > 0 && maxVus < settings.max_vus) {
    const boostedMaxVus = Math.min(settings.max_vus, maxVus * 4);
    const boostedPreVus = Math.min(settings.max_vus, preVus * 4);
    log(`   ⚠ ${dropped} ітерацій дропнуто (VU-пул ${maxVus} замалий для ваги цієї ітерації) — повтор із maxVUs=${boostedMaxVus}`);
    const retrySummaryPath = summaryPath.replace(/\.json$/, '__vuboost.json');
    result = await runK6(scriptPath, { rps, duration, summaryPath: retrySummaryPath, runLabel: `${runLabel}_vuboost`, preVus: boostedPreVus, maxVus: boostedMaxVus });
    result.retried = true;
    dropped = result.metrics?.dropped_iterations ?? 0;
  }

  result.vuStarved = dropped > 0;
  if (result.vuStarved) {
    log(`   ⚠ Навіть після збільшення VU лишилось ${dropped} дропнутих ітерацій — результат для RPS=${rps} може відображати обмеження тестового клієнта, а не реальну поведінку цілі.`);
  }
  return result;
}

// Per-page Trends are emitted by script-generator.mjs as `pg_<name>_duration`
// / `pg_<name>_ttfb`. Scanning for the naming pattern means this works for
// any page list without the runner needing to know the target names.
function extractPerPageMetrics(rawMetrics) {
  const perPage = {};
  for (const key of Object.keys(rawMetrics || {})) {
    const durMatch = key.match(/^pg_(.+)_duration$/);
    const ttfbMatch = key.match(/^pg_(.+)_ttfb$/);
    if (durMatch) {
      const name = durMatch[1];
      const v = rawMetrics[key]?.values ?? rawMetrics[key];
      perPage[name] = perPage[name] || {};
      perPage[name].duration_p95 = v?.['p(95)'] ?? null;
    } else if (ttfbMatch) {
      const name = ttfbMatch[1];
      const v = rawMetrics[key]?.values ?? rawMetrics[key];
      perPage[name] = perPage[name] || {};
      perPage[name].ttfb_p95 = v?.['p(95)'] ?? null;
    }
  }
  return Object.keys(perPage).length ? perPage : null;
}

async function readSummaryMetrics(summaryPath) {
  if (!existsSync(summaryPath)) return null;
  try {
    const raw = JSON.parse(await readFile(summaryPath, 'utf8'));
    const getVal = (key, stat) => {
      const m = raw.metrics?.[key] ?? raw[key];
      if (!m) return null;
      const v = m.values ?? m;
      if (stat === 'p95') return v['p(95)'] ?? null;
      if (stat === 'p99') return v['p(99)'] ?? null;
      if (stat === 'rate') return v.rate ?? v.value ?? null;
      if (stat === 'count') return v.count ?? null;
      return null;
    };
    return {
      p95_ms:      getVal('http_req_duration', 'p95'),
      p99_ms:      getVal('http_req_duration', 'p99'),
      error_rate:  getVal('http_req_failed',   'rate'),
      iter_count:  raw.metrics?.iterations?.values?.count ?? raw.iterations?.count ?? null,
      rps_actual:  raw.metrics?.http_reqs?.values?.rate   ?? raw.http_reqs?.rate   ?? null,
      per_page:    extractPerPageMetrics(raw.metrics),
      dropped_iterations: getVal('dropped_iterations', 'count') ?? 0,
    };
  } catch {
    return null;
  }
}

// Aggregate http_req_duration blends the slow main-document request with
// dozens of fast static sub-requests (CSS/JS/images) per page iteration —
// a page can look fine in aggregate while its actual document response is
// already near-timeout. Gate on the worst per-page main-document P95 too,
// so a page that's really broken can't slip through a diluted average.
function pagesSlo(metrics, settings) {
  if (!metrics?.per_page) return { ok: true, worst: null };
  let worst = null;
  for (const [name, p] of Object.entries(metrics.per_page)) {
    if (p.duration_p95 == null) continue;
    if (!worst || p.duration_p95 > worst.duration_p95) worst = { name, duration_p95: p.duration_p95 };
  }
  const ok = !worst || worst.duration_p95 <= settings.slo_p95_ms;
  return { ok, worst };
}

function sloPass(metrics, settings) {
  if (!metrics) return false;
  const p95ok = metrics.p95_ms    === null || metrics.p95_ms    <= settings.slo_p95_ms;
  const errOk = metrics.error_rate === null || metrics.error_rate <= settings.slo_error_rate;
  const pagesOk = pagesSlo(metrics, settings).ok;
  return p95ok && errOk && pagesOk;
}

function pageNote(metrics, settings) {
  const { ok, worst } = pagesSlo(metrics, settings);
  if (ok || !worst) return '';
  return ` — найповільніша сторінка «${worst.name}» p95=${Math.round(worst.duration_p95)}ms`;
}

function formatMetrics(metrics) {
  if (!metrics) return '(no metrics)';
  const p95 = metrics.p95_ms    !== null ? `${Math.round(metrics.p95_ms)}ms`            : 'n/a';
  const err = metrics.error_rate !== null ? `${(metrics.error_rate * 100).toFixed(2)}%` : 'n/a';
  const rps = metrics.rps_actual !== null ? `${metrics.rps_actual.toFixed(1)} req/s`    : 'n/a';
  return `p95=${p95}  err=${err}  actual=${rps}`;
}

async function probeUrl(url) {
  const { exec } = (await import('child_process'));
  return new Promise((resolve) => {
    const cmd = `curl -s -o /dev/null -w "%{http_code}" --max-time 10 '${url}'`;
    exec(cmd, (err, stdout) => {
      if (err) return resolve({ ok: false, code: null });
      const code = parseInt(stdout.trim());
      resolve({ ok: code >= 200 && code < 300, code });
    });
  });
}

// ── Phase runner ─────────────────────────────────────────────────────────────

async function runPhase(scriptInfo, runId, configs, { quick = false, phaseOnly = null } = {}) {
  const { name, level, scriptPath, targets: scriptTargets = [] } = scriptInfo;
  const settings = configs.settings.rps_test;
  const session  = configs.session;
  const allTargetDefs = [...(configs.targets.pages || []), ...(configs.targets.endpoints || [])];

  const resultsDir = resolve(ROOT, `results/${runId}/${name}`);
  await mkdir(resultsDir, { recursive: true });

  const phaseResults = {
    name, level, scriptPath,
    stress: [],
    max_rps: null,
    stable_rps: null,
    stability: null,
    soak: null,
    peak_burst: null,
  };

  // ── URL probe ────────────────────────────────────────────────────────────
  const probeTargets = scriptTargets.length > 0
    ? allTargetDefs.filter(t => scriptTargets.includes(t.name))
    : allTargetDefs.filter(t => t.name === name);

  for (const t of probeTargets) {
    log(`⬡ Probe ${t.url} …`);
    const { ok, code } = await probeUrl(t.url);
    if (!ok) {
      const ans = await ask(
        `\n⚠  "${t.name}" responded with HTTP ${code ?? 'error'} (expected 2xx).\n` +
        `   Continue anyway? (yes/no): `
      );
      if (!ans.toLowerCase().startsWith('y')) {
        log(`Skipping "${name}" — user aborted on probe failure.`);
        return phaseResults;
      }
    } else {
      log(`   → HTTP ${code} OK`);
    }
  }

  // ── Determine MAX_RPS ─────────────────────────────────────────────────────
  // Used by all phases except when running --phase stress standalone.
  // When running stability/soak/peak directly, max_rps comes from session.yaml.
  const sessionMaxRps = session.stress?.max_rps ? parseInt(session.stress.max_rps) : null;

  // ── Phase 1: Stress ───────────────────────────────────────────────────────
  const runStress = !phaseOnly || phaseOnly === 'stress';

  if (runStress) {
    const steps = settings.stress_steps;
    const perTargetStart = probeTargets.map(t => t.stress_start_rps).filter(v => v != null);
    const startRps = perTargetStart.length > 0
      ? Math.min(...perTargetStart)
      : (settings.stress_start_rps ?? steps[0]);
    const startIdx = steps.findIndex(s => s >= startRps);
    const safeStartIdx = startIdx < 0 ? 0 : startIdx;

    log(`\n══ Phase 1 [Stress] — ${name} ══`);
    log(`   Steps: ${steps.join(' → ')} RPS  (starting from ${steps[safeStartIdx]})`);

    let maxRps = null;

    async function runStep(rps) {
      const summaryPath = resolve(resultsDir, `stress_rps${rps}.json`);
      const { exitCode, metrics, vuStarved } = await runK6Scaled(
        resolve(ROOT, scriptPath),
        { rps, duration: settings.step_duration, summaryPath, runLabel: `${name}_stress_rps${rps}`, settings }
      );
      const pass = sloPass(metrics, settings);
      const starvedNote = vuStarved ? ' ⚠ VU-STARVED (недостовірно)' : '';
      log(`${pass ? '✓' : '✗'} RPS=${rps} — ${formatMetrics(metrics)}${pageNote(metrics, settings)} — exit=${exitCode} — ${pass ? 'PASS' : 'FAIL'}${starvedNote}`);
      phaseResults.stress.push({ rps, metrics, pass, exitCode, vuStarved });
      return pass;
    }

    // Once the ladder brackets MAX_RPS between a confirmed PASS and the
    // nearest confirmed FAIL, narrow that gap with a short bisection instead
    // of just snapping to whichever stress_steps rung happened to be tested —
    // see config/phases/stress.yaml (refine).
    async function refineBracket(passRps, failRps) {
      if (!settings.stress_refine || failRps - passRps <= 1) return passRps;
      let lo = passRps, hi = failRps, iterations = 0;
      const MAX_ITER = 8; // safety bound — real ladders never need more than ~5
      while (hi - lo > 1 && iterations < MAX_ITER) {
        const mid = lo + Math.round((hi - lo) / 2);
        if (mid === lo || mid === hi) break;
        log(`   ↳ Уточнення межі: ${lo} (PASS) < MAX_RPS < ${hi} (FAIL) → пробуємо RPS=${mid}`);
        const pass = await runStep(mid);
        if (pass) lo = mid; else hi = mid;
        iterations += 1;
      }
      if (lo !== passRps) log(`   ↳ Уточнено: MAX_RPS = ${lo} (сходинка дала лише ${passRps}, межа — ${failRps})`);
      return lo;
    }

    const startPass = await runStep(steps[safeStartIdx]);

    if (startPass) {
      maxRps = steps[safeStartIdx];
      let failRps = null;
      for (const rps of steps.slice(safeStartIdx + 1)) {
        const pass = await runStep(rps);
        if (pass) { maxRps = rps; } else { failRps = rps; log(`\n   SLO crossed at RPS=${rps}. MAX_RPS = ${maxRps}`); break; }
      }
      if (failRps !== null) {
        maxRps = await refineBracket(maxRps, failRps);
      }
    } else {
      log(`   Start RPS=${steps[safeStartIdx]} already fails — stepping down to find MAX_RPS`);
      if (safeStartIdx === 0) {
        const rps = steps[0];
        const lastMetrics = phaseResults.stress[phaseResults.stress.length - 1]?.metrics;
        const ans = await ask(
          `\n⛔ RPS=${rps} already fails SLO for "${name}".\n` +
          `   P95=${lastMetrics?.p95_ms ?? 'n/a'}ms (SLO: ${settings.slo_p95_ms}ms)\n` +
          `   err=${((lastMetrics?.error_rate ?? 0) * 100).toFixed(2)}% (SLO: ${(settings.slo_error_rate * 100).toFixed(2)}%)\n` +
          `   Continue anyway? (yes/no): `
        );
        if (!ans.toLowerCase().startsWith('y')) {
          log(`Aborting "${name}".`);
          phaseResults.max_rps = 0;
          return phaseResults;
        }
      } else {
        let failRps = steps[safeStartIdx];
        for (let i = safeStartIdx - 1; i >= 0; i--) {
          const pass = await runStep(steps[i]);
          if (pass) { maxRps = steps[i]; break; }
          failRps = steps[i];
        }
        if (maxRps !== null) {
          maxRps = await refineBracket(maxRps, failRps);
        }
      }
      if (maxRps === null) {
        log(`   System cannot handle any configured RPS within SLO. MAX_RPS = 0`);
        maxRps = 0;
      }
    }

    // Only reached from the step-up path when every configured step passed (ceiling not reached).
    if (maxRps === null) {
      log(`   All steps passed! MAX_RPS = ${steps[steps.length - 1]} (ceiling not reached)`);
      maxRps = steps[steps.length - 1];
    }

    phaseResults.max_rps = maxRps;

    // Persist max_rps to session.yaml so later phases can use it standalone
    if (maxRps > 0) {
      await writeSession({ stress: { max_rps: maxRps } });
      log(`   ✎ session.yaml ← max_rps: ${maxRps}`);
    }

    if (!maxRps) {
      log(`   Cannot continue — MAX_RPS=0. Skipping phases 2-4 for "${name}".`);
      return phaseResults;
    }

    if (phaseOnly === 'stress') return phaseResults;
  }

  // Resolve max_rps for subsequent phases
  const maxRps = phaseResults.max_rps || sessionMaxRps;
  if (!maxRps && (phaseOnly === 'stability' || phaseOnly === 'soak' || phaseOnly === 'peak')) {
    log(`⚠  session.yaml does not have stress.max_rps — run /stress first or set it manually.`);
    return phaseResults;
  }

  // ── Phase 2: Stability ────────────────────────────────────────────────────
  const runStability = !phaseOnly || phaseOnly === 'stability';

  if (runStability) {
    // Session RPS override → explicit RPS from user, otherwise ratio calculation
    const sessionRps = session.stability?.rps ? parseInt(session.stability.rps) : null;
    const stableRps  = sessionRps ?? Math.max(1, Math.round(maxRps * settings.stability_ratio));
    phaseResults.stable_rps = stableRps;

    log(`\n══ Phase 2 [Stability] — ${name} ══`);
    if (sessionRps) log(`   STABLE_RPS = ${stableRps} (from session.yaml)`);
    else            log(`   STABLE_RPS = round(${maxRps} × ${settings.stability_ratio}) = ${stableRps}`);
    log(`   Duration: ${settings.stability_duration}`);

    const stabilityPath = resolve(resultsDir, 'stability.json');
    const { exitCode: stabExit, metrics: stabMetrics, vuStarved: stabStarved } = await runK6Scaled(
      resolve(ROOT, scriptPath),
      { rps: stableRps, duration: settings.stability_duration, summaryPath: stabilityPath, runLabel: `${name}_stability`, settings }
    );
    const stabPass = sloPass(stabMetrics, settings);
    log(`${stabPass ? '✓' : '✗'} Stability: ${formatMetrics(stabMetrics)}${pageNote(stabMetrics, settings)} — exit=${stabExit}${stabStarved ? ' ⚠ VU-STARVED (недостовірно)' : ''}`);
    phaseResults.stability = { rps: stableRps, metrics: stabMetrics, pass: stabPass, exitCode: stabExit, vuStarved: stabStarved };

    if (phaseOnly === 'stability') return phaseResults;
  }

  // ── Phase 3: Soak ─────────────────────────────────────────────────────────
  const runSoak = !phaseOnly || phaseOnly === 'soak';

  if (quick && runSoak && !phaseOnly) {
    log(`\n── Phase 3 [Soak] — SKIPPED (--quick mode) ──`);
    phaseResults.soak = { skipped: true };
  } else if (runSoak) {
    const sessionRps = session.soak?.rps ? parseInt(session.soak.rps) : null;
    const soakBaseRps = sessionRps
      ?? phaseResults.stable_rps
      ?? (session.stability?.rps ? parseInt(session.stability.rps) : null)
      ?? Math.max(1, Math.round((maxRps || 1) * settings.stability_ratio));

    log(`\n══ Phase 3 [Soak] — ${name} ══`);
    log(`   SOAK_RPS = ${soakBaseRps}  Duration: ${settings.soak_duration}`);

    let soakRps = soakBaseRps;
    let soakPassed = false;
    const soakResults = [];

    for (let attempt = 1; attempt <= settings.soak_max_retries; attempt++) {
      log(`   Soak attempt ${attempt}/${settings.soak_max_retries} at RPS=${soakRps}`);
      const soakPath = resolve(resultsDir, `soak_attempt${attempt}.json`);
      const { exitCode: soakExit, metrics: soakMetrics, vuStarved: soakStarved } = await runK6Scaled(
        resolve(ROOT, scriptPath),
        { rps: soakRps, duration: settings.soak_duration, summaryPath: soakPath, runLabel: `${name}_soak_${attempt}`, settings }
      );
      const soakPass = sloPass(soakMetrics, settings);
      log(`${soakPass ? '✓' : '✗'} Soak attempt ${attempt}: ${formatMetrics(soakMetrics)}${pageNote(soakMetrics, settings)} — exit=${soakExit}${soakStarved ? ' ⚠ VU-STARVED (недостовірно)' : ''}`);
      soakResults.push({ attempt, rps: soakRps, metrics: soakMetrics, pass: soakPass, exitCode: soakExit, vuStarved: soakStarved });

      if (soakPass) { soakPassed = true; break; }

      if (attempt < settings.soak_max_retries) {
        soakRps = Math.max(1, Math.round(soakRps * settings.soak_retry_ratio));
        log(`   Reducing soak RPS → ${soakRps} (×${settings.soak_retry_ratio})`);
      }
    }

    phaseResults.soak = { results: soakResults, passed: soakPassed };
    if (!soakPassed) log(`   ⚠  Soak did not stabilize after ${settings.soak_max_retries} attempts.`);

    if (phaseOnly === 'soak') return phaseResults;
  }

  // ── Phase 4: Peak Burst ───────────────────────────────────────────────────
  const runPeak = !phaseOnly || phaseOnly === 'peak';

  if (quick && runPeak && !phaseOnly) {
    log(`\n── Phase 4 [Peak Burst] — SKIPPED (--quick mode) ──`);
    phaseResults.peak_burst = { skipped: true };
  } else if (runPeak) {
    const sessionRps = session.peak?.rps ? parseInt(session.peak.rps) : null;
    const peakRps    = sessionRps ?? Math.max(1, Math.round((maxRps || 1) * settings.peak_burst_ratio));

    log(`\n══ Phase 4 [Peak Burst] — ${name} ══`);
    if (sessionRps) log(`   PEAK_RPS = ${peakRps} (from session.yaml)`);
    else            log(`   PEAK_RPS = round(${maxRps} × ${settings.peak_burst_ratio}) = ${peakRps}`);
    log(`   Duration: ${settings.peak_burst_duration}`);

    const peakPath = resolve(resultsDir, 'peak_burst.json');
    const { exitCode: peakExit, metrics: peakMetrics, vuStarved: peakStarved } = await runK6Scaled(
      resolve(ROOT, scriptPath),
      { rps: peakRps, duration: settings.peak_burst_duration, summaryPath: peakPath, runLabel: `${name}_peak`, settings }
    );
    const peakPass = sloPass(peakMetrics, settings);
    log(`${peakPass ? '✓' : '✗'} Peak burst: ${formatMetrics(peakMetrics)}${pageNote(peakMetrics, settings)} — exit=${peakExit}${peakStarved ? ' ⚠ VU-STARVED (недостовірно)' : ''}`);
    phaseResults.peak_burst = { rps: peakRps, metrics: peakMetrics, pass: peakPass, exitCode: peakExit, vuStarved: peakStarved };
  }

  return phaseResults;
}

// ── Main ─────────────────────────────────────────────────────────────────────

export async function runAll(runId, {
  quick        = false,
  endpointsOnly = false,
  pagesOnly    = true,
  phaseOnly    = null,   // 'stress' | 'stability' | 'soak' | 'peak' | null (all)
} = {}) {
  const configs = await loadConfigs();
  const settings = configs.settings.rps_test;

  log(`\n${'═'.repeat(60)}`);
  log(`k6 Load Agent — RPS Methodology`);
  log(`Run ID: ${runId}`);
  if (phaseOnly) log(`Phase: ${phaseOnly.toUpperCase()} only`);
  log(`Stress steps: ${settings.stress_steps.join(', ')} RPS`);
  log(`SLO: P95 ≤ ${settings.slo_p95_ms}ms, err < ${(settings.slo_error_rate * 100).toFixed(1)}%`);
  if (quick) log(`⚡ Quick mode — step=1m, stability=5m, Soak+Peak skipped`);
  log(`${'═'.repeat(60)}\n`);

  log('Generating RPS scripts…');
  let scripts = await generateRpsScripts();

  if (endpointsOnly) {
    scripts = scripts.filter(s => s.level === 'endpoints');
    log(`Running endpoints only (${scripts.length} script)\n`);
  } else if (pagesOnly) {
    scripts = scripts.filter(s => s.level === 'pages');
    log(`Running pages only (${scripts.length} script) — add --endpoints-only to test APIs\n`);
  }

  if (quick) {
    configs.settings.rps_test.step_duration      = '1m';
    configs.settings.rps_test.stability_duration = '5m';
  }

  const allResults = [];
  for (const scriptInfo of scripts) {
    const result = await runPhase(scriptInfo, runId, configs, { quick, phaseOnly });
    allResults.push(result);
    printPhaseSummary(result, settings);
  }

  const summaryOut = resolve(ROOT, `results/${runId}/rps-summary.json`);
  await mkdir(resolve(ROOT, `results/${runId}`), { recursive: true });
  await writeFile(summaryOut, JSON.stringify({
    runId,
    generatedAt: new Date().toISOString(),
    phaseOnly: phaseOnly || null,
    slo: { p95_ms: settings.slo_p95_ms, error_rate: settings.slo_error_rate },
    // Actual durations used for this run (session.yaml overrides already
    // applied by planner.mjs) — the report must read these instead of
    // assuming phase defaults, since debugging runs often override them.
    durations: {
      stress_step: settings.step_duration,
      stability:   settings.stability_duration,
      soak:        settings.soak_duration,
      peak_burst:  settings.peak_burst_duration,
    },
    results: allResults,
  }, null, 2));

  log(`\n✅ Run complete. Results: results/${runId}/rps-summary.json`);
  if (!phaseOnly || phaseOnly === 'peak') {
    log(`   Next: node scripts/analyzer.mjs ${runId}`);
    log(`         node reporter/build-report.mjs ${runId}\n`);
  }

  return { runId, results: allResults };
}

function printPhaseSummary(r, settings) {
  log(`\n─── Summary: ${r.name} (${r.level}) ───`);
  log(`  MAX_RPS    : ${r.max_rps ?? 'n/a'}`);
  log(`  STABLE_RPS : ${r.stable_rps ?? 'n/a'}`);
  if (r.stability)             log(`  Stability  : ${r.stability.pass ? 'PASS' : 'FAIL'} — ${formatMetrics(r.stability.metrics)}`);
  if (r.soak?.skipped)        log(`  Soak       : SKIPPED (--quick)`);
  else if (r.soak?.results)   log(`  Soak       : ${r.soak.passed ? 'PASS' : 'FAIL'} (${r.soak.results.length} attempts)`);
  if (r.peak_burst?.skipped)  log(`  Peak burst : SKIPPED (--quick)`);
  else if (r.peak_burst?.rps) log(`  Peak burst : ${r.peak_burst.pass ? 'PASS' : 'FAIL'} RPS=${r.peak_burst.rps} — ${formatMetrics(r.peak_burst.metrics)}`);
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  const quick         = argv.includes('--quick');
  const endpointsOnly = argv.includes('--endpoints-only');
  const allTargets    = argv.includes('--all');

  // --phase stress | --phase=stability | etc.
  let phaseOnly = null;
  const phaseIdx = argv.indexOf('--phase');
  if (phaseIdx >= 0) phaseOnly = argv[phaseIdx + 1] || null;
  else {
    const phaseEq = argv.find(a => a.startsWith('--phase='));
    if (phaseEq) phaseOnly = phaseEq.split('=')[1];
  }

  const runId = argv.find(a => !a.startsWith('--') && a !== phaseOnly)
    || new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14);

  try {
    await runAll(runId, {
      quick,
      endpointsOnly,
      pagesOnly: !endpointsOnly && !allTargets,
      phaseOnly,
    });
  } catch (e) {
    process.stderr.write(`[rps-runner] FATAL: ${e.message}\n${e.stack}\n`);
    process.exit(1);
  }
}

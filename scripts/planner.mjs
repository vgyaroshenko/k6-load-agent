/**
 * Config loader for the RPS 4-phase methodology.
 * Loads targets.yaml, settings.yaml, config/phases/*.yaml, config/session.yaml
 * and merges them into a single flat settings.rps_test object for backward compatibility.
 *
 * Priority: session.yaml > phases/*.yaml > settings.yaml defaults
 */

import { readFile, writeFile } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

async function loadYaml(filePath) {
  if (!existsSync(filePath)) return {};
  return yaml.load(await readFile(filePath, 'utf8')) || {};
}

export async function loadConfigs() {
  const [targetsRaw, settingsRaw, stressPhase, stabilityPhase, soakPhase, peakPhase, session] =
    await Promise.all([
      readFile(resolve(ROOT, 'config/targets.yaml'), 'utf8').then(yaml.load),
      readFile(resolve(ROOT, 'config/settings.yaml'), 'utf8').then(yaml.load),
      loadYaml(resolve(ROOT, 'config/phases/stress.yaml')),
      loadYaml(resolve(ROOT, 'config/phases/stability.yaml')),
      loadYaml(resolve(ROOT, 'config/phases/soak.yaml')),
      loadYaml(resolve(ROOT, 'config/phases/peak.yaml')),
      loadYaml(resolve(ROOT, 'config/session.yaml')),
    ]);

  // Merge phase configs into settings.rps_test (backward-compatible flat structure)
  const base = settingsRaw.rps_test || {};
  const rps_test = {
    // Global SLO + VU settings from settings.yaml
    slo_p95_ms:          base.slo_p95_ms       ?? 3000,
    slo_error_rate:      base.slo_error_rate    ?? 0.01,
    vus_per_rps:         base.vus_per_rps       ?? 5,
    max_vus:             base.max_vus           ?? 500,
    auto_continue:       base.auto_continue     ?? true,

    // Phase 1 — Stress (from config/phases/stress.yaml)
    stress_steps:        stressPhase.stress_steps     ?? [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 80, 100],
    step_duration:       stressPhase.step_duration    ?? '1m',
    stress_start_rps:    stressPhase.stress_start_rps ?? 8,
    stress_refine:       stressPhase.refine           ?? true,

    // Phase 2 — Stability (from config/phases/stability.yaml)
    stability_ratio:     stabilityPhase.ratio    ?? 0.65,
    stability_duration:  stabilityPhase.duration ?? '10m',

    // Phase 3 — Soak (from config/phases/soak.yaml)
    soak_duration:       soakPhase.duration     ?? '1h',
    soak_retry_ratio:    soakPhase.retry_ratio  ?? 0.80,
    soak_max_retries:    soakPhase.max_retries  ?? 3,

    // Phase 4 — Peak Burst (from config/phases/peak.yaml)
    peak_burst_ratio:    peakPhase.ratio    ?? 0.90,
    peak_burst_duration: peakPhase.duration ?? '5m',
  };

  // Apply session duration overrides (empty/null values in session.yaml are ignored)
  if (session.stability?.duration) rps_test.stability_duration = session.stability.duration;
  if (session.soak?.duration)      rps_test.soak_duration      = session.soak.duration;
  if (session.peak?.duration)      rps_test.peak_burst_duration = session.peak.duration;

  const settings = { ...settingsRaw, rps_test };

  return {
    targets: targetsRaw,
    settings,
    phases: { stress: stressPhase, stability: stabilityPhase, soak: soakPhase, peak: peakPhase },
    session,
  };
}

/**
 * Write a value back to session.yaml (preserving structure).
 * Used by the runner to persist max_rps after the stress phase.
 */
export async function writeSession(patch) {
  const sessionPath = resolve(ROOT, 'config/session.yaml');
  const current = await loadYaml(sessionPath);

  // Deep merge patch into current
  const merged = deepMerge(current, patch);

  // Write as YAML, preserving comments by re-building the file
  const lines = [
    '# Поточний контекст тестової сесії',
    '# Заповнюється після /stress або вручну перед запуском фаз 2-4.',
    '# Порожнє значення = автоматичний розрахунок.',
    '#',
    '# Пріоритет: session.yaml → config/phases/*.yaml → settings.yaml',
    '',
    '# ── Фаза 1: Stress ───────────────────────────────────────────────────────',
    '# Пошук MAX_RPS: поступове збільшення навантаження кроками зі stress_steps',
    '# (config/phases/stress.yaml), 1 хв на крок. Зупиняється, коли P95 перевищує',
    '# SLO або помилки > 1%. Результат — max_rps, який стає базою для фаз 2-4.',
    `stress:`,
    `  max_rps: ${merged.stress?.max_rps ?? ''}          # заповнює runner після стрес-тесту`,
    '',
    '# ── Фаза 2: Stability ────────────────────────────────────────────────────',
    '# Підтвердження стабільної роботи при 65% × MAX_RPS протягом 10 хв —',
    '# перевіряє, що система тримає рекомендоване навантаження без деградації.',
    `stability:`,
    `  rps: ${merged.stability?.rps ?? ''}              # порожньо = ratio × max_rps`,
    `  duration: ${merged.stability?.duration ?? ''}    # порожньо = з phases/stability.yaml. Для відладки: "2m"`,
    '',
    '# ── Фаза 3: Soak ─────────────────────────────────────────────────────────',
    '# Витривалість: те саме навантаження (65% × MAX_RPS), але 1 годину.',
    '# Виявляє витоки пам\'яті, накопичення з\'єднань, деградацію БД — проблеми,',
    '# що проявляються лише при тривалій роботі. При невдачі — retry зі зниженим RPS.',
    `soak:`,
    `  rps: ${merged.soak?.rps ?? ''}              # порожньо = rps зі stability`,
    `  duration: ${merged.soak?.duration ?? ''}    # порожньо = з phases/soak.yaml ("1h"). Для відладки: "5m"`,
    '',
    '# ── Фаза 4: Peak Burst ───────────────────────────────────────────────────',
    '# Пікове навантаження: 90% × MAX_RPS протягом 5 хв — моделює «чорну п\'ятницю»',
    '# або раптовий наплив трафіку, перевіряє здатність витримувати короткі піки.',
    `peak:`,
    `  rps: ${merged.peak?.rps ?? ''}              # порожньо = ratio × max_rps`,
    `  duration: ${merged.peak?.duration ?? ''}    # порожньо = з phases/peak.yaml. Для відладки: "2m"`,
    '',
  ];
  await writeFile(sessionPath, lines.join('\n'));
}

function deepMerge(target, source) {
  const result = { ...target };
  for (const [k, v] of Object.entries(source)) {
    if (v !== null && v !== undefined && typeof v === 'object' && !Array.isArray(v)) {
      result[k] = deepMerge(result[k] || {}, v);
    } else if (v !== null && v !== undefined) {
      result[k] = v;
    }
  }
  return result;
}

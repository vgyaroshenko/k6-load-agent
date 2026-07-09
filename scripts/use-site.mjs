/**
 * Site profile switcher — quick prep for testing a different project.
 *
 * config/sites/<name>.md (or .txt) holds a plain list of page URLs for one
 * project. This script turns that list into config/targets.yaml, resets
 * config/session.yaml, and clears stale src/captures/ bundles from whatever
 * site was active before — so switching projects is a single command instead
 * of hand-editing YAML and remembering to clean up leftover state.
 *
 * Usage:
 *   node scripts/use-site.mjs <name>       # activate config/sites/<name>.{md,txt}
 *   node scripts/use-site.mjs --list       # list available site profiles
 */

import { readFile, writeFile, mkdir, readdir, rm } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import yaml from 'js-yaml';
import { writeSession } from './planner.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const SITES_DIR = resolve(ROOT, 'config/sites');
const TARGETS_PATH = resolve(ROOT, 'config/targets.yaml');
const CAPTURES_DIR = resolve(ROOT, 'src/captures');
const SCENARIOS_DIR = resolve(ROOT, 'src/scenarios');

function slugFromPath(pathname) {
  const clean = pathname.replace(/^\/+|\/+$/g, '');
  if (!clean) return 'home';
  return clean
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function humanize(pathname) {
  const clean = pathname.replace(/^\/+|\/+$/g, '');
  if (!clean) return 'Головна сторінка';
  return clean.split('/').join(' / ');
}

// Parses a plain-text site profile: one URL per line, optional bullet
// markers, optional "name: url" / "name = url" override, "#" comments.
function parseSiteFile(text) {
  const pages = [];
  const seenNames = new Map();

  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;

    const stripped = line.replace(/^[-*]\s+|^\d+[.)]\s+/, '');
    const namedMatch = stripped.match(/^([a-zA-Z0-9_-]+)\s*[:=]\s*(https?:\/\/\S+)$/);
    const bareMatch = stripped.match(/^(https?:\/\/\S+)$/);

    let name, url;
    if (namedMatch) {
      name = namedMatch[1].replace(/-/g, '_');
      url = namedMatch[2];
    } else if (bareMatch) {
      url = bareMatch[1];
      try {
        name = slugFromPath(new URL(url).pathname);
      } catch {
        continue; // unparsable URL — skip line
      }
    } else {
      continue; // not a recognizable line — skip
    }

    // De-dupe auto-generated names that collide (e.g. two different paths
    // both reducing to the same slug).
    if (seenNames.has(name)) {
      const n = seenNames.get(name) + 1;
      seenNames.set(name, n);
      name = `${name}_${n}`;
    } else {
      seenNames.set(name, 1);
    }

    let description;
    try { description = humanize(new URL(url).pathname); } catch { description = name; }

    pages.push({ name, url, description });
  }

  return pages;
}

function buildTargetsYaml(pages) {
  let baseUrl = '';
  try { baseUrl = new URL(pages[0].url).origin; } catch { /* leave empty */ }

  const targets = {
    defaults: { base_url: baseUrl, auth: { type: 'none' } },
    slo: {
      http_req_duration_p95_ms: 3000,
      http_req_duration_p99_ms: 6000,
      error_rate_max: 0.01,
    },
    pages: pages.map(p => ({ name: p.name, url: p.url, description: p.description })),
    endpoints: [],
  };

  const header = [
    '# ───────────────────────────────────────────────────────────────────────────',
    '#  ФАЙЛ КОНФІГУРАЦІЇ ЦІЛЕЙ',
    `#  Згенеровано з config/sites/*.md через use-site.mjs — SLO дефолтні,`,
    '#  відредагуй вручну за потреби (особливо slo та endpoints).',
    '# ───────────────────────────────────────────────────────────────────────────',
    '',
  ].join('\n');

  return header + yaml.dump(targets, { lineWidth: -1 });
}

async function resetSession() {
  await writeSession({
    stress:    { max_rps: '' },
    stability: { rps: '', duration: '' },
    soak:      { rps: '', duration: '' },
    peak:      { rps: '', duration: '' },
  });
}

async function clearDir(dir) {
  if (!existsSync(dir)) return 0;
  const files = await readdir(dir);
  for (const f of files) await rm(resolve(dir, f), { force: true });
  return files.length;
}

async function listSites() {
  if (!existsSync(SITES_DIR)) return [];
  const files = await readdir(SITES_DIR);
  return files
    .filter(f => /\.(md|txt)$/.test(f) && !/^readme$/i.test(f.replace(/\.(md|txt)$/i, '')))
    .map(f => f.replace(/\.(md|txt)$/, ''));
}

async function useSite(name) {
  const candidates = [`${name}.md`, `${name}.txt`];
  const found = candidates.map(f => resolve(SITES_DIR, f)).find(p => existsSync(p));

  if (!found) {
    const available = await listSites();
    console.error(`[use-site] No profile "${name}" in config/sites/ (looked for ${candidates.join(', ')}).`);
    console.error(`[use-site] Available: ${available.join(', ') || '(none — create config/sites/<name>.md)'}`);
    process.exit(1);
  }

  const text = await readFile(found, 'utf8');
  const pages = parseSiteFile(text);

  if (!pages.length) {
    console.error(`[use-site] No URLs found in ${found}.`);
    process.exit(1);
  }

  const yamlContent = buildTargetsYaml(pages);
  await mkdir(dirname(TARGETS_PATH), { recursive: true });
  await writeFile(TARGETS_PATH, yamlContent);
  console.log(`✎ config/targets.yaml ← ${found} (${pages.length} pages)`);
  pages.forEach(p => console.log(`   - ${p.name}: ${p.url}`));

  await resetSession();
  console.log('✎ config/session.yaml reset (max_rps + phase overrides cleared)');

  const clearedCaptures = await clearDir(CAPTURES_DIR);
  console.log(`✎ src/captures/ cleared (${clearedCaptures} file${clearedCaptures === 1 ? '' : 's'} — belonged to the previous site)`);

  const clearedScenarios = await clearDir(SCENARIOS_DIR);
  if (clearedScenarios) console.log(`✎ src/scenarios/ cleared (${clearedScenarios} generated file${clearedScenarios === 1 ? '' : 's'} — will regenerate on next run)`);

  console.log(`\nActive site: ${name}`);
  console.log('Next: node scripts/capturer.mjs && node scripts/rps-runner.mjs   (or run /rps)');
}

// ── CLI ───────────────────────────────────────────────────────────────────────
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = process.argv[2];

  if (!arg || arg === '--list') {
    const sites = await listSites();
    console.log(sites.length ? `Available site profiles:\n${sites.map(s => `  - ${s}`).join('\n')}` : 'No site profiles found in config/sites/.');
    process.exit(0);
  }

  try {
    await useSite(arg);
  } catch (e) {
    console.error(`[use-site] ERROR: ${e.message}`);
    process.exit(1);
  }
}

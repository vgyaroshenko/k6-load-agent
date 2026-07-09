import { readFile, writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';
import { createHash } from 'crypto';
import { chromium } from 'playwright';
import { loadConfigs } from './planner.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');

function extractHostname(url) {
  try { return new URL(url).hostname; } catch { return ''; }
}

function isFirstParty(requestUrl, pageHostname, allowedExtraHosts = []) {
  const reqHostname = extractHostname(requestUrl);
  if (!reqHostname) return false;
  // Allow subdomains of the page's domain
  if (reqHostname === pageHostname || reqHostname.endsWith(`.${pageHostname}`)) return true;
  return allowedExtraHosts.some(h => reqHostname === h || reqHostname.endsWith(`.${h}`));
}

async function hashPageContent(url) {
  try {
    const res = await fetch(url);
    const text = await res.text();
    return createHash('sha256').update(text).digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

export async function capturePage(pageConfig, settings) {
  const { name, url } = pageConfig;
  const captureSettings = settings.capture || {};
  const allowedExtraHosts = captureSettings.allowed_extra_hosts || [];
  const recapture = captureSettings.recapture || 'on-change';

  const bundlePath = resolve(ROOT, `src/captures/${name}.bundle.json`);

  // Check cache
  if (existsSync(bundlePath)) {
    const existing = JSON.parse(await readFile(bundlePath, 'utf8'));
    if (recapture === 'off') {
      process.stderr.write(`[capturer] ${name}: using cached bundle (recapture=off)\n`);
      return existing;
    }
    if (recapture === 'on-change') {
      const newHash = await hashPageContent(url);
      if (newHash && existing.metadata?.page_hash === newHash) {
        process.stderr.write(`[capturer] ${name}: page unchanged, using cache\n`);
        return existing;
      }
    }
  }

  process.stderr.write(`[capturer] ${name}: capturing ${url}\n`);
  const pageHostname = extractHostname(url);

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext();
  const page = await context.newPage();

  const firstPartyRequests = [];
  const thirdPartyHosts = new Set();
  let subreqIndex = 0;

  const excludePatterns = (captureSettings.exclude_url_patterns || []).map(p => new RegExp(p));

  page.on('request', (req) => {
    const reqUrl = req.url();
    const method = req.method();
    // Skip data: and blob: URLs
    if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:')) return;
    // Skip dynamic URLs that change per build/deploy
    if (excludePatterns.some(re => re.test(reqUrl))) return;

    const postData = req.postData();
    const entry = {
      method,
      url: reqUrl,
      headers: req.headers(),
      body: postData || null,
      tags: { name: `${name}_${subreqIndex}`, subrequest_index: subreqIndex },
    };

    if (isFirstParty(reqUrl, pageHostname, allowedExtraHosts)) {
      firstPartyRequests.push(entry);
      subreqIndex++;
    } else {
      thirdPartyHosts.add(extractHostname(reqUrl));
    }
  });

  let pageHash = null;
  let error = null;
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 30000 });
    // Hash the main HTML for cache invalidation
    const html = await page.content().catch(() => '');
    pageHash = createHash('sha256').update(html).digest('hex').slice(0, 16);
  } catch (e) {
    error = e.message;
    process.stderr.write(`[capturer] ${name}: navigation error: ${e.message}\n`);
  } finally {
    await browser.close();
  }

  const bundle = {
    name,
    url,
    metadata: {
      captured_at: new Date().toISOString(),
      page_hash: pageHash,
      error: error || null,
    },
    requests: firstPartyRequests,
    excluded_third_party: [...thirdPartyHosts],
  };

  await mkdir(resolve(ROOT, 'src/captures'), { recursive: true });
  await writeFile(bundlePath, JSON.stringify(bundle, null, 2));

  process.stderr.write(
    `[capturer] ${name}: captured ${firstPartyRequests.length} first-party requests, excluded ${thirdPartyHosts.size} third-party hosts\n`
  );
  return bundle;
}

export async function captureAll(options = {}) {
  const { targets, settings } = await loadConfigs();
  const pages = targets.pages || [];

  if (!pages.length) {
    process.stderr.write('[capturer] No pages to capture\n');
    return [];
  }

  const results = [];
  for (const page of pages) {
    const bundle = await capturePage(page, settings);
    results.push({ name: page.name, requests: bundle.requests.length });
  }
  return results;
}

// CLI entry point
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const force = process.argv.includes('--force');
    const results = await captureAll({ force });
    process.stderr.write(`[capturer] Done: ${results.map(r => `${r.name}(${r.requests})`).join(', ')}\n`);
  } catch (e) {
    process.stderr.write(`[capturer] ERROR: ${e.message}\n`);
    process.exit(1);
  }
}

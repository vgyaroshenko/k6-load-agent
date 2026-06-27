export function handleSummary(data) {
  const summaryPath = __ENV.SUMMARY_PATH || './summary.json';

  // Determine overall pass/fail from threshold results
  let passed = true;
  if (data.thresholds) {
    for (const [, result] of Object.entries(data.thresholds)) {
      if (!result.ok) {
        passed = false;
        break;
      }
    }
  }

  // Extract key metrics for stdout line
  const dur = data.metrics['http_req_duration'];
  const failed = data.metrics['http_req_failed'];
  const iters = data.metrics['iterations'];
  const testDur = data.state?.testRunDurationMs;

  const p95 = dur ? Math.round(dur.values['p(95)'] ?? 0) : 0;
  const p99 = dur ? Math.round(dur.values['p(99)'] ?? 0) : 0;
  const errPct = failed ? (failed.values.rate * 100).toFixed(2) : '0.00';
  const iterCount = iters ? iters.values.count : 0;
  const durSec = testDur ? (testDur / 1000).toFixed(1) : '?';

  const status = passed ? 'PASS' : 'FAIL';
  const stdout = `[${status}] p95=${p95}ms p99=${p99}ms err=${errPct}% iter=${iterCount} dur=${durSec}s\n`;

  return {
    [summaryPath]: JSON.stringify(data, null, 2),
    stdout,
  };
}

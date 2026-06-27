// Build k6 thresholds object from SLO config
export function buildThresholds(slo = {}, tagFilters = []) {
  const p95 = slo.http_req_duration_p95_ms ?? 500;
  const p99 = slo.http_req_duration_p99_ms ?? 1000;
  const errRate = slo.error_rate_max ?? 0.01;

  const thresholds = {
    http_req_failed: [`rate<${errRate}`],
    http_req_duration: [`p(95)<${p95}`, `p(99)<${p99}`],
  };

  // Per-tag thresholds for sub-request breakdown
  for (const tag of tagFilters) {
    const key = `http_req_duration{name:${tag}}`;
    thresholds[key] = [`p(95)<${p95}`];
  }

  return thresholds;
}

export function buildPageThresholds(slo = {}) {
  const p95 = slo.http_req_duration_p95_ms ?? 500;
  const p99 = slo.http_req_duration_p99_ms ?? 1000;
  const errRate = slo.error_rate_max ?? 0.01;

  return {
    page_load_duration: [`p(95)<${p95}`, `p(99)<${p99}`],
    page_error_rate: [`rate<${errRate}`],
  };
}

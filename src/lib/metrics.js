import { Trend, Rate, Counter } from 'k6/metrics';

export const pageLoadDuration = new Trend('page_load_duration', true);
export const pageLoads = new Counter('page_loads_total');
export const pageErrorRate = new Rate('page_error_rate');

export const endpointDuration = new Trend('endpoint_duration', true);
export const endpointErrorRate = new Rate('endpoint_error_rate');

export function recordPageLoad(durationMs, success, tags = {}) {
  pageLoadDuration.add(durationMs, tags);
  pageLoads.add(1, tags);
  pageErrorRate.add(!success, tags);
}

export function recordEndpoint(durationMs, success, tags = {}) {
  endpointDuration.add(durationMs, tags);
  endpointErrorRate.add(!success, tags);
}

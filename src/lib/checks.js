import { check } from 'k6';

export function checkStatus(res, expectedStatus = 200) {
  return check(res, { [`status is ${expectedStatus}`]: (r) => r.status === expectedStatus });
}

export function checkSuccess(res) {
  return check(res, { 'status 2xx': (r) => r.status >= 200 && r.status < 300 });
}

export function checkBody(res, pattern) {
  if (pattern instanceof RegExp) {
    return check(res, { [`body matches ${pattern}`]: (r) => pattern.test(r.body) });
  }
  return check(res, { [`body contains "${pattern}"`]: (r) => r.body && r.body.includes(pattern) });
}

export function checkAll(res, checks = {}) {
  const assertions = {};

  const expectedStatus = checks.status ?? 200;
  assertions[`status is ${expectedStatus}`] = (r) => r.status === expectedStatus;

  if (checks.bodyContains !== undefined) {
    assertions[`body contains "${checks.bodyContains}"`] = (r) =>
      r.body && r.body.includes(checks.bodyContains);
  }

  if (checks.maxDuration !== undefined) {
    assertions[`duration < ${checks.maxDuration}ms`] = (r) =>
      r.timings.duration < checks.maxDuration;
  }

  return check(res, assertions);
}

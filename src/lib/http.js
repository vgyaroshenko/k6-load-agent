import http from 'k6/http';

function buildParams(params = {}) {
  const { heavyBody, tags, ...rest } = params;
  const p = { ...rest };
  if (heavyBody) p.responseType = 'none';
  if (tags) p.tags = tags;
  return p;
}

export function get(url, params = {}) {
  return http.get(url, buildParams(params));
}

export function post(url, body, params = {}) {
  return http.post(url, body, buildParams(params));
}

export function put(url, body, params = {}) {
  return http.put(url, body, buildParams(params));
}

export function del(url, params = {}) {
  return http.del(url, buildParams(params));
}

export function patch(url, body, params = {}) {
  return http.patch(url, body, buildParams(params));
}

export function request(method, url, body, params = {}) {
  return http.request(method, url, body, buildParams(params));
}

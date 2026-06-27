import encoding from 'k6/encoding';

// All secrets are read from ENV — never hardcode tokens here
export function getAuthHeaders(authConfig = {}) {
  const { type = 'none', token_env, username_env, password_env, header_name } = authConfig;

  if (type === 'bearer') {
    const token = __ENV[token_env] || '';
    return { Authorization: `Bearer ${token}` };
  }

  if (type === 'basic') {
    const user = __ENV[username_env] || '';
    const pass = __ENV[password_env] || '';
    const encoded = encoding.b64encode(`${user}:${pass}`);
    return { Authorization: `Basic ${encoded}` };
  }

  if (type === 'api_key') {
    const token = __ENV[token_env] || '';
    const key = header_name || 'X-API-Key';
    return { [key]: token };
  }

  return {};
}

export function applyAuth(params = {}, authConfig = {}) {
  const headers = getAuthHeaders(authConfig);
  return {
    ...params,
    headers: { ...(params.headers || {}), ...headers },
  };
}

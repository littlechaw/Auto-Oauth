function clean(value = '') {
  return String(value || '').trim();
}

function normalizeOrigin(value) {
  const raw = clean(value);
  if (!raw) throw new Error('请填写 CPA 地址。');
  const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  return url.origin;
}

function managementKey(account) {
  const key = clean(account.cpaAdminKey) || clean(account.cpaManagementKey);
  if (!key) throw new Error('请填写 CPA 面板 Admin Key 或管理密钥。');
  return key;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || 'GET',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...(options.headers || {}),
    },
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: options.signal,
  });
  const text = await response.text();
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (payload && typeof payload === 'object' && Object.hasOwn(payload, 'code')) {
    if (Number(payload.code) === 0) return payload.data;
    throw new Error(clean(payload.message || payload.detail || payload.error) || `请求失败（HTTP ${response.status}）。`);
  }
  if (!response.ok) {
    throw new Error(clean(payload?.message || payload?.detail || payload?.error) || `请求失败（HTTP ${response.status}）。`);
  }
  return payload;
}

function headersFor(account) {
  const key = managementKey(account);
  return { Authorization: `Bearer ${key}`, 'X-Management-Key': key };
}

async function requestAuthUrl(account) {
  const origin = normalizeOrigin(account.cpaUrl);
  const result = await requestJson(`${origin}/v0/management/codex-auth-url`, { headers: headersFor(account) });
  const authUrl = clean(result?.url || result?.auth_url || result?.authUrl || result?.data?.url || result?.data?.auth_url);
  if (!/^https?:\/\//i.test(authUrl)) throw new Error('CPA 未返回有效的 OAuth 授权地址。');
  let state = clean(result?.state || result?.auth_state || result?.authState);
  if (!state) state = clean(new URL(authUrl).searchParams.get('state'));
  return { authUrl, state, origin };
}

async function submitCallback(account, callbackUrl) {
  const origin = normalizeOrigin(account.cpaUrl);
  return requestJson(`${origin}/v0/management/oauth-callback`, {
    method: 'POST',
    headers: headersFor(account),
    body: { provider: 'codex', redirect_url: callbackUrl },
  });
}

module.exports = { normalizeOrigin, requestAuthUrl, submitCallback };

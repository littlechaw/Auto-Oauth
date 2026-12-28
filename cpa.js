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

async function setCredentialPriority(account) {
  const email = clean(account.email).toLowerCase();
  if (!email) throw new Error('请先填写并保存账号邮箱。');
  const url = `${normalizeOrigin(account.cpaUrl)}/v0/management/auth-files`;
  const headers = headersFor(account);
  const signal = AbortSignal.timeout(15000);
  const result = await requestJson(url, { headers, signal });
  if (!Array.isArray(result?.files)) throw new Error('CPA 未返回有效的凭证列表。');
  const matches = result.files.filter((file) => clean(file?.provider || file?.type).toLowerCase() === 'codex'
    && clean(file?.email).toLowerCase() === email);
  if (!matches.length) throw new Error('未找到 CPA 凭证。');
  if (matches.length > 1) throw new Error('匹配到多条 CPA 凭证，未修改。');
  const [target] = matches;
  const status = clean(target.status).toLowerCase();
  const statusMessage = clean(target.status_message).toLowerCase();
  if (status === 'expired' || ['token expired', 'unauthorized (refresh token invalid)'].includes(statusMessage)) {
    throw new Error('CPA 凭证已失效，请重新授权。');
  }
  if (target.disabled === true || target.unavailable === true || (status && status !== 'active')) {
    throw new Error('CPA 凭证当前不可用，未修改。');
  }
  const name = clean(target.name);
  if (!name) throw new Error('CPA 未返回凭证文件名，无法修改。');
  if (result.files.some((file) => file !== target && (file?.name === name || file?.id === name))) {
    throw new Error('CPA 凭证文件名冲突，未修改。');
  }
  const updated = await requestJson(`${url}/fields`, {
    method: 'PATCH',
    headers,
    signal,
    body: { name, priority: 100, weight: 10 },
  });
  if (updated?.status !== 'ok') throw new Error('CPA 未确认修改成功，请在面板核对。');
}

module.exports = { normalizeOrigin, requestAuthUrl, submitCallback, setCredentialPriority };

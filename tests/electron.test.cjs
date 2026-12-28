const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { AccountStore } = require('../store');
const { requestAuthUrl, submitCallback, setCredentialPriority } = require('../cpa');

test('账号库以明文保存密码和统一密钥', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-oauth-'));
  const store = new AccountStore(path.join(directory, 'accounts.json'));
  await store.load();
  const account = await store.save({
    label: '测试账号',
    email: 'test@example.com',
    password: 'password-value',
    cpaUrl: 'https://cpa.example.test/management.html',
    cpaAdminKey: 'admin-key',
  });
  assert.equal(account.email, 'test@example.com');
  assert.equal(account.hasPassword, true);
  assert.equal(account.password, 'password-value');
  const withSecrets = await store.getWithSecrets(account.id);
  assert.equal(withSecrets.password, 'password-value');
  const settings = await store.getSettingsWithSecrets();
  assert.equal(settings.cpaUrl, 'https://cpa.example.test/management.html');
  assert.equal(settings.cpaAdminKey, 'admin-key');
  const saved = JSON.parse(await fs.readFile(path.join(directory, 'accounts.json'), 'utf8'));
  assert.equal(saved.accounts[0].password, 'password-value');
  assert.equal(saved.settings.cpaAdminKey, 'admin-key');
  assert.equal(Object.hasOwn(saved.accounts[0], 'passwordSecret'), false);
  assert.equal(Object.hasOwn(saved.settings, 'cpaAdminKeySecret'), false);
  await fs.rm(directory, { recursive: true, force: true });
});

test('CPA 请求优先使用面板 Admin Key', async () => {
  const calls = [];
  const replies = [
    { url: 'https://auth.example.test/authorize?state=state-1' },
    { message: 'ok' },
  ];
  const originalFetch = global.fetch;
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    const body = replies.shift();
    return { ok: true, status: 200, text: async () => JSON.stringify(body) };
  };
  try {
    const account = {
      cpaUrl: 'https://cpa.example.test/management.html',
      cpaAdminKey: 'panel-key',
      cpaManagementKey: 'management-key',
    };
    const auth = await requestAuthUrl(account);
    await submitCallback(account, 'http://localhost:1455/auth/callback?code=code&state=state-1');
    assert.equal(auth.state, 'state-1');
    for (const call of calls) {
      assert.equal(call.options.headers.Authorization, 'Bearer panel-key');
      assert.equal(call.options.headers['X-Management-Key'], 'panel-key');
    }
  } finally {
    global.fetch = originalFetch;
  }
});

const cpaAccount = {
  cpaUrl: 'https://cpa.example.test/management.html',
  cpaAdminKey: 'panel-key',
  email: 'User@Example.test',
  label: '本地备注',
};
const codexFile = { name: 'codex-user.json', provider: 'codex', email: 'user@example.test', status: 'active' };

function cpaResponse(body, status = 200) {
  return { ok: status < 400, status, text: async () => JSON.stringify(body) };
}

for (const wrapped of [false, true]) {
  test(`CPA 按邮箱定位凭证，只更新优先级和权重（${wrapped ? 'CPAMP 响应' : '直连响应'}）`, async (t) => {
    const files = [
      { name: 'remark.json', provider: 'codex', email: 'other@example.test', label: cpaAccount.label },
      { name: 'other-provider.json', provider: 'other', email: codexFile.email },
      codexFile,
    ];
    const fetch = t.mock.method(global, 'fetch', async (_url, options) => {
      const body = options.method === 'GET' ? { files } : { status: 'ok' };
      return cpaResponse(wrapped ? { code: 0, data: body } : body);
    });
    await setCredentialPriority(cpaAccount);
    const calls = fetch.mock.calls.map(({ arguments: [url, options] }) => ({ url, ...options }));
    assert.deepEqual(calls.map(({ url, method }) => `${method} ${url}`), [
      'GET https://cpa.example.test/v0/management/auth-files',
      'PATCH https://cpa.example.test/v0/management/auth-files/fields',
    ]);
    assert.deepEqual(JSON.parse(calls[1].body), { name: codexFile.name, priority: 100, weight: 10 });
    assert.equal(calls[1].headers.Authorization, 'Bearer panel-key');
  });
}

for (const [label, response, message] of [
  ['无匹配', { files: [] }, /未找到 CPA 凭证/],
  ['邮箱匹配多条', { files: [codexFile, { ...codexFile, name: 'second.json' }] }, /匹配到多条/],
  ['文件名重复', { files: [codexFile, { ...codexFile, email: 'other@example.test' }] }, /文件名冲突/],
  ['缺少文件名', { files: [{ ...codexFile, name: '' }] }, /未返回凭证文件名/],
  ['已失效', { files: [{ ...codexFile, status: 'error', status_message: 'token expired', unavailable: true }] }, /凭证已失效/],
  ['已停用', { files: [{ ...codexFile, disabled: true }] }, /凭证当前不可用/],
  ['暂不可用', { files: [{ ...codexFile, unavailable: true }] }, /凭证当前不可用/],
  ['列表格式异常', {}, /未返回有效的凭证列表/],
]) {
  test(`CPA 凭证${label}时不更新`, async (t) => {
    const fetch = t.mock.method(global, 'fetch', async () => cpaResponse(response));
    await assert.rejects(() => setCredentialPriority(cpaAccount), message);
    assert.equal(fetch.mock.callCount(), 1);
  });
}

test('CPA 更新失败或没有成功确认时不报告成功', async (t) => {
  const replies = [
    cpaResponse({ files: [codexFile] }), cpaResponse({ error: 'update failed' }, 400),
    cpaResponse({ files: [codexFile] }), cpaResponse({}),
  ];
  const fetch = t.mock.method(global, 'fetch', async () => replies.shift());
  await assert.rejects(() => setCredentialPriority(cpaAccount), /update failed/);
  await assert.rejects(() => setCredentialPriority(cpaAccount), /未确认修改成功/);
  assert.equal(fetch.mock.callCount(), 4);
});

test('统一设置留空会清除本机明文密钥', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'auto-oauth-settings-'));
  const store = new AccountStore(path.join(directory, 'accounts.json'));
  await store.load();
  await store.saveSettings({
    cpaUrl: 'https://cpa.example.test/management.html',
    cpaAdminKey: 'panel-key',
    heroSmsApiKey: 'hero-key',
  });
  await store.saveSettings({ cpaUrl: 'https://cpa.example.test/management.html' });
  const settings = await store.getSettingsWithSecrets();
  assert.equal(settings.cpaAdminKey, '');
  assert.equal(settings.heroSmsApiKey, '');
  assert.equal((await store.getSettings()).cpaAdminKey, '');
  await fs.rm(directory, { recursive: true, force: true });
});

test('Electron 可调用 HeroSMS 和 DogeSMS 客户端', async () => {
  const originalFetch = global.fetch;
  const replies = [
    'STATUS_OK:验证码 123456',
    JSON.stringify({ data: { balance_cents: 125, currency: 'USD' } }),
  ];
  global.fetch = async () => ({ ok: true, status: 200, text: async () => replies.shift() });
  const modulePath = require.resolve('../sms');
  delete require.cache[modulePath];
  try {
    const { HeroSmsClient, DogeSmsClient } = require('../sms');
    const hero = await HeroSmsClient.fetchActivationStatus('hero-key', 'activation-1');
    const doge = await DogeSmsClient.fetchBalance('doge-key');
    assert.equal(hero.code, '123456');
    assert.equal(doge.balanceCents, 125);
  } finally {
    global.fetch = originalFetch;
    delete require.cache[modulePath];
  }
});

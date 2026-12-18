const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const { AccountStore } = require('../store');
const { requestAuthUrl, submitCallback } = require('../cpa');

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

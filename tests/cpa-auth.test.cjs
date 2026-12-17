const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const source = readFileSync(join(__dirname, '../background.js'), 'utf8');
const origin = 'https://cpa.example.test';
const callbackUrl = 'http://localhost:1455/auth/callback?code=test-code&state=test-state';
const authUrl = 'https://auth.openai.com/oauth/authorize?state=test-state';

for (const [name, credentials, expectedKey] of [
  ['CPAMP 优先使用面板 Admin Key', { cpaAdminKey: ' panel-key ', cpaManagementKey: 'cpa-key' }, 'panel-key'],
  ['CPAMP 仅填写面板 Admin Key 即可授权', { cpaAdminKey: 'panel-key' }, 'panel-key'],
  ['直连 CPA 使用管理密钥', { cpaManagementKey: 'cpa-key' }, 'cpa-key'],
]) {
  test(name, async () => {
    const config = { ...credentials, cpaUrl: `${origin}/management.html`, openaiEmail: 'user@example.test' };
    const run = { origin, startedAt: Date.now() };
    const stored = {};
    const requests = [];
    const responses = [
      { url: authUrl },
      { status: 'ok' },
      { files: [{ name: 'codex.json', provider: 'codex', email: config.openaiEmail, created_at: new Date(run.startedAt).toISOString() }] },
      { status: 'ok' },
    ];
    const context = vm.createContext({
      URL, AbortController, setTimeout, clearTimeout, config, run, callbackUrl,
      chrome: {
        sidePanel: { setPanelBehavior: async () => {} },
        webNavigation: { onCommitted: { addListener() {} } },
        tabs: { onUpdated: { addListener() {} } },
        runtime: { onMessage: { addListener() {} } },
        storage: { local: { set: async (values) => Object.assign(stored, values) } },
      },
      fetch: async (url, { method, headers }) => {
        requests.push(`${method} ${url}`);
        if (headers.Authorization !== `Bearer ${expectedKey}` || headers['X-Management-Key'] !== expectedKey) {
          return { ok: false, status: 401, text: async () => JSON.stringify({ error: 'invalid admin key' }) };
        }
        assert.ok(responses.length, '不允许未模拟的请求');
        const response = responses.shift();
        return { ok: true, status: 200, text: async () => JSON.stringify(response) };
      },
    });
    vm.runInContext(source, context);
    const auth = await vm.runInContext('requestCpaAuthUrl(config)', context);
    assert.equal(auth.authUrl, authUrl);
    await vm.runInContext('submitCpaCallback(config, run, callbackFromUrl(callbackUrl))', context);
    context.pending = stored.autoOauthCpaPendingPatch;
    await vm.runInContext('applyCpaPriorityWeight(pending, config)', context);
    assert.deepEqual(requests, [
      `GET ${origin}/v0/management/codex-auth-url`,
      `POST ${origin}/v0/management/oauth-callback`,
      `GET ${origin}/v0/management/auth-files`,
      `PATCH ${origin}/v0/management/auth-files/fields`,
    ]);
  });
}

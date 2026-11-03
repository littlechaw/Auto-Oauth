const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const vm = require('node:vm');

const clientSource = readFileSync(join(__dirname, '../hero-sms.js'), 'utf8');
const popupSource = readFileSync(join(__dirname, '../popup.js'), 'utf8');
const heroPopup = popupSource.slice(popupSource.indexOf('// ---------- 手机接码（HeroSMS）'),
  popupSource.indexOf('// ---------- 手机接码（DogeSMS）'));
const SESSION = 'autoOauthPhoneSmsSession';
const CONFIG = 'autoOauthPhoneSmsConfig';
const STALE = 'autoOauthPhoneSmsStaleOrders';
const active = (ids = []) => ({ status: 'success', data: ids.map((activationId) => ({ activationId })) });
const session = (id = 'old') => ({
  activation: { activationId: id, phoneNumber: 'test-number', countryId: 43, countryLabel: '德国' },
  poll: { status: 'received', code: '123456', startedAt: Date.now(), pollCount: 0 },
});

function setup(replies = [], stored = {}) {
  const calls = [];
  const elements = new Map();
  const data = structuredClone(stored);
  let tick;
  const context = vm.createContext({
    URL, AbortController, setTimeout, clearTimeout,
    setInterval: (callback) => { tick = callback; return 1; },
    clearInterval: () => {},
    $: (id) => {
      if (!elements.has(id)) {
        const classes = new Set();
        elements.set(id, { textContent: '', value: '', disabled: false, className: '',
          classList: { add: (name) => classes.add(name), remove: (name) => classes.delete(name), contains: (name) => classes.has(name) },
          addEventListener: () => {},
        });
      }
      return elements.get(id);
    },
    chrome: { storage: { local: {
      get: async (key) => ({ [key]: structuredClone(data[key]) }),
      set: async (values) => Object.assign(data, structuredClone(values)),
      remove: async (key) => { delete data[key]; },
    } }, runtime: { sendMessage: async () => ({}) } },
    fetch: async (url) => {
      calls.push(new URL(url));
      assert.ok(replies.length, '不允许未模拟的请求');
      let reply = replies.shift();
      if (typeof reply === 'function') reply = await reply();
      if (reply instanceof Error) throw reply;
      const status = reply.httpStatus || 200;
      const body = reply.body === undefined ? reply : reply.body;
      return { ok: status >= 200 && status < 300, status,
        text: async () => typeof body === 'string' ? body : JSON.stringify(body) };
    },
  });
  vm.runInContext(clientSource, context);
  vm.runInContext(heroPopup, context);
  return { client: context.HeroSmsClient, context, calls, data, elements,
    run: (source) => vm.runInContext(source, context),
    tick: () => tick(),
    status: () => elements.get('hero-sms-status').textContent,
    hidden: () => elements.get('hero-sms-order-actions').classList.contains('hidden'),
  };
}

for (const [status, response] of [[3, 'ACCESS_RETRY_GET'], [6, 'ACCESS_ACTIVATION'], [8, 'ACCESS_CANCEL']]) {
  test(`状态 ${status} 仅接受对应成功码`, async () => {
    const app = setup([response]);
    assert.equal(await app.client.setActivationStatus('test-key', 'old', status), response);
    assert.equal(app.calls[0].searchParams.get('status'), String(status));
  });
}

for (const response of ['', 'BAD_STATUS', 'BAD_ACTION', 'ACCESS_ACTIVATION', { title: 'OTP_RECEIVED' }]) {
  test(`取消不能把 ${JSON.stringify(response)} 当作退款成功`, async () => {
    const app = setup([response]);
    await assert.rejects(app.client.setActivationStatus('test-key', 'old', 8), /更新订单状态失败/);
  });
}

test('保留 HTTP 错误内容并根据成功空列表识别已结束订单', async () => {
  const app = setup([{ httpStatus: 409, body: { title: 'ACTIVATION_NOT_ACTIVE' } }, active()]);
  assert.equal((await app.client.closeActivation('test-key', 'old', 8)).alreadyEnded, true);
  assert.equal(app.calls[1].searchParams.get('action'), 'getActiveActivations');
});

test('旧协议 NO_ACTIVATION 加成功空列表也能识别已结束', async () => {
  const app = setup(['NO_ACTIVATION', active()]);
  assert.equal((await app.client.closeActivation('test-key', 'old', 6)).alreadyEnded, true);
});

test('提前取消被拒且仍在活动列表时保留错误', async () => {
  const app = setup([{ title: 'EARLY_CANCEL_DENIED' }, active(['old'])]);
  await assert.rejects(app.client.closeActivation('test-key', 'old', 8), /平台拒绝提前取消/);
});

test('不能只检查第一页；第二页找到当前订单则仍活动', async () => {
  const app = setup([active(Array.from({ length: 100 }, (_, i) => String(i))), active(['old'])]);
  assert.equal(await app.client.hasActiveActivation('test-key', 'old'), true);
  assert.equal(app.calls[1].searchParams.get('start'), '100');
  assert.equal(app.calls[0].searchParams.get('limit'), '100');
});

test('完整分页均不含当前订单时才判定已结束', async () => {
  const app = setup([active(Array.from({ length: 100 }, (_, i) => String(i))), active(['other'])]);
  assert.equal(await app.client.hasActiveActivation('test-key', 'old'), false);
});

test('平台重复返回第一页时不能判定订单已结束', async () => {
  const page = active(Array.from({ length: 100 }, (_, i) => String(i)));
  const app = setup([page, page]);
  await assert.rejects(app.client.hasActiveActivation('test-key', 'old'), /重复分页/);
});

for (const response of ['', [], {}, { status: 'success' }, { status: 'error', data: [] },
  { status: 'success', data: {} }, { status: 'success', data: [{}] }, 'BAD_KEY']) {
  test(`列表响应 ${JSON.stringify(response)} 不能当作空列表`, async () => {
    const app = setup([response]);
    await assert.rejects(app.client.hasActiveActivation('test-key', 'old'), /查询活动订单失败/);
  });
}

for (const response of [new Error('网络断开'), 'BAD_KEY', { httpStatus: 401, body: { title: 'UNAUTHORIZED' } },
  { httpStatus: 500, body: { title: 'SERVER_ERROR' } }]) {
  test(`网络、鉴权或服务端错误 ${response.message || JSON.stringify(response)} 不清理订单`, async () => {
    const app = setup([response], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
    await app.run('finishPhoneSmsOrder(8, "退款")');
    assert.equal(app.data[SESSION].activation.activationId, 'old');
    assert.equal(app.hidden(), false);
    assert.equal(app.calls.length, 1);
  });
}

test('取消错误后核对列表失败时保留订单，并展示两次错误', async () => {
  const app = setup(['NO_ACTIVATION', new Error('网络断开')], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
  await app.run('finishPhoneSmsOrder(8, "退款")');
  assert.ok(app.data[SESSION]);
  assert.match(app.status(), /无法核对活动订单.*网络断开/);
});

test('取消已结束订单恢复初始界面，清空号码和验证码且不声称退款成功', async () => {
  const app = setup([{ title: 'ACTIVATION_NOT_ACTIVE' }, active()], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
  app.run('renderPhoneSmsSession(' + JSON.stringify(session()) + ')');
  await app.run('finishPhoneSmsOrder(8, "退款")');
  assert.equal(app.data[SESSION], undefined);
  assert.equal(app.hidden(), true);
  assert.equal(app.elements.get('hero-sms-number-value').textContent, '');
  assert.equal(app.elements.get('hero-sms-code-value').textContent, '');
  assert.match(app.status(), /已结束或不存在/);
  assert.doesNotMatch(app.status(), /退款完成/);
  assert.equal(app.elements.get('hero-sms-acquire').disabled, false);
});

test('缺少 API Key 时不能静默清掉订单', async () => {
  const app = setup([], { [SESSION]: session() });
  await app.run('finishPhoneSmsOrder(8, "退款")');
  assert.ok(app.data[SESSION]);
  assert.match(app.status(), /API Key 缺失/);
});

test('打开侧栏自动清理已结束订单，只调用只读列表接口', async () => {
  const app = setup([active()], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
  await app.run('initPhoneSms()');
  assert.equal(app.data[SESSION], undefined);
  assert.equal(app.hidden(), true);
  assert.equal(app.calls.length, 1);
  assert.equal(app.calls[0].searchParams.get('action'), 'getActiveActivations');
});

test('打开侧栏遇到错误不会删除本地会话', async () => {
  const app = setup(['BAD_KEY'], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
  await app.run('initPhoneSms()');
  assert.ok(app.data[SESSION]);
  assert.equal(app.hidden(), false);
  assert.match(app.status(), /已保留本地记录/);
});

test('打开侧栏保留仍在活动列表中的已收码订单', async () => {
  const app = setup([active(['old'])], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
  await app.run('initPhoneSms()');
  assert.ok(app.data[SESSION]);
  assert.equal(app.hidden(), false);
  assert.match(app.status(), /已收到验证码/);
});

test('重试取消清理已结束旧订单，保留仍活动且取消失败的旧订单', async () => {
  const app = setup(['NO_ACTIVATION', active(['other']), { title: 'EARLY_CANCEL_DENIED' }, active(['other'])],
    { [CONFIG]: { apiKey: 'test-key' }, [STALE]: [{ activationId: 'old' }, { activationId: 'other' }] });
  await app.run('retryStaleCancellations()');
  assert.deepEqual(app.data[STALE].map((order) => order.activationId), ['other']);
});

for (const lateReply of [{ text: 'STATUS_OK:123456', code: '123456' }, new Error('迟到的网络错误')]) {
  test(`停止轮询后迟到的${lateReply instanceof Error ? '错误' : '验证码'}不能复活订单`, async () => {
    const app = setup(['ACCESS_CANCEL'], { [SESSION]: session(), [CONFIG]: { apiKey: 'test-key' } });
    let settle;
    app.client.fetchActivationStatus = () => new Promise((resolve, reject) => {
      settle = () => lateReply instanceof Error ? reject(lateReply) : resolve(lateReply);
    });
    app.run('startPhoneSmsPolling(' + JSON.stringify(session()) + ', "test-key")');
    const polling = app.tick();
    await app.run('finishPhoneSmsOrder(8, "退款")');
    settle();
    await polling;
    assert.equal(app.data[SESSION], undefined);
    assert.equal(app.hidden(), true);
    assert.equal(app.status(), '退款完成。');
  });
}

test('旧会话清理不能删掉新号码会话', async () => {
  const app = setup([], { [SESSION]: session('new') });
  assert.equal(await app.run('clearPhoneSmsSession(' + JSON.stringify(session()) + ')'), false);
  assert.equal(app.data[SESSION].activation.activationId, 'new');
});

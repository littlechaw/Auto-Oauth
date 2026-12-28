const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const { app, BrowserWindow, ipcMain } = require('electron');
const { AccountStore } = require('./store');
const { requestAuthUrl, submitCallback, setCredentialPriority } = require('./cpa');
const { DogeSmsClient, HeroSmsClient } = require('./sms');

const CALLBACK_HOST = '127.0.0.1';
const CALLBACK_PORT = 1455;
const CALLBACK_PATH = '/auth/callback';

let mainWindow;
let authWindow;
let callbackServer;
let store;
let currentRun = null;
let automationSource = '';
let smsSession = null;
let smsPollTimer = null;
let smsPollBusy = false;

function clean(value = '') {
  return String(value || '').trim();
}

function publicRun() {
  if (!currentRun) return null;
  return {
    accountId: currentRun.accountId,
    email: currentRun.email,
    phase: currentRun.phase,
    type: currentRun.type,
    message: currentRun.message,
    startedAt: currentRun.startedAt,
  };
}

function broadcastStatus() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('auth:status', publicRun());
  }
}

async function setStatus(type, message, phase = '') {
  if (currentRun) {
    currentRun.type = type;
    currentRun.message = message;
    if (phase) currentRun.phase = phase;
  }
  broadcastStatus();
}

async function broadcastAccounts() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('accounts:changed', await store.list());
  }
}

function publicSmsSession() {
  if (!smsSession) return null;
  return JSON.parse(JSON.stringify(smsSession));
}

function broadcastSms() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('sms:changed', publicSmsSession());
  }
}

function smsClient(provider) {
  return provider === 'doge' ? DogeSmsClient : HeroSmsClient;
}

async function smsSettings() {
  return store.getSettingsWithSecrets();
}

function smsApiKey(settings, provider) {
  const key = provider === 'doge' ? settings.dogeSmsApiKey : settings.heroSmsApiKey;
  if (!clean(key)) throw new Error(`请先在应用设置中填写${provider === 'doge' ? 'DogeSMS' : 'HeroSMS'} API Key。`);
  return clean(key);
}

function stopSmsPolling() {
  if (smsPollTimer) clearInterval(smsPollTimer);
  smsPollTimer = null;
  smsPollBusy = false;
}

async function pollSmsOnce() {
  if (!smsSession || smsPollBusy) return;
  smsPollBusy = true;
  try {
    const provider = smsSession.provider;
    const settings = await smsSettings();
    const key = smsApiKey(settings, provider);
    const client = smsClient(provider);
    const activation = smsSession.activation;
    smsSession.poll.pollCount += 1;
    if (provider === 'hero') {
      const result = await client.fetchActivationStatus(key, activation.activationId);
      smsSession.poll.lastStatus = result.text;
      if (result.code) {
        smsSession.poll.status = 'received';
        smsSession.poll.code = result.code;
        stopSmsPolling();
      }
    } else {
      const order = await client.fetchOrder(key, activation.orderId);
      smsSession.poll.lastStatus = order?.status || 'unknown';
      if (order?.phoneNumber) activation.phoneNumber = order.phoneNumber;
      if (order?.amountCents) activation.amountCents = order.amountCents;
      if (order?.status === 'completed') {
        const raw = String(order.smsCode || order.smsContent || '');
        smsSession.poll.code = raw.match(/\b\d{4,8}\b/)?.[0] || raw;
        smsSession.poll.status = 'received';
        stopSmsPolling();
      } else if (['expired', 'failed', 'cancelled'].includes(order?.status)) {
        smsSession.poll.status = 'error';
        smsSession.poll.error = order.errorMessage || `订单已${order.status === 'expired' ? '过期' : order.status === 'failed' ? '失败' : '取消'}`;
        stopSmsPolling();
      }
    }
    if (smsSession && Date.now() - smsSession.poll.startedAt >= client.POLL_TIMEOUT_MS) {
      smsSession.poll.status = 'timeout';
      stopSmsPolling();
    }
    if (smsSession) await store.saveSmsSession(smsSession);
    broadcastSms();
  } catch (error) {
    if (smsSession) {
      smsSession.poll.status = 'error';
      smsSession.poll.error = clean(error.message || error) || '短信轮询失败。';
      stopSmsPolling();
      await store.saveSmsSession(smsSession);
      broadcastSms();
    }
  } finally {
    smsPollBusy = false;
  }
}

function startSmsPolling() {
  stopSmsPolling();
  smsPollTimer = setInterval(() => pollSmsOnce(), smsClient(smsSession.provider).POLL_INTERVAL_MS);
  pollSmsOnce();
}

async function smsBalance(provider) {
  const settings = await smsSettings();
  const key = smsApiKey(settings, provider);
  const result = await smsClient(provider).fetchBalance(key);
  return provider === 'doge'
    ? { provider, balance: Number(result.balanceCents) / 100, currency: result.currency || 'USD' }
    : { provider, balance: Number(result), currency: 'USD' };
}

async function acquireSms(provider, countryValue) {
  if (!['hero', 'doge'].includes(provider)) throw new Error('不支持的短信平台。');
  const settings = await smsSettings();
  const key = smsApiKey(settings, provider);
  const client = smsClient(provider);
  const country = client.COUNTRY_CANDIDATES.find((item) => String(item.id ?? item.code) === String(countryValue));
  if (!country) throw new Error('请选择有效的国家。');
  stopSmsPolling();
  if (smsSession) await finishSms('cancel', true);
  let activation;
  if (provider === 'hero') {
    activation = await client.acquireNumberForCountry(key, country);
  } else {
    const priced = await client.fetchCountryPrice(key, country);
    if (!priced) throw new Error(`${country.label} 当前无可用价格，请切换国家或稍后重试。`);
    const order = await client.createOrder(key, country, client.MAX_PRICE_CENTS);
    activation = {
      ...order,
      countryCode: country.code,
      countryLabel: country.label,
      serviceCode: client.SERVICE_CODE,
      serviceLabel: client.SERVICE_LABEL,
      priceCents: priced.priceCents,
    };
  }
  smsSession = {
    provider,
    activation,
    poll: { status: 'polling', startedAt: Date.now(), pollCount: 0, lastStatus: '', code: '', error: '' },
  };
  await store.saveSmsSession(smsSession);
  broadcastSms();
  startSmsPolling();
  return publicSmsSession();
}

async function finishSms(action, silent = false) {
  if (!smsSession) return { ok: true };
  const session = smsSession;
  const settings = await smsSettings();
  const key = smsApiKey(settings, session.provider);
  stopSmsPolling();
  if (action === 'finish' && session.provider === 'hero') {
    await HeroSmsClient.setActivationStatus(key, session.activation.activationId, HeroSmsClient.STATUS_FINISH);
  } else if (action === 'cancel' && session.provider === 'hero') {
    await HeroSmsClient.closeActivation(key, session.activation.activationId, HeroSmsClient.STATUS_CANCEL);
  } else if (action === 'cancel' && session.provider === 'doge') {
    await DogeSmsClient.cancelOrder(key, session.activation.orderId);
  }
  smsSession = null;
  await store.saveSmsSession(null);
  broadcastSms();
  if (!silent) return { ok: true };
  return { ok: true };
}

async function retrySms() {
  if (!smsSession) throw new Error('当前没有可替换的短信订单。');
  const { provider, activation } = smsSession;
  return acquireSms(provider, provider === 'doge' ? activation.countryCode : activation.countryId);
}

function cpaAccount(account, settings) {
  if (!account) return null;
  return { ...account, cpaUrl: settings.cpaUrl || account.cpaUrl || '', cpaAdminKey: settings.cpaAdminKey || account.cpaAdminKey || '', cpaManagementKey: settings.cpaManagementKey || account.cpaManagementKey || '' };
}

function callbackHtml(message) {
  return `<!doctype html><meta charset="utf-8"><title>Auto OAuth</title><style>body{font:16px system-ui;padding:48px;color:#172033;background:#f5f7fb}main{max-width:520px;margin:auto;background:#fff;padding:32px;border-radius:16px;box-shadow:0 12px 40px #1720331a}</style><main><h1>授权回调已收到</h1><p>${message}</p><p>可以返回 Electron 应用查看状态。</p></main>`;
}

async function handleCallback(url) {
  if (!currentRun) return;
  const callback = new URL(url);
  const code = clean(callback.searchParams.get('code'));
  const state = clean(callback.searchParams.get('state'));
  const error = clean(callback.searchParams.get('error'));
  if (error) throw new Error(`OAuth 返回错误：${error}`);
  if (!code || !state) throw new Error('OAuth 回调缺少 code 或 state。');
  if (currentRun.state && currentRun.state !== state) throw new Error('OAuth state 不匹配，已停止提交。');

  const run = currentRun;
  const account = cpaAccount(await store.getWithSecrets(run.accountId), await store.getSettingsWithSecrets());
  if (!account) throw new Error('授权账号已不存在。');
  await setStatus('working', '已收到 OAuth 回调，正在提交 CPA...', 'submit');
  await submitCallback(account, callback.toString());
  await store.updateStatus(run.accountId, {
    status: '已授权',
    lastError: '',
    lastAuthorizedAt: new Date().toISOString(),
  });
  await setStatus('success', 'CPA 授权完成。', 'done');
  await broadcastAccounts();
  const completedStatus = {
    accountId: run.accountId,
    email: run.email,
    phase: 'done',
    type: 'success',
    message: 'CPA 授权完成。',
    startedAt: run.startedAt,
  };
  currentRun = null;
  if (authWindow && !authWindow.isDestroyed()) authWindow.close();
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('auth:status', completedStatus);
}

async function handleCallbackRequest(request, response) {
  const requestUrl = new URL(request.url || '/', `http://${CALLBACK_HOST}:${CALLBACK_PORT}`);
  if (requestUrl.pathname !== CALLBACK_PATH) {
    response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    response.end('Not found');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  response.end(callbackHtml('正在由 Electron 提交授权结果，请稍候。'));
  try {
    await handleCallback(requestUrl.toString());
  } catch (error) {
    await failCurrentRun(error);
  }
}

function startCallbackServer() {
  callbackServer = http.createServer((request, response) => {
    handleCallbackRequest(request, response).catch((error) => {
      response.destroy(error);
    });
  });
  callbackServer.on('error', (error) => {
    if (error.code === 'EADDRINUSE') {
      console.error(`OAuth 回调端口 ${CALLBACK_PORT} 已被占用。`);
    } else {
      console.error('OAuth 回调服务异常：', error);
    }
  });
  callbackServer.listen(CALLBACK_PORT, CALLBACK_HOST);
}

async function failCurrentRun(error) {
  const message = clean(error?.message || error) || '授权失败。';
  if (currentRun) {
    await store.updateStatus(currentRun.accountId, { status: '授权失败', lastError: message });
    await setStatus('error', message, currentRun.phase || 'submit');
    await broadcastAccounts();
  }
}

async function runAutomation() {
  if (!authWindow || authWindow.isDestroyed() || !currentRun) return;
  const account = await store.getWithSecrets(currentRun.accountId);
  if (!account) return;
  const payload = JSON.stringify({ email: account.email, password: account.password });
  const script = `${automationSource}\nwindow.startAutoOauth(${payload});`;
  try {
    await authWindow.webContents.executeJavaScript(script, true);
  } catch (error) {
    await failCurrentRun(error);
  }
}

async function createAuthWindow(account, auth) {
  const partition = `persist:auto-oauth-${account.id}`;
  authWindow = new BrowserWindow({
    width: 500,
    height: 780,
    minWidth: 420,
    minHeight: 640,
    title: `授权 ${account.email}`,
    show: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, 'auth-preload.js'),
      partition,
    },
  });
  authWindow.on('closed', async () => {
    authWindow = null;
    if (currentRun) {
      await store.updateStatus(currentRun.accountId, { status: '已取消', lastError: '' });
      currentRun = null;
      broadcastStatus();
      await broadcastAccounts();
    }
  });
  authWindow.webContents.on('dom-ready', runAutomation);
  authWindow.webContents.on('did-finish-load', runAutomation);
  await authWindow.loadURL(auth.authUrl);
}

async function startAuthorization(accountId) {
  if (currentRun) throw new Error('已有账号正在授权，请完成或取消当前任务。');
  const account = cpaAccount(await store.getWithSecrets(accountId), await store.getSettingsWithSecrets());
  if (!account) throw new Error('账号不存在。');
  if (!account.email || !account.password) throw new Error('请先填写账号邮箱和密码。');
  if (!account.cpaUrl || (!account.cpaAdminKey && !account.cpaManagementKey)) {
    throw new Error('请先填写 CPA 地址和面板密钥。');
  }
  currentRun = {
    accountId,
    email: account.email,
    phase: 'request',
    type: 'working',
    message: '正在请求 CPA OAuth 授权地址...',
    startedAt: Date.now(),
    state: '',
  };
  await store.updateStatus(accountId, { status: '授权中', lastError: '' });
  broadcastStatus();
  await broadcastAccounts();
  try {
    const auth = await requestAuthUrl(account);
    if (!currentRun) return;
    currentRun.state = auth.state;
    currentRun.origin = auth.origin;
    await setStatus('working', '正在打开 OpenAI 授权窗口...', 'account');
    await createAuthWindow(account, auth);
    return publicRun();
  } catch (error) {
    await failCurrentRun(error);
    currentRun = null;
    broadcastStatus();
    throw error;
  }
}

async function cancelAuthorization() {
  if (!currentRun) return { ok: true };
  if (authWindow && !authWindow.isDestroyed()) authWindow.close();
  else {
    await store.updateStatus(currentRun.accountId, { status: '已取消', lastError: '' });
    currentRun = null;
    broadcastStatus();
    await broadcastAccounts();
  }
  return { ok: true };
}

async function submitCode(code) {
  const value = clean(code);
  if (!value) throw new Error('验证码不能为空。');
  if (!authWindow || authWindow.isDestroyed() || !currentRun) throw new Error('当前没有正在运行的授权任务。');
  const detail = JSON.stringify(value);
  await authWindow.webContents.executeJavaScript(`window.dispatchEvent(new CustomEvent('auto-oauth-code', { detail: ${detail} }));`, true);
  await setStatus('working', '已发送验证码，等待授权页继续...', 'code');
  return { ok: true };
}

function registerIpc() {
  ipcMain.handle('accounts:list', () => store.list());
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:save', async (_event, input) => store.saveSettings(input));
  ipcMain.handle('accounts:save', async (_event, input) => {
    const account = await store.save(input);
    await broadcastAccounts();
    return account;
  });
  ipcMain.handle('accounts:delete', async (_event, id) => {
    if (currentRun?.accountId === id) throw new Error('当前账号正在授权，不能删除。');
    await store.remove(id);
    await broadcastAccounts();
    return { ok: true };
  });
  ipcMain.handle('cpa:set-priority', async (_event, id) => {
    try {
      const account = cpaAccount(await store.getWithSecrets(id), await store.getSettingsWithSecrets());
      if (!account) throw new Error('账号不存在。');
      if (currentRun) throw new Error('请在授权任务结束后再设置优先级。');
      await setCredentialPriority(account);
      return { ok: true };
    } catch (error) {
      return { ok: false, message: error.name === 'TimeoutError' ? 'CPA 请求超时，请在面板核对设置结果。' : error.message };
    }
  });
  ipcMain.handle('auth:start', (_event, id) => startAuthorization(id));
  ipcMain.handle('auth:cancel', () => cancelAuthorization());
  ipcMain.handle('auth:submit-code', (_event, code) => submitCode(code));
  ipcMain.handle('sms:state', () => publicSmsSession());
  ipcMain.handle('sms:balance', (_event, provider) => smsBalance(provider));
  ipcMain.handle('sms:acquire', (_event, provider, country) => acquireSms(provider, country));
  ipcMain.handle('sms:finish', (_event, action) => finishSms(action));
  ipcMain.handle('sms:retry', () => retrySms());
  ipcMain.on('auth:event', async (event, data = {}) => {
    if (!currentRun || !authWindow || event.sender !== authWindow.webContents) return;
    if (data.type === 'phase') {
      const phase = clean(data.payload?.phase);
      if (phase) {
        currentRun.phase = phase;
        await setStatus('working', `授权处理中：${phase}`, phase);
      }
    } else if (data.type === 'started') {
      await setStatus('working', '授权窗口已打开，正在识别登录页面...', 'account');
    } else if (data.type === 'code-submitted') {
      await setStatus('working', '验证码已提交，等待页面继续...', 'code');
    } else if (data.type === 'error') {
      await setStatus('error', clean(data.payload?.message) || '页面自动化失败。', currentRun.phase);
    }
  });
}

async function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1180,
    height: 820,
    minWidth: 920,
    minHeight: 680,
    title: 'Auto OAuth Desktop',
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js'),
    },
  });
  await mainWindow.loadFile(path.join(__dirname, 'index.html'));
}

app.whenReady().then(async () => {
  store = new AccountStore(path.join(app.getPath('userData'), 'accounts.json'));
  await store.load();
  automationSource = await fs.readFile(path.join(__dirname, 'auth-automation.js'), 'utf8');
  registerIpc();
  startCallbackServer();
  await createMainWindow();
  smsSession = store.getSmsSession();
  if (smsSession?.poll?.status === 'polling') startSmsPolling();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
  stopSmsPolling();
  if (callbackServer) callbackServer.close();
});

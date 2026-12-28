const api = window.electronAPI;
const state = { accounts: [], selectedId: '', run: null, settingCpaPriority: false, logs: [], settings: null, sms: null, smsProvider: 'hero' };
const fields = {
  label: document.querySelector('#label'),
  email: document.querySelector('#email'),
  password: document.querySelector('#password'),
  twoFactorUrl: document.querySelector('#two-factor-url'),
  cpaUrl: document.querySelector('#settings-cpa-url'),
  cpaAdminKey: document.querySelector('#settings-cpa-admin-key'),
  cpaManagementKey: document.querySelector('#settings-cpa-management-key'),
  heroSmsApiKey: document.querySelector('#settings-hero-api-key'),
  dogeSmsApiKey: document.querySelector('#settings-doge-api-key'),
};

function escapeHtml(value) {
  return String(value || '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
}

function selectedAccount() {
  return state.accounts.find((account) => account.id === state.selectedId) || null;
}

function addLog(type, message) {
  state.logs.unshift({ type, message, time: new Date() });
  state.logs = state.logs.slice(0, 80);
  renderLogs();
}

function accountStatusTone(status) {
  const text = String(status || '');
  if (/已授权|成功|完成/.test(text)) return 'success';
  if (/失败|错误|异常/.test(text)) return 'error';
  if (/进行|授权中|等待|处理/.test(text)) return 'working';
  return 'idle';
}

function accountInitial(account) {
  const source = String(account.label || account.email || '?').trim();
  return source.slice(0, 1).toUpperCase() || '?';
}

function logTypeLabel(type) {
  return { success: '成功', working: '执行中', error: '失败' }[type] || type || '记录';
}

function renderLogs() {
  const container = document.querySelector('#activity-log');
  if (!state.logs.length) {
    container.innerHTML = '<div class="empty-state">暂无运行记录。</div>';
    return;
  }
  container.innerHTML = state.logs.map((entry) => `<div class="log-item ${escapeHtml(entry.type)}"><time>${entry.time.toLocaleString()}</time><span class="log-type">${escapeHtml(logTypeLabel(entry.type))}</span><span class="log-text">${escapeHtml(entry.message)}</span></div>`).join('');
}

function renderAccounts() {
  const list = document.querySelector('#account-list');
  document.querySelector('#account-count').textContent = String(state.accounts.length);
  document.querySelector('#empty-state').classList.toggle('hidden', state.accounts.length > 0);
  list.innerHTML = state.accounts.map((account) => `<button class="account-row ${account.id === state.selectedId ? 'selected' : ''}" data-id="${escapeHtml(account.id)}" type="button">
      <span class="account-avatar" aria-hidden="true">${escapeHtml(accountInitial(account))}</span>
      <span class="account-info">
        <strong>${escapeHtml(account.label || account.email || '未命名账号')}</strong>
        <small>${escapeHtml(account.email || '未填写邮箱')}</small>
        <span class="account-pwd-tag ${account.hasPassword ? 'is-saved' : ''}">${account.hasPassword ? '已存密码' : '待填密码'}</span>
      </span>
    </button>`).join('');
  list.querySelectorAll('[data-id]').forEach((button) => button.addEventListener('click', () => selectAccount(button.dataset.id)));
  updateButtons();
}

function renderEditor() {
  const account = selectedAccount();
  document.querySelector('#editor-title').textContent = account ? '编辑账号' : '新增账号';
  const statusEl = document.querySelector('#account-status');
  statusEl.textContent = account?.status || '未保存';
  const tone = account ? accountStatusTone(account.status) : 'idle';
  statusEl.className = `status-pill ${tone === 'idle' ? '' : tone}`;
  fields.label.value = account?.label || '';
  fields.email.value = account?.email || '';
  fields.password.value = account?.password || '';
  fields.password.placeholder = '请输入密码';
  fields.twoFactorUrl.value = account?.twoFactorUrl || '';
}

function renderSettings() {
  const settings = state.settings || {};
  fields.cpaUrl.value = settings.cpaUrl || '';
  fields.cpaAdminKey.value = settings.cpaAdminKey || '';
  fields.cpaManagementKey.value = settings.cpaManagementKey || '';
  fields.heroSmsApiKey.value = settings.heroSmsApiKey || '';
  fields.dogeSmsApiKey.value = settings.dogeSmsApiKey || '';
  const hasSaved = Boolean(settings.cpaUrl || settings.cpaAdminKey || settings.cpaManagementKey || settings.heroSmsApiKey || settings.dogeSmsApiKey);
  const statusEl = document.querySelector('#settings-status');
  statusEl.textContent = hasSaved ? '已保存' : '未保存';
  statusEl.className = `status-pill ${hasSaved ? 'success' : ''}`;
}

function setPage(page) {
  const settings = page === 'settings';
  document.body.classList.toggle('settings-page', settings);
  document.querySelector('.layout').classList.toggle('settings-mode', settings);
  document.querySelector('#page-accounts').classList.toggle('active', !settings);
  document.querySelector('#page-settings').classList.toggle('active', settings);
  document.querySelector('#page-accounts').setAttribute('aria-current', settings ? 'false' : 'page');
  document.querySelector('#page-settings').setAttribute('aria-current', settings ? 'page' : 'false');
}

function renderRun() {
  const run = state.run;
  const badge = document.querySelector('#run-badge');
  badge.textContent = run?.type === 'working' ? '进行中' : run?.type === 'success' ? '完成' : run?.type === 'error' ? '失败' : '空闲';
  badge.className = `status-pill ${run?.type || ''}`;
  document.querySelector('#run-account').textContent = run?.email || '未选择';
  document.querySelector('#run-phase').textContent = run?.phase || '等待开始';
  document.querySelector('#run-time').textContent = run ? new Date().toLocaleTimeString() : '—';
  document.querySelector('#run-message').textContent = run?.message || '选择账号并保存后，可以开始 CPA 授权。';
  document.querySelector('#code-box').classList.toggle('hidden', !run || !['code', 'phone'].includes(run.phase));
  updateButtons();
}

function updateButtons() {
  const account = selectedAccount();
  const running = Boolean(state.run?.type === 'working');
  document.querySelector('#start-auth').disabled = !account || running || state.settingCpaPriority;
  document.querySelector('#set-cpa-priority').disabled = !account?.email || running || state.settingCpaPriority;
  document.querySelector('#cancel-auth').disabled = !running;
  document.querySelector('#delete-account').disabled = !account || running;
}

function selectAccount(id) {
  state.selectedId = id;
  renderAccounts();
  renderEditor();
}

function clearEditor() {
  state.selectedId = '';
  renderAccounts();
  renderEditor();
}

async function refreshAccounts() {
  state.accounts = await api.listAccounts();
  if (state.selectedId && !state.accounts.some((account) => account.id === state.selectedId)) state.selectedId = '';
  if (!state.selectedId && state.accounts[0]) state.selectedId = state.accounts[0].id;
  renderAccounts();
  renderEditor();
}

document.querySelector('#page-accounts').addEventListener('click', () => setPage('accounts'));
document.querySelector('#page-settings').addEventListener('click', () => setPage('settings'));
document.querySelector('#new-account').addEventListener('click', () => { setPage('accounts'); clearEditor(); });
document.querySelector('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    state.settings = await api.saveSettings({
      cpaUrl: fields.cpaUrl.value,
      cpaAdminKey: fields.cpaAdminKey.value,
      cpaManagementKey: fields.cpaManagementKey.value,
      heroSmsApiKey: fields.heroSmsApiKey.value,
      dogeSmsApiKey: fields.dogeSmsApiKey.value,
    });
    renderSettings();
    document.querySelector('#settings-status').textContent = '已保存';
    addLog('success', '已保存统一服务设置。');
  } catch (error) {
    addLog('error', error.message || '保存统一设置失败。');
  }
});
document.querySelector('#account-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  try {
    const saved = await api.saveAccount({
      id: state.selectedId || undefined,
      label: fields.label.value,
      email: fields.email.value,
      password: fields.password.value,
      twoFactorUrl: fields.twoFactorUrl.value,
    });
    state.selectedId = saved.id;
    await refreshAccounts();
    addLog('success', `已保存账号 ${saved.email || saved.label}。`);
  } catch (error) {
    addLog('error', error.message || '保存账号失败。');
  }
});

document.querySelector('#delete-account').addEventListener('click', async () => {
  const account = selectedAccount();
  if (!account || !window.confirm(`确定删除账号 ${account.email || account.label}？`)) return;
  try {
    await api.deleteAccount(account.id);
    clearEditor();
    await refreshAccounts();
    addLog('success', '账号已删除。');
  } catch (error) {
    addLog('error', error.message || '删除账号失败。');
  }
});

document.querySelector('#start-auth').addEventListener('click', async () => {
  const account = selectedAccount();
  if (!account) return;
  try {
    await api.startAuthorization(account.id);
    addLog('working', `已启动 ${account.email} 的授权任务。`);
  } catch (error) {
    addLog('error', error.message || '启动授权失败。');
  }
});

document.querySelector('#set-cpa-priority').addEventListener('click', async () => {
  const account = selectedAccount();
  if (!account?.email || state.settingCpaPriority) return;
  const message = document.querySelector('#run-message');
  state.settingCpaPriority = true;
  updateButtons();
  message.textContent = `正在查询 ${account.email} 的 CPA 凭证…`;
  try {
    const result = await api.setCpaPriority(account.id);
    if (!result.ok) throw new Error(result.message);
    message.textContent = `${account.email}：已设置 CPA 优先级 100、权重 10。`;
    addLog('success', message.textContent);
  } catch (error) {
    message.textContent = `${account.email}：${error.message || '设置 CPA 优先级失败。'}`;
    addLog('error', message.textContent);
  } finally {
    state.settingCpaPriority = false;
    updateButtons();
  }
});

document.querySelector('#cancel-auth').addEventListener('click', async () => {
  try {
    await api.cancelAuthorization();
    addLog('success', '授权任务已取消。');
  } catch (error) {
    addLog('error', error.message || '取消任务失败。');
  }
});

document.querySelector('#submit-code').addEventListener('click', async () => {
  try {
    await api.submitCode(document.querySelector('#one-time-code').value);
    document.querySelector('#one-time-code').value = '';
    addLog('working', '验证码已发送到授权窗口。');
  } catch (error) {
    addLog('error', error.message || '提交验证码失败。');
  }
});

document.querySelector('#clear-log').addEventListener('click', () => {
  state.logs = [];
  renderLogs();
});

api.onStatus((status) => {
  state.run = status;
  renderRun();
  if (status?.message) addLog(status.type || 'working', status.message);
  refreshAccounts().catch(() => {});
});

function smsCountryValue(provider) {
  return provider === 'doge' ? 'US' : '187';
}

function renderSmsCountries() {
  const select = document.querySelector('#sms-country');
  const countries = state.smsProvider === 'doge'
    ? [['US', '美国'], ['GB', '英国'], ['VN', '越南'], ['TH', '泰国'], ['ID', '印度尼西亚'], ['JP', '日本'], ['DE', '德国'], ['FR', '法国']]
    : [['187', '美国'], ['16', '英国'], ['10', '越南'], ['52', '泰国'], ['6', '印度尼西亚'], ['151', '日本'], ['43', '德国'], ['73', '法国']];
  select.innerHTML = countries.map(([value, label]) => `<option value="${value}">${label}</option>`).join('');
  select.value = state.sms?.activation?.countryCode || state.sms?.activation?.countryId || smsCountryValue(state.smsProvider);
}

function renderSms() {
  renderSmsCountries();
  const session = state.sms;
  const pill = document.querySelector('#sms-status-pill');
  const message = document.querySelector('#sms-message');
  const box = document.querySelector('#sms-session');
  const active = Boolean(session?.activation);
  const poll = session?.poll || {};
  pill.textContent = !active ? '空闲' : poll.status === 'received' ? '已收到验证码' : poll.status === 'error' || poll.status === 'timeout' ? '异常' : '进行中';
  pill.className = `status-pill ${poll.status === 'received' ? 'success' : poll.status === 'error' || poll.status === 'timeout' ? 'error' : active ? 'working' : ''}`;
  if (!active) {
    box.className = 'sms-session empty-state';
    box.textContent = '还没有短信订单。';
    message.textContent = '填写对应平台 API Key 后可以获取号码。';
  } else {
    const activation = session.activation;
    box.className = 'sms-session';
    box.innerHTML = `<div class="sms-detail-grid">
      <div class="sms-detail-item">
        <span class="sms-detail-label">接码平台</span>
        <span class="sms-detail-value">${session.provider === 'doge' ? 'DogeSMS' : 'HeroSMS'}</span>
      </div>
      <div class="sms-detail-item">
        <span class="sms-detail-label">国家 / 地区</span>
        <span class="sms-detail-value">${escapeHtml(activation.countryLabel || '—')}</span>
      </div>
      <div class="sms-detail-item">
        <span class="sms-detail-label">临时号码</span>
        <div class="sms-detail-value-row">
          <span class="sms-detail-value mono">${escapeHtml(activation.phoneNumber || '等待平台分配')}</span>
          <button class="copy-chip" data-copy-value="${escapeHtml(activation.phoneNumber || '')}" type="button">复制</button>
        </div>
      </div>
      <div class="sms-detail-item">
        <span class="sms-detail-label">短信验证码</span>
        <div class="sms-detail-value-row">
          <span class="sms-detail-value mono ${poll.code ? 'code-highlight' : ''}">${escapeHtml(poll.code || '等待短信')}</span>
          <button class="copy-chip" data-copy-value="${escapeHtml(poll.code || '')}" type="button">复制</button>
        </div>
      </div>
      <div class="sms-detail-item wide">
        <span class="sms-detail-label">当前状态</span>
        <span class="sms-detail-value">${escapeHtml(poll.lastStatus || poll.status || '等待首次查询')}</span>
      </div>
    </div>`;
    message.textContent = poll.error || (poll.code ? '验证码已收到，请复制使用。' : `正在轮询验证码，已查询 ${poll.pollCount || 0} 次。`);
  }
  document.querySelector('#sms-retry').disabled = !active;
  document.querySelector('#sms-finish').disabled = !active;
  document.querySelector('#sms-cancel').disabled = !active;
  document.querySelector('#sms-acquire').textContent = active ? '换号' : '获取号码';
  document.querySelectorAll('.sms-provider').forEach((button) => button.classList.toggle('active', button.dataset.provider === state.smsProvider));
}

document.querySelector('#sms-session').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-copy-value]');
  const value = button?.dataset.copyValue;
  if (!value) return;
  await navigator.clipboard.writeText(value);
  document.querySelector('#sms-message').textContent = '已复制到剪贴板。';
});

document.querySelectorAll('.sms-provider').forEach((button) => button.addEventListener('click', () => {
  state.smsProvider = button.dataset.provider;
  renderSms();
}));
document.querySelector('#sms-balance').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const output = document.querySelector('#sms-balance-result');
  const provider = state.smsProvider;
  const name = provider === 'doge' ? 'DogeSMS' : 'HeroSMS';
  button.disabled = true;
  button.textContent = '查询中…';
  output.textContent = `正在查询 ${name} 余额…`;
  try {
    const { balance, currency } = await api.smsBalance(provider);
    const message = `${name} 余额：${balance} ${currency}`;
    output.textContent = message;
    addLog('success', message);
  } catch (error) {
    const detail = error.message?.replace(/^Error invoking remote method 'sms:balance': (?:Error: )?/, '');
    const reason = detail?.split(' | 原始响应：', 1)[0] || '查询余额失败。';
    const message = `${name}：${reason}`;
    output.textContent = message;
    addLog('error', message);
  } finally {
    button.textContent = '查余额';
    button.disabled = false;
  }
});
document.querySelector('#sms-acquire').addEventListener('click', async () => {
  try { state.sms = await api.acquireSms(state.smsProvider, document.querySelector('#sms-country').value); renderSms(); addLog('working', '已创建短信订单。'); }
  catch (error) { addLog('error', error.message || '获取号码失败。'); }
});
document.querySelector('#sms-retry').addEventListener('click', async () => {
  try { state.sms = await api.retrySms(); renderSms(); addLog('working', '已换号重试。'); }
  catch (error) { addLog('error', error.message || '换号失败。'); }
});
document.querySelector('#sms-finish').addEventListener('click', async () => {
  try { await api.finishSms('finish'); state.sms = null; renderSms(); addLog('success', '短信订单已完成。'); }
  catch (error) { addLog('error', error.message || '完成订单失败。'); }
});
document.querySelector('#sms-cancel').addEventListener('click', async () => {
  try { await api.finishSms('cancel'); state.sms = null; renderSms(); addLog('success', '短信订单已取消。'); }
  catch (error) { addLog('error', error.message || '取消订单失败。'); }
});
api.onAccounts((accounts) => { state.accounts = accounts; renderAccounts(); renderEditor(); });
api.onSms((session) => { state.sms = session; renderSms(); });

Promise.all([api.getSettings(), api.getSmsState()]).then(([settings, sms]) => {
  state.settings = settings;
  state.sms = sms;
  renderSettings();
  renderSms();
}).catch((error) => addLog('error', error.message || '读取应用设置失败。'));

setPage('accounts');
renderLogs();
refreshAccounts().catch((error) => addLog('error', error.message || '读取账号失败。'));

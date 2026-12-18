const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeStorage } = require('electron');

function clean(value = '') {
  return String(value || '').trim();
}

function createId() {
  return crypto.randomUUID();
}

async function decryptSecret(value) {
  const stored = String(value || '');
  if (!stored) return '';
  if (stored.startsWith('enc:')) {
    if (!safeStorage) throw new Error('当前运行环境无法解密账号密钥。');
    return safeStorage.decryptStringAsync
      ? safeStorage.decryptStringAsync(Buffer.from(stored.slice(4), 'base64'))
      : safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
  }
  if (stored.startsWith('plain:')) return Buffer.from(stored.slice(6), 'base64').toString('utf8');
  return stored;
}

function publicAccount(account) {
  return {
    id: account.id,
    label: account.label,
    email: account.email,
    twoFactorUrl: account.twoFactorUrl,
    password: account.password || '',
    hasPassword: Boolean(account.password),
    status: account.status,
    lastError: account.lastError,
    lastAuthorizedAt: account.lastAuthorizedAt,
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
  };
}

function publicSettings(settings) {
  return {
    cpaUrl: settings.cpaUrl || '',
    cpaAdminKey: settings.cpaAdminKey || '',
    cpaManagementKey: settings.cpaManagementKey || '',
    heroSmsApiKey: settings.heroSmsApiKey || '',
    dogeSmsApiKey: settings.dogeSmsApiKey || '',
  };
}

class AccountStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.accounts = [];
    this.settings = {
      cpaUrl: '',
      cpaAdminKey: '',
      cpaManagementKey: '',
      heroSmsApiKey: '',
      dogeSmsApiKey: '',
      smsSession: null,
    };
  }

  async load() {
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this.accounts = Array.isArray(parsed.accounts) ? parsed.accounts : [];
      this.settings = { ...this.settings, ...(parsed.settings || {}) };
      let changed = Number(parsed.version || 0) < 3;
      for (const [plainKey, secretKey] of [
        ['cpaAdminKey', 'cpaAdminKeySecret'],
        ['cpaManagementKey', 'cpaManagementKeySecret'],
        ['heroSmsApiKey', 'heroSmsApiKeySecret'],
        ['dogeSmsApiKey', 'dogeSmsApiKeySecret'],
      ]) {
        if (!this.settings[plainKey] && this.settings[secretKey]) {
          this.settings[plainKey] = await decryptSecret(this.settings[secretKey]);
        }
        if (Object.hasOwn(this.settings, secretKey)) {
          delete this.settings[secretKey];
          changed = true;
        }
      }
      for (const account of this.accounts) {
        if (!account.password && account.passwordSecret) account.password = await decryptSecret(account.passwordSecret);
        if (Object.hasOwn(account, 'passwordSecret')) {
          delete account.passwordSecret;
          changed = true;
        }
      }
      const legacy = this.accounts
        .filter((account) => account.cpaUrl || account.cpaAdminKey || account.cpaManagementKey || account.cpaAdminKeySecret || account.cpaManagementKeySecret)
        .sort((left, right) => String(right.updatedAt || '').localeCompare(String(left.updatedAt || '')))[0];
      if (legacy && (!this.settings.cpaUrl && !this.settings.cpaAdminKey && !this.settings.cpaManagementKey)) {
        this.settings.cpaUrl = legacy.cpaUrl || '';
        this.settings.cpaAdminKey = legacy.cpaAdminKey || await decryptSecret(legacy.cpaAdminKeySecret || '');
        this.settings.cpaManagementKey = legacy.cpaManagementKey || await decryptSecret(legacy.cpaManagementKeySecret || '');
        changed = true;
      }
      this.accounts.forEach((account) => {
        for (const key of ['cpaUrl', 'cpaAdminKey', 'cpaManagementKey', 'cpaAdminKeySecret', 'cpaManagementKeySecret']) {
          if (Object.hasOwn(account, key)) {
            delete account[key];
            changed = true;
          }
        }
      });
      if (changed) await this.persist();
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.accounts = [];
      await this.persist();
    }
    return this.accounts;
  }

  async persist() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });
    const temporaryPath = `${this.filePath}.tmp`;
    await fs.writeFile(temporaryPath, `${JSON.stringify({ version: 3, settings: this.settings, accounts: this.accounts }, null, 2)}\n`, 'utf8');
    await fs.rename(temporaryPath, this.filePath);
  }

  async list() {
    return [...this.accounts]
      .reverse()
      .sort((left, right) => (Date.parse(right.createdAt) || 0) - (Date.parse(left.createdAt) || 0))
      .map(publicAccount);
  }

  async getSettings() {
    return publicSettings(this.settings);
  }

  async getSettingsWithSecrets() {
    return { ...this.settings };
  }

  getSmsSession() {
    return this.settings.smsSession || null;
  }

  async saveSmsSession(session) {
    this.settings.smsSession = session || null;
    await this.persist();
  }

  async saveSettings(input = {}) {
    const values = {
      cpaUrl: clean(input.cpaUrl),
      cpaAdminKey: String(input.cpaAdminKey || ''),
      cpaManagementKey: String(input.cpaManagementKey || ''),
      heroSmsApiKey: String(input.heroSmsApiKey || ''),
      dogeSmsApiKey: String(input.dogeSmsApiKey || ''),
    };
    Object.assign(this.settings, values);
    await this.persist();
    return publicSettings(this.settings);
  }

  get(id) {
    return this.accounts.find((account) => account.id === id) || null;
  }

  async getWithSecrets(id) {
    const account = this.get(id);
    if (!account) return null;
    return {
      ...account,
      password: account.password || '',
      cpaAdminKey: account.cpaAdminKey || '',
      cpaManagementKey: account.cpaManagementKey || '',
    };
  }

  async save(input = {}) {
    const now = new Date().toISOString();
    const existing = input.id ? this.get(input.id) : null;
    const account = existing || {
      id: createId(),
      createdAt: now,
      status: '未授权',
      lastError: '',
      lastAuthorizedAt: '',
    };
    const password = String(input.password || '');
    account.label = clean(input.label) || clean(input.email) || '未命名账号';
    account.email = clean(input.email);
    account.twoFactorUrl = clean(input.twoFactorUrl);
    account.password = password;
    // 旧调用方仍可传入 CPA 字段，自动同步到应用级设置。
    if (Object.hasOwn(input, 'cpaUrl') || Object.hasOwn(input, 'cpaAdminKey') || Object.hasOwn(input, 'cpaManagementKey')) {
      await this.saveSettings(input);
    }
    account.updatedAt = now;
    if (!existing) this.accounts.push(account);
    await this.persist();
    return publicAccount(account);
  }

  async updateStatus(id, updates = {}) {
    const account = this.get(id);
    if (!account) throw new Error('账号不存在。');
    Object.assign(account, updates, { updatedAt: new Date().toISOString() });
    await this.persist();
    return publicAccount(account);
  }

  async remove(id) {
    const index = this.accounts.findIndex((account) => account.id === id);
    if (index < 0) throw new Error('账号不存在。');
    this.accounts.splice(index, 1);
    await this.persist();
  }
}

module.exports = { AccountStore, decryptSecret, publicAccount };

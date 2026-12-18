const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

function loadClient(filename, globalName, useRuntimeBridge = false) {
  const source = fs.readFileSync(path.join(__dirname, 'archive', filename), 'utf8');
  const context = {
    URL,
    URLSearchParams,
    AbortController,
    TextEncoder,
    TextDecoder,
    setTimeout,
    clearTimeout,
    fetch: global.fetch,
    crypto: webcrypto,
    console,
  };
  if (useRuntimeBridge) {
    context.chrome = {
      runtime: {
        sendMessage: async ({ payload }) => {
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), payload.timeoutMs || 20000);
          try {
            const response = await fetch(payload.url, {
              method: payload.method || 'GET',
              headers: payload.headers,
              body: payload.body === undefined ? undefined : JSON.stringify(payload.body),
              signal: controller.signal,
            });
            return { ok: response.ok, status: response.status, text: await response.text() };
          } finally {
            clearTimeout(timeout);
          }
        },
      },
    };
  }
  vm.runInNewContext(source, context, { filename });
  return context[globalName];
}

const HeroSmsClient = loadClient('hero-sms.js', 'HeroSmsClient');
const DogeSmsClient = loadClient('doge-sms.js', 'DogeSmsClient', true);

module.exports = { DogeSmsClient, HeroSmsClient };

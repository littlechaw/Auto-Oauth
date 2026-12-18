(() => {
  if (window.__autoOauthAutomationInstalled) return;
  window.__autoOauthAutomationInstalled = true;

  const visible = (element) => {
    if (!element) return false;
    const style = getComputedStyle(element);
    const rect = element.getBoundingClientRect();
    return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
  };

  const setValue = (element, value) => {
    const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
    descriptor?.set?.call(element, value);
    element.dispatchEvent(new Event('input', { bubbles: true }));
    element.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const submitNearestForm = (element) => {
    const form = element.closest('form');
    const submitter = form?.querySelector('button[type="submit"], input[type="submit"]');
    if (submitter && visible(submitter) && !submitter.disabled) {
      submitter.click();
      return true;
    }
    if (form?.requestSubmit) {
      form.requestSubmit();
      return true;
    }
    return false;
  };

  const emailInput = () => [...document.querySelectorAll('input')].find((input) => (
    visible(input) && !input.disabled && (input.type === 'email' || /email|邮箱|メール/i.test(`${input.name} ${input.autocomplete} ${input.placeholder} ${input.ariaLabel}`))
  ));

  const passwordInput = () => [...document.querySelectorAll('input[type="password"]')].find((input) => visible(input) && !input.disabled);

  const codeInputs = () => [...document.querySelectorAll('input')].filter((input) => (
    visible(input) && !input.disabled && (
      input.autocomplete === 'one-time-code'
      || /code|otp|verification|验证码|認証|確認/i.test(`${input.name} ${input.id} ${input.placeholder} ${input.ariaLabel}`)
      || (input.inputMode === 'numeric' && (Number(input.maxLength) === 1 || Number(input.maxLength) >= 4))
    )
  ));

  const fillCode = (rawCode) => {
    const code = String(rawCode || '').replace(/\s+/g, '');
    const inputs = codeInputs();
    if (!code || !inputs.length) return false;
    const split = inputs.filter((input) => Number(input.maxLength) === 1);
    if (split.length >= code.length) split.slice(0, code.length).forEach((input, index) => setValue(input, code[index]));
    else setValue(inputs.find((input) => Number(input.maxLength) !== 1) || inputs[0], code);
    submitNearestForm(inputs[0]);
    window.autoOauth?.report('code-submitted', { code });
    return true;
  };

  const clickAnotherAccount = () => {
    const pattern = /^(?:use\s+(?:another|a\s+different)\s+account|sign\s*in\s+with\s+(?:another|a\s+different)\s+account|other\s+account|登录(?:其他|另一|别的)账号|使用(?:其他|另一|别的)账号|其他账号|另一账号|别的账号)$/i;
    const entry = [...document.querySelectorAll('button, a, [role="button"], [role="link"]')].find((candidate) => (
      visible(candidate) && !candidate.disabled && pattern.test((candidate.textContent || '').trim())
    ));
    if (!entry) return false;
    entry.click();
    return true;
  };

  const clickConsent = () => {
    const pattern = /^(continue|authorize|allow|agree|继续|同意|允许|授权|承認|続ける)$/i;
    const button = [...document.querySelectorAll('button[type="submit"], [role="button"]')].find((candidate) => (
      visible(candidate) && !candidate.disabled && pattern.test((candidate.textContent || candidate.value || '').trim())
    ));
    if (!button) return false;
    button.click();
    return true;
  };

  let running = false;
  let codeListener;
  window.startAutoOauth = (payload = {}) => {
    if (running) return;
    running = true;
    const email = String(payload.email || '').trim();
    const password = String(payload.password || '');
    let reported = '';
    const report = (phase) => {
      if (phase === reported) return;
      reported = phase;
      window.autoOauth?.report('phase', { phase });
    };
    codeListener = (event) => fillCode(event.detail);
    window.addEventListener('auto-oauth-code', codeListener);
    const timer = setInterval(() => {
      try {
        if (codeInputs().length) {
          report('code');
          return;
        }
        if (clickAnotherAccount()) {
          report('account');
          return;
        }
        const passwordField = passwordInput();
        if (passwordField) {
          report('password');
          if (password && passwordField.value !== password) {
            setValue(passwordField, password);
            submitNearestForm(passwordField);
          }
          return;
        }
        const emailField = emailInput();
        if (emailField) {
          report('email');
          if (email && emailField.value !== email) {
            setValue(emailField, email);
            submitNearestForm(emailField);
          }
          return;
        }
        if (clickConsent()) report('consent');
      } catch (error) {
        window.autoOauth?.report('error', { message: error.message || String(error) });
      }
    }, 700);
    window.autoOauth?.report('started', {});
    setTimeout(() => {
      clearInterval(timer);
      window.removeEventListener('auto-oauth-code', codeListener);
      running = false;
    }, 180000);
  };
})();

/**
 * 福建理工大学教务系统高稳内置浏览器抓取引擎
 * - 100% 基于 Electron 原生 BrowserWindow（复用界面内核，零额外体积、零驱动下载、零外部浏览器端口冲突）
 * - 支持「校园网直连 / WebVPN」智能双通道：优先探测校内教务直连（jwxt.fjut.edu.cn + nids.fjut.edu.cn），
 *   连得上则跳过 WebVPN 极速直连，连不上自动无缝回退 WebVPN 通道
 * - 基于 dom-ready + 轮询感知替代慢速 did-finish-load，彻底解决静态资源慢导致的假超时
 * - 深度联动左下角置顶悬浮进度窗（HUD）：查询期间收起主窗口，实时推送步骤进度；遇验证码/滑块/弹窗/异常时在 HUD 就地展开操作条，完成后自动恢复主窗口结果页
 */
const { BrowserWindow, session, net } = require('electron');
const CreditLogic = require('../renderer/creditLogic');

const ROUTE_URLS = {
  direct: {
    mode: 'direct',
    label: '校园网直连',
    webvpnLogin: 'https://webvpn.fjut.edu.cn/users/sign_in',
    webvpnHome: 'https://webvpn.fjut.edu.cn/',
    jwxtSso: 'https://jwxt.fjut.edu.cn/sso/jziotlogin',
    courseList: 'https://jwxt.fjut.edu.cn/jwglxt/xkcx/xkmdcx_cxXkmdcxIndex.html?gnmkdm=N255010&layout=default',
    gradeList: 'https://jwxt.fjut.edu.cn/jwglxt/cjcx/cjcx_cxDgXscj.html?gnmkdm=N305005&layout=default'
  },
  webvpn: {
    mode: 'webvpn',
    label: 'WebVPN 通道',
    webvpnLogin: 'https://webvpn.fjut.edu.cn/users/sign_in',
    webvpnHome: 'https://webvpn.fjut.edu.cn/',
    jwxtSso: 'https://jwxt-443.webvpn.fjut.edu.cn/sso/jziotlogin',
    courseList: 'https://jwxt-443.webvpn.fjut.edu.cn/jwglxt/xkcx/xkmdcx_cxXkmdcxIndex.html?gnmkdm=N255010&layout=default',
    gradeList: 'https://jwxt-443.webvpn.fjut.edu.cn/jwglxt/cjcx/cjcx_cxDgXscj.html?gnmkdm=N305005&layout=default'
  }
};

const PARTITION = 'persist:fjut-jwxt';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function stripHtml(val) {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .trim();
}

function formatNetError(errorCode, errorDescription) {
  const desc = String(errorDescription || '').toUpperCase();
  if (desc.includes('ERR_INTERNET_DISCONNECTED') || errorCode === -106) return '当前设备未连接网络，请检查网络连接';
  if (desc.includes('ERR_NAME_NOT_RESOLVED') || errorCode === -105) return '无法解析学校域名，请检查网络或 DNS 设置';
  if (desc.includes('ERR_PROXY_CONNECTION_FAILED') || errorCode === -130) return '系统代理连接失败，请检查是否开启了已失效的代理工具';
  if (desc.includes('ERR_CONNECTION_TIMED_OUT') || desc.includes('ERR_TIMED_OUT') || errorCode === -118 || errorCode === -7) {
    return '连接学校服务器超时（选课高峰期可能较慢，可稍后重试）';
  }
  if (desc.includes('ERR_CONNECTION_RESET') || desc.includes('ERR_CONNECTION_CLOSED') || errorCode === -101) {
    return '与学校服务器的连接被意外断开，请点击重试';
  }
  if (desc.includes('ERR_CONNECTION_REFUSED') || errorCode === -102) return '目标服务拒绝连接，学校系统可能正在维护中';
  if (desc.includes('ERR_SSL') || desc.includes('ERR_CERT')) return 'HTTPS 安全证书校验异常，请检查系统时间或网络环境';
  return errorDescription ? `网络异常（${errorDescription}）` : '页面加载超时，请检查网络连接';
}

class CrawlerCancelledError extends Error {
  constructor(message = '用户中止了查询') {
    super(message);
    this.name = 'CrawlerCancelledError';
  }
}

class FjutCrawler {
  constructor({ mainWindow, iconPath, hudHooks }) {
    this.mainWindow = mainWindow;
    this.iconPath = iconPath;
    this.hudHooks = hudHooks || {};
    this.authWin = null;
    this.isRunning = false;
    this.cancelled = false;
    this.silentMode = false;
    this.activeRoute = 'webvpn';
    this.urls = ROUTE_URLS.webvpn;
    this.lastUsername = '';
    this.pendingIntervention = null;
    this.isQuitting = false;
  }

  setRoute(mode) {
    this.activeRoute = mode === 'direct' ? 'direct' : 'webvpn';
    this.urls = ROUTE_URLS[this.activeRoute];
    return this.urls;
  }

  /**
   * 单次轻量 HTTP 探测（使用 Electron Chromium 原生 net.request，天然兼容校内老 TLS 重协商与系统代理）
   */
  probeHttpEndpoint(url, timeoutMs = 2600) {
    return new Promise((resolve) => {
      if (!net || typeof net.request !== 'function') {
        resolve({ ok: false, reason: 'net 模块不可用' });
        return;
      }
      let settled = false;
      const done = (res) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(res);
      };

      let req;
      try {
        req = net.request({ method: 'GET', url, redirect: 'manual' });
      } catch (err) {
        done({ ok: false, reason: err?.message || '发起探测失败' });
        return;
      }

      const timer = setTimeout(() => {
        try { req.abort(); } catch (_) {}
        done({ ok: false, reason: '连接超时' });
      }, timeoutMs);

      req.on('redirect', (statusCode, _method, redirectUrl) => {
        try { req.abort(); } catch (_) {}
        done({ ok: true, statusCode, redirectUrl: String(redirectUrl || '') });
      });

      req.on('response', (res) => {
        const statusCode = res.statusCode || 0;
        const locHeader = res.headers && res.headers.location;
        const location = Array.isArray(locHeader) ? (locHeader[0] || '') : String(locHeader || '');
        try { req.abort(); } catch (_) {}
        done({ ok: statusCode >= 200 && statusCode < 400, statusCode, redirectUrl: location });
      });

      req.on('error', (err) => {
        done({ ok: false, reason: formatNetError(null, err?.message || '') });
      });

      try {
        req.end();
      } catch (err) {
        done({ ok: false, reason: err?.message || '发送探测失败' });
      }
    });
  }

  /**
   * 探测是否可直连校园网教务系统（jwxt.fjut.edu.cn + nids.fjut.edu.cn）
   * 排除外网劫持、WebVPN 重定向与 4xx/5xx 拦截，避免误判
   */
  async probeCampusDirect(timeoutMs = 2800) {
    const startTs = Date.now();
    const isValidFjutTarget = (targetUrl) => {
      if (!targetUrl) return true;
      try {
        const u = new URL(targetUrl);
        if (u.hostname.includes('webvpn.fjut.edu.cn')) return false;
        return u.hostname === 'jwxt.fjut.edu.cn' || u.hostname === 'nids.fjut.edu.cn' || u.hostname.endsWith('.fjut.edu.cn');
      } catch (_) {
        // 相对路径（如 /jwglxt/...）视为同域合法跳转
        return targetUrl.startsWith('/');
      }
    };

    const jwxtRes = await this.probeHttpEndpoint(ROUTE_URLS.direct.jwxtSso, timeoutMs);
    if (!jwxtRes.ok) {
      return { reachable: false, ms: Date.now() - startTs, reason: jwxtRes.reason || `HTTP ${jwxtRes.statusCode || '异常'}` };
    }
    if (!isValidFjutTarget(jwxtRes.redirectUrl)) {
      return { reachable: false, ms: Date.now() - startTs, reason: '被重定向至 WebVPN 或外部认证页' };
    }

    // 若教务 SSO 跳转到统一身份认证（nids.fjut.edu.cn），顺手确认统一认证同样可直连
    const nextUrl = jwxtRes.redirectUrl && jwxtRes.redirectUrl.includes('nids.fjut.edu.cn')
      ? jwxtRes.redirectUrl
      : 'https://nids.fjut.edu.cn/authserver/login';
    const remainMs = Math.max(1200, timeoutMs - (Date.now() - startTs));
    const authRes = await this.probeHttpEndpoint(nextUrl, remainMs);
    if (!authRes.ok) {
      return { reachable: false, ms: Date.now() - startTs, reason: `统一认证不可直连（${authRes.reason || '超时'}）` };
    }
    if (!isValidFjutTarget(authRes.redirectUrl)) {
      return { reachable: false, ms: Date.now() - startTs, reason: '统一认证被重定向至校外通道' };
    }

    return { reachable: true, ms: Date.now() - startTs };
  }

  setQuitting(val) {
    this.isQuitting = Boolean(val);
  }

  sendToMain(channel, payload) {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.mainWindow.webContents.send(channel, payload);
    }
  }

  log(message, level = 'info') {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    const time = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    this.sendToMain('crawler:log', { time, level, message });
  }

  progress(percent, text, step = 0, stepState = 'running') {
    const payload = { percent, text, step, stepState, routeMode: this.activeRoute };
    this.sendToMain('crawler:progress', payload);
    if (this.hudHooks.onProgress) this.hudHooks.onProgress(payload);
  }

  checkCancelled() {
    if (this.cancelled) throw new CrawlerCancelledError();
  }

  getSanitizedUserAgent() {
    const raw = this.mainWindow && !this.mainWindow.isDestroyed()
      ? this.mainWindow.webContents.getUserAgent()
      : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
    return raw
      .replace(/\sElectron\/[^\s]+/g, '')
      .replace(/\sfjut-credit-(?:helper|query)\/[^\s]+/gi, '')
      .replace(/\s福建理工大学[^\s]+/g, '');
  }

  ensureAuthWindow(showNow = true) {
    if (this.authWin && !this.authWin.isDestroyed()) {
      if (showNow) this.showAuthWindow();
      return this.authWin;
    }

    const ses = session.fromPartition(PARTITION);
    const ua = this.getSanitizedUserAgent();
    ses.setUserAgent(ua);

    this.authWin = new BrowserWindow({
      width: 1140,
      height: 760,
      minWidth: 820,
      minHeight: 560,
      show: Boolean(showNow),
      title: '教务系统浏览器 · 福建理工大学',
      icon: this.iconPath,
      autoHideMenuBar: true,
      backgroundColor: '#ffffff',
      webPreferences: {
        partition: PARTITION,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        backgroundThrottling: false
      }
    });

    this.authWin.webContents.setUserAgent(ua);

    // 统一捕获 target="_blank" 弹窗，在当前窗口内无缝跳转，避免会话句柄丢失
    this.authWin.webContents.setWindowOpenHandler(({ url }) => {
      if (url && url !== 'about:blank') {
        this.log(`捕获教务新标签跳转，已无缝衔接: ${url}`, 'info');
        this.authWin.loadURL(url).catch(() => {});
      }
      return { action: 'deny' };
    });

    this.authWin.on('close', (e) => {
      if (!this.isQuitting) {
        e.preventDefault();
        this.authWin.hide();
        this.sendToMain('browser:visibility', { visible: false });
        if (this.pendingIntervention) {
          this.log('教务浏览器窗口已隐藏，可点击左下角悬浮窗右上角窗口图标随时重新打开', 'warn');
        }
      }
    });

    this.authWin.on('show', () => this.sendToMain('browser:visibility', { visible: true }));
    this.authWin.on('hide', () => this.sendToMain('browser:visibility', { visible: false }));

    if (showNow) this.showAuthWindow();
    return this.authWin;
  }

  showAuthWindow() {
    const win = this.ensureAuthWindow(false);
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  hideAuthWindow() {
    if (this.authWin && !this.authWin.isDestroyed()) {
      this.authWin.hide();
    }
  }

  async openOrFocusBrowser(networkMode = 'auto') {
    const win = this.ensureAuthWindow(false);
    const cur = win.webContents.getURL();
    if (!cur || cur === 'about:blank') {
      let targetUrl = ROUTE_URLS.webvpn.webvpnLogin;
      if (networkMode === 'direct') {
        targetUrl = ROUTE_URLS.direct.jwxtSso;
      } else if (networkMode !== 'webvpn') {
        const probe = await this.probeCampusDirect(2000).catch(() => ({ reachable: false }));
        targetUrl = probe.reachable ? ROUTE_URLS.direct.jwxtSso : ROUTE_URLS.webvpn.webvpnLogin;
      }
      win.loadURL(targetUrl).catch(() => {});
    }
    this.showAuthWindow();
    return { visible: true };
  }

  async clearSession() {
    const ses = session.fromPartition(PARTITION);
    await ses.clearStorageData({ storages: ['cookies', 'localstorage', 'sessionstorage', 'cachestorage'] }).catch(() => {});
    await ses.clearCache().catch(() => {});
    this.lastUsername = '';
    this.log('已清除教务登录会话缓存', 'info');
  }

  async safeExec(script, fallback = null) {
    if (!this.authWin || this.authWin.isDestroyed()) return fallback;
    try {
      return await this.authWin.webContents.executeJavaScript(script, true);
    } catch (_) {
      return fallback;
    }
  }

  getCurrentURL() {
    if (!this.authWin || this.authWin.isDestroyed()) return '';
    return this.authWin.webContents.getURL() || '';
  }

  async getPageInfo() {
    if (!this.authWin || this.authWin.isDestroyed()) {
      return { url: '', title: '', snippet: '' };
    }
    const url = this.authWin.webContents.getURL() || '';
    const title = this.authWin.webContents.getTitle() || '';
    const snippet = await this.safeExec(`
      (() => {
        try {
          const text = (document.body && document.body.innerText) ? document.body.innerText : '';
          return text.replace(/\\s+/g, ' ').trim().slice(0, 160);
        } catch (e) { return ''; }
      })()
    `, '');
    return { url, title, snippet };
  }

  /**
   * 极速高稳页面加载：监听 dom-ready（无需傻等慢图片/第三方资源完成 did-finish-load），
   * 自动忽略重定向产生的 ERR_ABORTED (-3)，并区分旧页面残留与真实超时
   */
  async loadUrlSafe(url, timeoutMs = 32000) {
    this.checkCancelled();
    const win = this.ensureAuthWindow(false);
    const wc = win.webContents;
    const prevUrl = wc.getURL() || '';
    let targetPath = '';
    try { targetPath = new URL(url).pathname; } catch (_) {}

    return new Promise((resolve) => {
      let settled = false;
      let timer = null;
      let domGraceTimer = null;

      const finish = (result) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (domGraceTimer) clearTimeout(domGraceTimer);
        wc.removeListener('dom-ready', onDomReady);
        wc.removeListener('did-finish-load', onFinish);
        wc.removeListener('did-fail-load', onFail);
        resolve(result);
      };

      const onDomReady = () => {
        // DOM 就绪后再给 500ms 让页面脚本初始化，若 did-finish-load 更快则会立即结束
        if (domGraceTimer) clearTimeout(domGraceTimer);
        domGraceTimer = setTimeout(() => {
          finish({ ok: true, url: wc.getURL() });
        }, 500);
      };

      const onFinish = () => {
        setTimeout(() => finish({ ok: true, url: wc.getURL() }), 220);
      };

      const onFail = (_, errorCode, errorDescription, validatedURL, isMainFrame) => {
        if (!isMainFrame || errorCode === -3) return;
        finish({
          ok: false,
          errorCode,
          errorDescription: formatNetError(errorCode, errorDescription),
          url: validatedURL || url
        });
      };

      wc.on('dom-ready', onDomReady);
      wc.on('did-finish-load', onFinish);
      wc.on('did-fail-load', onFail);

      timer = setTimeout(() => {
        const curUrl = wc.getURL() || '';
        const navigated = curUrl && curUrl !== 'about:blank' && (curUrl !== prevUrl || (targetPath && curUrl.includes(targetPath)));
        if (navigated && !wc.isLoadingMainFrame()) {
          finish({ ok: true, url: curUrl, softTimeout: true });
        } else {
          finish({ ok: false, timeout: true, errorDescription: formatNetError(-118, 'ERR_CONNECTION_TIMED_OUT'), url });
        }
      }, timeoutMs);

      win.loadURL(url).catch((err) => {
        if (err && (err.code === 'ERR_ABORTED' || err.errno === -3)) return;
        finish({ ok: false, errorDescription: formatNetError(err?.errno, err?.code || err?.message), url });
      });
    });
  }

  /**
   * 人工介入等待：显示浏览器窗口 + 在左下角置顶 HUD 展开操作条 + 后台 500ms 自动检测续跑
   */
  async requestIntervention({
    step,
    kind = 'unknown',
    title,
    message,
    hintText = '',
    canRetry = true,
    canSkip = false,
    canExtractNow = false,
    autoCheckFn = null
  }) {
    this.checkCancelled();
    this.showAuthWindow();

    const pageInfo = await this.getPageInfo();
    const id = `int_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

    this.log(`[等待操作] ${title}: ${message}`, 'warn');

    const payload = {
      id,
      step,
      kind,
      title,
      message,
      hintText: hintText || '',
      url: pageInfo.url,
      pageTitle: pageInfo.title,
      canRetry,
      canSkip,
      canExtractNow,
      hasAutoDetect: Boolean(autoCheckFn)
    };

    return new Promise((resolve) => {
      let pollTimer = null;
      let done = false;

      const finish = (result) => {
        if (done) return;
        done = true;
        if (pollTimer) clearInterval(pollTimer);
        this.pendingIntervention = null;
        this.sendToMain('crawler:intervention-cleared', { id, action: result.action });
        if (this.hudHooks.onInterventionCleared) this.hudHooks.onInterventionCleared({ id, action: result.action });
        // 静默模式下用户完成人工操作后，自动重新隐身浏览器窗口
        if (this.silentMode && result.action !== 'cancel') {
          this.hideAuthWindow();
        }
        resolve(result);
      };

      this.pendingIntervention = { id, finish };
      this.sendToMain('crawler:intervention', payload);
      if (this.hudHooks.onIntervention) this.hudHooks.onIntervention(payload);

      if (typeof autoCheckFn === 'function') {
        let checking = false;
        pollTimer = setInterval(async () => {
          if (done || checking) return;
          if (this.cancelled) { finish({ action: 'cancel' }); return; }
          checking = true;
          try {
            const checkRes = await autoCheckFn();
            if (checkRes) {
              this.log('已自动检测到验证完成/页面跳转，自动继续！', 'success');
              finish({ action: 'auto-detected', payload: checkRes });
            }
          } catch (_) {} finally {
            checking = false;
          }
        }, 550);
      }
    });
  }

  resolveIntervention(action) {
    if (this.pendingIntervention) {
      this.pendingIntervention.finish({ action: String(action || 'continue') });
      return { ok: true };
    }
    return { ok: false };
  }

  cancel() {
    if (!this.isRunning) return;
    this.cancelled = true;
    this.log('用户中止了查询任务', 'warn');
    if (this.pendingIntervention) {
      this.pendingIntervention.finish({ action: 'cancel' });
    }
  }

  // ==================== 页面状态精准检测 ====================

  async inspectWebVpnState() {
    return await this.safeExec(`
      (() => {
        const href = location.href || '';
        const title = document.title || '';
        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        if (
          href.includes('jwxt-443.webvpn.fjut.edu.cn') ||
          href.includes('nids-443.webvpn.fjut.edu.cn') ||
          href.includes('jwxt.fjut.edu.cn') ||
          href.includes('nids.fjut.edu.cn')
        ) {
          return { status: 'past-webvpn', href, title };
        }

        const nav = document.querySelector('.navbar-nav');
        if (nav && !href.includes('/users/sign_in')) {
          let studentName = '';
          const dd = document.querySelector('.navbar-nav .dropdown-toggle');
          if (dd) studentName = (dd.innerText || '').trim();
          return { status: 'logged-in', href, title, studentName };
        }

        const captchaModal = document.querySelector('#modal_captcha');
        const captchaImg = document.querySelector('.click_captcha, img[src*="rucaptcha"]');
        const captchaInput = document.querySelector('input[name="_rucaptcha"]');
        if (isVisible(captchaModal) || isVisible(captchaImg) || isVisible(captchaInput)) {
          return { status: 'captcha', href, title };
        }

        const loginInfo = document.querySelector('#login-info');
        const alertBox = document.querySelector('.alert-danger, .alert-warning');
        let errorText = '';
        if (isVisible(loginInfo)) {
          const body = loginInfo.querySelector('.body') || loginInfo;
          errorText = (body.innerText || '').replace(/[×x]/g, '').trim();
        } else if (isVisible(alertBox)) {
          errorText = (alertBox.innerText || '').replace(/[×x]/g, '').trim();
        }

        const hasLoginForm = Boolean(document.querySelector('#user_login') && document.querySelector('#user_password'));
        if (errorText) return { status: 'error', href, title, errorText, hasLoginForm };
        if (hasLoginForm) return { status: 'login-form', href, title };
        return { status: 'unknown', href, title };
      })()
    `, { status: 'unknown', href: '', title: '' });
  }

  async inspectAuthServerState() {
    return await this.safeExec(`
      (() => {
        const href = location.href || '';
        const title = document.title || '';
        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        const isJwxtHost = href.includes('jwxt-443.webvpn.fjut.edu.cn') || href.includes('jwxt.fjut.edu.cn');
        const isLocalLogin = href.includes('login_slogin.html');

        if (isJwxtHost && href.includes('/jwglxt') && !isLocalLogin) {
          return { status: 'jwxt-ready', href, title };
        }
        if (href.includes('webvpn.fjut.edu.cn/users/sign_in')) {
          return { status: 'need-webvpn', href, title };
        }

        const isAuthPage =
          href.includes('authserver') ||
          href.includes('nids-443.webvpn.fjut.edu.cn') ||
          href.includes('nids.fjut.edu.cn');

        const sliderDiv = document.querySelector('#sliderCaptchaDiv');
        const sliderGeneric = document.querySelector('.captcha-slider, .slider-verify, .nc_wrapper, .tcaptcha-transform');
        if ((sliderDiv && isVisible(sliderDiv) && sliderDiv.children.length > 0) || isVisible(sliderGeneric)) {
          return { status: 'slider', href, title };
        }

        const pwdDiv = document.querySelector('#pwdLoginDiv');
        const captchaDiv = (pwdDiv && pwdDiv.querySelector('#captchaDiv')) || document.querySelector('#captchaDiv');
        const captchaImg = (pwdDiv && pwdDiv.querySelector('#captchaImg')) || document.querySelector('#captchaImg');
        if ((captchaDiv && !captchaDiv.classList.contains('hide') && isVisible(captchaDiv)) || isVisible(captchaImg)) {
          return { status: 'captcha', href, title };
        }

        const errorEls = Array.from(document.querySelectorAll('#showErrorTip, #showWarnTip, .toast-error, .toast-warning, .form-error, .alert-danger'));
        const errors = errorEls.filter((el) => isVisible(el)).map((el) => (el.innerText || '').trim()).filter(Boolean);
        if (errors.length > 0) {
          return { status: 'error', href, title, errorText: Array.from(new Set(errors)).join('；') };
        }

        if (isAuthPage && (href.includes('modify') || href.includes('bind') || href.includes('activate') || href.includes('second') || href.includes('mfa'))) {
          return { status: 'extra-verify', href, title };
        }

        if (isAuthPage) {
          const pwdVisible = isVisible(pwdDiv);
          const hasPwdInputs = Boolean(
            (pwdDiv && pwdDiv.querySelector('#username') && pwdDiv.querySelector('#password')) ||
            (document.querySelector('#username') && document.querySelector('#password'))
          );
          if (hasPwdInputs) return { status: 'login-form', href, title, pwdVisible };
        }

        if (isJwxtHost && !href.includes('authserver') && !isLocalLogin) {
          return { status: 'jwxt-redirecting', href, title };
        }

        return { status: 'unknown', href, title };
      })()
    `, { status: 'unknown', href: '', title: '' });
  }

  async extractJwxtStudentName() {
    return await this.safeExec(`
      (() => {
        try {
          const selectors = ['.media-heading', '#xhxm', '.navbar-right .dropdown-toggle', '.user-name'];
          for (const sel of selectors) {
            const el = document.querySelector(sel);
            if (!el) continue;
            const txt = (el.innerText || '').replace(/\\s+/g, ' ').replace(/(同学|欢迎您|您好|退出|注销)/g, '').trim();
            if (txt && txt.length >= 2 && txt.length <= 20) return txt;
          }
        } catch (e) {}
        return '';
      })()
    `, '');
  }

  async inspectJwxtQueryPage() {
    return await this.safeExec(`
      (() => {
        const href = location.href || '';
        const title = document.title || '';
        const isVisible = (el) => {
          if (!el) return false;
          const style = window.getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
          const rect = el.getBoundingClientRect();
          return rect.width > 0 && rect.height > 0;
        };

        if (href.includes('webvpn.fjut.edu.cn/users/sign_in')) return { status: 'need-webvpn', href, title };
        if (
          href.includes('authserver/login') ||
          href.includes('nids-443.webvpn.fjut.edu.cn') ||
          href.includes('nids.fjut.edu.cn') ||
          href.includes('login_slogin.html')
        ) return { status: 'need-auth', href, title };

        const modals = Array.from(document.querySelectorAll('.bootbox.modal, .modal.in, .modal.show, .layui-layer, .ui-dialog'));
        for (const m of modals) {
          if (isVisible(m)) {
            const text = (m.innerText || '').replace(/\\s+/g, ' ').trim();
            if (text && !text.includes('正在加载')) {
              return { status: 'popup', href, title, popupText: text.slice(0, 200) };
            }
          }
        }

        const captchaEl = document.querySelector('img[src*="kaptcha"], img[src*="captcha"], input[name*="yzm"], #yzm');
        if (isVisible(captchaEl)) return { status: 'captcha', href, title };

        if (document.querySelector('#searchForm') && (document.querySelector('#search_go') || document.querySelector('#tabGrid'))) {
          return { status: 'ready', href, title };
        }

        const bodyText = ((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim();
        if (bodyText.includes('教学评价') || bodyText.includes('评教') || bodyText.includes('未开放') || bodyText.includes('无权限')) {
          return { status: 'blocked', href, title, popupText: bodyText.slice(0, 200) };
        }
        return { status: 'loading', href, title, popupText: bodyText.slice(0, 140) };
      })()
    `, { status: 'loading', href: '', title: '' });
  }

  // ==================== 5 步快速高稳流程 ====================

  async step1LoginWebVpn(username, password) {
    this.progress(12, '正在连接 WebVPN...', 1, 'running');
    this.log('Step 1: 访问 WebVPN 登录页...');

    while (true) {
      this.checkCancelled();
      const loadRes = await this.loadUrlSafe(this.urls.webvpnLogin, 32000);
      if (!loadRes.ok) {
        const res = await this.requestIntervention({
          step: 1,
          kind: 'network',
          title: 'WebVPN 加载失败',
          message: `无法打开 WebVPN（${loadRes.errorDescription || '网络异常'}），请检查网络后点击重试。`,
          canRetry: true,
          canSkip: true,
          autoCheckFn: async () => {
            const st = await this.inspectWebVpnState();
            return st.status === 'logged-in' || st.status === 'past-webvpn';
          }
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') continue;
        return { studentName: '' };
      }

      let state = await this.inspectWebVpnState();
      if (state.status === 'logged-in' || state.status === 'past-webvpn') {
        this.log(`WebVPN 已登录${state.studentName ? `（${state.studentName}）` : ''}，直接进入下一步`, 'success');
        return { studentName: state.studentName || '' };
      }

      if (state.status === 'login-form' || state.status === 'error') {
        this.progress(20, '自动填写 WebVPN 账号...', 1, 'running');
        await this.safeExec(`
          ((u, p) => {
            const userEl = document.querySelector('#user_login');
            const passEl = document.querySelector('#user_password');
            if (!userEl || !passEl) return false;
            userEl.focus(); userEl.value = u;
            userEl.dispatchEvent(new Event('input', { bubbles: true }));
            userEl.dispatchEvent(new Event('change', { bubbles: true }));
            passEl.focus(); passEl.value = p;
            passEl.dispatchEvent(new Event('input', { bubbles: true }));
            passEl.dispatchEvent(new Event('change', { bubbles: true }));
            const btn = document.querySelector('input[name="commit"], button[type="submit"]');
            if (btn) btn.click();
            else if (document.querySelector('#login-form, form')) document.querySelector('#login-form, form').submit();
            return true;
          })(${JSON.stringify(username)}, ${JSON.stringify(password)})
        `);
      }

      const startTs = Date.now();
      let needIntervention = null;

      while (Date.now() - startTs < 22000) {
        this.checkCancelled();
        await sleep(450);
        state = await this.inspectWebVpnState();
        if (state.status === 'logged-in' || state.status === 'past-webvpn') {
          this.log(`WebVPN 登录成功${state.studentName ? `（${state.studentName}）` : ''}`, 'success');
          return { studentName: state.studentName || '' };
        }
        if (state.status === 'captcha') {
          needIntervention = {
            kind: 'captcha',
            title: 'WebVPN 需要图形验证码',
            message: '请在浏览器中输入验证码并点击登录，通过后将自动继续。'
          };
          break;
        }
        if (state.status === 'error') {
          needIntervention = {
            kind: 'login-error',
            title: 'WebVPN 登录失败',
            message: '请在浏览器窗口中重新核对并输入正确密码登录，或点击「中止」返回主界面修改保存的密码。',
            hintText: state.errorText
          };
          break;
        }
      }

      if (!needIntervention) {
        needIntervention = {
          kind: 'timeout',
          title: 'WebVPN 登录等待超时',
          message: '请在浏览器窗口中确认是否出现验证码或安全提示，手动完成后将自动继续。'
        };
      }

      const res = await this.requestIntervention({
        step: 1,
        ...needIntervention,
        canRetry: true,
        canSkip: true,
        autoCheckFn: async () => {
          const st = await this.inspectWebVpnState();
          return (st.status === 'logged-in' || st.status === 'past-webvpn') ? st : false;
        }
      });

      if (res.action === 'cancel') throw new CrawlerCancelledError();
      if (res.action === 'auto-detected') return { studentName: (res.payload && res.payload.studentName) || '' };
      if (res.action === 'retry') continue;
      const checkNow = await this.inspectWebVpnState();
      return { studentName: checkNow.studentName || '' };
    }
  }

  async step2EnterJwxt({ allowFallbackToWebvpn = false } = {}) {
    const isDirect = this.activeRoute === 'direct';
    this.progress(isDirect ? 25 : 32, isDirect ? '正在通过校园网直连教务系统...' : '正在跳转教务管理系统...', 2, 'running');
    this.log(`Step 2: ${isDirect ? '校园网直连' : '通过 WebVPN 跳转'}教务管理系统（${this.urls.jwxtSso}）...`);

    while (true) {
      this.checkCancelled();
      const cur = this.getCurrentURL();
      const matchesActiveDomain = isDirect
        ? (cur.includes('jwxt.fjut.edu.cn') || cur.includes('nids.fjut.edu.cn'))
        : (cur.includes('jwxt-443.webvpn.fjut.edu.cn') || cur.includes('nids-443.webvpn.fjut.edu.cn'));

      if (matchesActiveDomain && (cur.includes('/jwglxt') || cur.includes('authserver/login')) && !cur.includes('login_slogin.html')) {
        return { fallbackToWebvpn: false };
      }

      let targetHref = this.urls.jwxtSso;
      if (!isDirect) {
        const jwxtHref = await this.safeExec(`
          (() => {
            const a = document.querySelector('a[href*="jwxt"][href*="jziotlogin"], a[href*="jwxt-443.webvpn.fjut.edu.cn"]');
            return a ? a.href : '';
          })()
        `, '');
        if (jwxtHref) targetHref = jwxtHref;
      }

      const loadRes = await this.loadUrlSafe(targetHref, isDirect ? 16000 : 32000);

      // 在自动检测模式下，若校园网直连实际访问失败或被学校网关退回 WebVPN，自动无缝切换至 WebVPN 通道
      if (isDirect && allowFallbackToWebvpn) {
        const nowUrl = this.getCurrentURL();
        if (!loadRes.ok || nowUrl.includes('webvpn.fjut.edu.cn')) {
          this.log(`校园网直连未能打开教务系统（${loadRes.errorDescription || '已重定向至校外通道'}），自动切换为 WebVPN 通道...`, 'warn');
          return { fallbackToWebvpn: true };
        }
      }

      // 给 SSO 多跳重定向留出轮询稳定窗口（最多 12 秒）
      const start = Date.now();
      while (Date.now() - start < 12000) {
        this.checkCancelled();
        const st = await this.inspectAuthServerState();
        if (isDirect && allowFallbackToWebvpn && st.status === 'need-webvpn') {
          this.log('检测到教务入口跳转至 WebVPN，自动切换为 WebVPN 通道...', 'warn');
          return { fallbackToWebvpn: true };
        }
        if (['jwxt-ready', 'login-form', 'captcha', 'slider', 'error', 'extra-verify'].includes(st.status)) {
          return { fallbackToWebvpn: false };
        }
        await sleep(450);
      }

      const finalSt = await this.inspectAuthServerState();
      if (finalSt.status === 'jwxt-redirecting') return { fallbackToWebvpn: false };
      if (isDirect && allowFallbackToWebvpn && !loadRes.ok) {
        return { fallbackToWebvpn: true };
      }

      const res = await this.requestIntervention({
        step: 2,
        kind: loadRes.ok ? 'unknown' : 'network',
        title: isDirect ? '校园网直连教务系统超时' : '进入教务系统超时或页面异常',
        message: isDirect
          ? '直连教务系统未能完成跳转（如您已离开校园网，可在设置中切换为 WebVPN 通道），也可在浏览器中手动进入后继续。'
          : '请在浏览器中手动点击进入「教务管理系统」，进入后程序将自动继续。',
        hintText: loadRes.ok ? '' : (loadRes.errorDescription || ''),
        canRetry: true,
        canSkip: true,
        autoCheckFn: async () => {
          const s = await this.inspectAuthServerState();
          return s.status === 'jwxt-ready' || s.status === 'login-form';
        }
      });
      if (res.action === 'cancel') throw new CrawlerCancelledError();
      if (res.action === 'retry') continue;
      return { fallbackToWebvpn: false };
    }
  }

  async step3UnifiedAuth(username, password) {
    this.progress(45, '正在完成统一身份认证...', 3, 'running');
    this.log('Step 3: 统一身份认证登录...');
    let reauthCount = 0;

    while (true) {
      this.checkCancelled();
      let state = await this.inspectAuthServerState();

      if (state.status === 'jwxt-ready') {
        this.log('已通过统一身份认证', 'success');
        return;
      }
      if (state.status === 'need-webvpn') {
        this.setRoute('webvpn');
        reauthCount++;
        if (reauthCount > 2) {
          const res = await this.requestIntervention({
            step: 3,
            kind: 'login-error',
            title: 'WebVPN 会话反复失效',
            message: '自动重登超过 2 次仍被退回登录页。为避免账号被锁定，请在浏览器中手动登录后点击「已完成，继续」。',
            canRetry: true,
            canSkip: true,
            autoCheckFn: async () => (await this.inspectAuthServerState()).status === 'jwxt-ready'
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'retry') { reauthCount = 0; continue; }
          return;
        }
        await this.step1LoginWebVpn(username, password);
        await this.step2EnterJwxt();
        continue;
      }

      if (state.status === 'login-form' || state.status === 'captcha') {
        if (!state.pwdVisible) {
          await this.safeExec(`(() => { const s = document.querySelector('#pwdLoginSpan, #userNameLogin_a'); if (s) s.click(); })()`);
          await sleep(450);
        }

        const fillResult = await this.safeExec(`
          ((u, p) => {
            const scope = document.querySelector('#pwdLoginDiv') || document;
            const userEl = scope.querySelector('#username') || document.querySelector('#username');
            const passEl = scope.querySelector('#password') || document.querySelector('input[type="password"]');
            if (!userEl || !passEl) return { ok: false };
            const setVal = (el, val) => {
              el.focus(); el.value = val;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              el.dispatchEvent(new Event('blur', { bubbles: true }));
            };
            setVal(userEl, u);
            setVal(passEl, p);

            const capDiv = scope.querySelector('#captchaDiv') || document.querySelector('#captchaDiv');
            const capVisible = capDiv && !capDiv.classList.contains('hide') && window.getComputedStyle(capDiv).display !== 'none';
            if (capVisible) {
              const capInput = capDiv.querySelector('#captcha, input');
              if (capInput) capInput.focus();
              return { ok: true, needCaptchaFirst: true };
            }
            const btn = scope.querySelector('#login_submit') || document.querySelector('#login_submit, .login-btn');
            if (btn) { btn.click(); return { ok: true, submitted: true }; }
            return { ok: false };
          })(${JSON.stringify(username)}, ${JSON.stringify(password)})
        `, { ok: false });

        if (fillResult && fillResult.needCaptchaFirst) {
          const res = await this.requestIntervention({
            step: 3,
            kind: 'captcha',
            title: '统一认证需要图形验证码',
            message: '已自动填好学号密码，请在浏览器中输入验证码并登录（或扫右侧微信二维码），完成后自动继续。',
            canRetry: true,
            canSkip: true,
            autoCheckFn: async () => (await this.inspectAuthServerState()).status === 'jwxt-ready'
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'retry') { await this.loadUrlSafe(this.urls.jwxtSso, 32000); continue; }
          return;
        }
      }

      const startTs = Date.now();
      let needIntervention = null;

      while (Date.now() - startTs < 22000) {
        this.checkCancelled();
        await sleep(500);
        state = await this.inspectAuthServerState();
        if (state.status === 'jwxt-ready') {
          this.log('统一身份认证登录成功！', 'success');
          return;
        }
        if (state.status === 'slider') {
          needIntervention = { kind: 'slider', title: '请完成滑块验证', message: '请在浏览器中拖动滑块完成验证，通过后将自动继续。' };
          break;
        }
        if (state.status === 'captcha') {
          needIntervention = { kind: 'captcha', title: '请输入统一认证验证码', message: '请在浏览器中输入验证码并点击登录（或微信扫码），完成后自动继续。' };
          break;
        }
        if (state.status === 'error') {
          needIntervention = {
            kind: 'login-error',
            title: '统一身份认证失败',
            message: '请在浏览器中核对账号密码、改用右侧微信扫码登录，或点「中止」返回主界面修改密码。',
            hintText: state.errorText
          };
          break;
        }
        if (state.status === 'extra-verify') {
          needIntervention = { kind: 'popup', title: '需要完成额外安全操作', message: '检测到安全提醒或密码修改页，请在浏览器处理后自动继续。' };
          break;
        }
      }

      if (!needIntervention) {
        state = await this.inspectAuthServerState();
        if (state.status === 'jwxt-ready' || state.status === 'jwxt-redirecting') return;
        needIntervention = { kind: 'timeout', title: '统一身份认证等待超时', message: '请在浏览器中完成登录（支持右侧微信扫码），进入教务后自动继续。' };
      }

      const res = await this.requestIntervention({
        step: 3,
        ...needIntervention,
        canRetry: true,
        canSkip: true,
        autoCheckFn: async () => (await this.inspectAuthServerState()).status === 'jwxt-ready'
      });

      if (res.action === 'cancel') throw new CrawlerCancelledError();
      if (res.action === 'retry') { await this.loadUrlSafe(this.urls.jwxtSso, 32000); continue; }
      return;
    }
  }

  async waitForQueryPageReady(maxMs = 15000) {
    const start = Date.now();
    while (Date.now() - start < maxMs) {
      this.checkCancelled();
      const st = await this.inspectJwxtQueryPage();
      if (st.status !== 'loading') return st;
      await sleep(350);
    }
    return await this.inspectJwxtQueryPage();
  }

  async triggerJwxtTableQuery({ clearNature = false }) {
    return await this.safeExec(`
      ((clearNature) => {
        try {
          if (typeof jQuery === 'undefined') return { ok: false, reason: '页面未加载 jQuery' };
          const $ = jQuery;
          if ($('#xnm').length) $('#xnm').val('').trigger('chosen:updated').trigger('change');
          if ($('#xqm').length) $('#xqm').val('').trigger('chosen:updated').trigger('change');
          if (clearNature && $('#kcxzmc').length) $('#kcxzmc').val('').trigger('chosen:updated').trigger('change');

          const pageSelect = $('select[title*="每页"], .ui-pg-selbox').first();
          if (pageSelect.length) {
            if (pageSelect.find('option[value="5000"]').length === 0) {
              pageSelect.append('<option value="5000">5000</option>');
            }
            pageSelect.val('5000').trigger('change');
          }
          if ($('#tabGrid').length && typeof $('#tabGrid').jqGrid === 'function') {
            try { $('#tabGrid').jqGrid('setGridParam', { rowNum: 5000 }); } catch (e) {}
          }
          const btn = $('#search_go');
          if (!btn.length) return { ok: false, reason: '未找到查询按钮' };
          btn.trigger('click');
          return { ok: true };
        } catch (err) {
          return { ok: false, reason: err.message };
        }
      })(${JSON.stringify(clearNature)})
    `, { ok: false, reason: '脚本执行失败' });
  }

  async waitForGridSettle(maxMs = 20000) {
    await sleep(900);
    const startTs = Date.now();
    let stableChecks = 0;

    while (Date.now() - startTs < maxMs) {
      this.checkCancelled();
      const status = await this.safeExec(`
        (() => {
          const isVisible = (el) => {
            if (!el) return false;
            const s = window.getComputedStyle(el);
            return s.display !== 'none' && s.visibility !== 'hidden';
          };
          const modals = Array.from(document.querySelectorAll('.bootbox.modal, .modal.in, .modal.show, .layui-layer'));
          for (const m of modals) {
            if (isVisible(m)) {
              const t = (m.innerText || '').replace(/\\s+/g, ' ').trim();
              if (t && !t.includes('正在加载')) return { interrupted: 'popup', text: t.slice(0, 180) };
            }
          }
          const cap = document.querySelector('img[src*="kaptcha"], img[src*="captcha"], #yzm');
          if (isVisible(cap)) return { interrupted: 'captcha', text: '检测到查询验证码' };

          const jqActive = (typeof jQuery !== 'undefined' && typeof jQuery.active === 'number') ? jQuery.active : 0;
          const loader = document.querySelector('#load_tabGrid');
          const loading = loader && isVisible(loader);
          const rowCount = document.querySelectorAll('#tabGrid tbody tr.jqgrow').length;
          const emptyText = document.body ? document.body.innerText.includes('没有数据') || document.body.innerText.includes('无数据') : false;
          return { jqActive, loading, rowCount, emptyText };
        })()
      `, { jqActive: 0, loading: false, rowCount: 0 });

      if (status.interrupted) return { ok: false, interrupted: status.interrupted, text: status.text };
      if (status.jqActive === 0 && !status.loading) {
        stableChecks++;
        if (stableChecks >= 2 && (status.rowCount > 0 || status.emptyText || Date.now() - startTs > 2800)) {
          return { ok: true, rowCount: status.rowCount, emptyText: status.emptyText };
        }
      } else {
        stableChecks = 0;
      }
      await sleep(420);
    }
    return { ok: true, timeout: true };
  }

  async extractGridRows() {
    return await this.safeExec(`
      (async () => {
        const result = { rows: [], source: 'none', totalRecords: 0 };
        if (typeof jQuery !== 'undefined' && jQuery('#tabGrid').length) {
          const $grid = jQuery('#tabGrid');
          try {
            result.totalRecords = Number($grid.jqGrid('getGridParam', 'records') || 0);
            const gridData = $grid.jqGrid('getGridParam', 'data');
            if (Array.isArray(gridData) && gridData.length > 0) {
              result.rows = gridData;
              result.source = 'jqGrid.data';
            } else {
              const ids = $grid.jqGrid('getDataIDs') || [];
              if (ids.length > 0) {
                result.rows = ids.map((id) => $grid.jqGrid('getRowData', id));
                result.source = 'jqGrid.rowData';
              }
            }
            if (result.totalRecords > result.rows.length) {
              const url = $grid.jqGrid('getGridParam', 'url');
              const postData = Object.assign({}, $grid.jqGrid('getGridParam', 'postData') || {});
              postData['queryModel.showCount'] = 5000;
              postData['queryModel.currentPage'] = 1;
              if (url) {
                const fullData = await new Promise((resolve) => {
                  jQuery.ajax({ url, type: 'POST', data: postData, dataType: 'json', timeout: 15000, success: resolve, error: () => resolve(null) });
                });
                if (fullData && Array.isArray(fullData.items) && fullData.items.length > result.rows.length) {
                  result.rows = fullData.items;
                  result.source = 'jqGrid.ajaxFull';
                }
              }
            }
          } catch (e) {}
        }

        if (!result.rows || result.rows.length === 0) {
          const domRows = Array.from(document.querySelectorAll('#tabGrid tbody tr.jqgrow'));
          if (domRows.length > 0) {
            result.rows = domRows.map((tr) => {
              const obj = {};
              Array.from(tr.querySelectorAll('td')).forEach((td, i) => {
                const desc = td.getAttribute('aria-describedby') || '';
                const key = desc.includes('_') ? desc.slice(desc.indexOf('_') + 1) : ('col_' + i);
                obj[key] = (td.innerText || '').trim();
                obj['_idx_' + i] = (td.innerText || '').trim();
              });
              return obj;
            });
            result.source = 'dom.table';
          }
        }
        return result;
      })()
    `, { rows: [], source: 'error', totalRecords: 0 });
  }

  normalizeCourses(rawRows) {
    const courses = [];
    for (const item of rawRows || []) {
      const name = stripHtml(item.kcmc || item._idx_5 || '');
      if (!name) continue;
      courses.push({
        '选课来源': stripHtml(item.xkbjmc || item.xkly || item.xklydm || item._idx_1 || ''),
        '学年': stripHtml(item.xnmc || item.xnm || item._idx_2 || ''),
        '学期': stripHtml(item.xqmmc || item.xqmc || item.xqm || item._idx_3 || ''),
        '课程代码': stripHtml(item.kch || item.kch_id || item._idx_4 || ''),
        '课程名称': name,
        '课程类别': stripHtml(item.kclbmc || item.kklxmc || ''),
        '课程性质': stripHtml(item.kcxzmc || item.kcxzdm || item._idx_9 || ''),
        '课程归属': stripHtml(item.kcgsmc || item.kcgsdm || item.kcgs || item._idx_6 || ''),
        '学分': CreditLogic.parseCredit(stripHtml(item.xf || item._idx_11 || '0')),
        '教师': stripHtml(item.jsxx || item.jsxm || ''),
        '上课时间': stripHtml(item.sksj || ''),
        '上课地点': stripHtml(item.skdd || '')
      });
    }
    return courses;
  }

  normalizeGrades(rawRows) {
    const gradesMap = {};
    let aiTrainingPassed = false;
    let aiCourseInfo = null;

    for (const item of rawRows || []) {
      const code = stripHtml(item.kch || item.kch_id || '');
      const name = stripHtml(item.kcmc || '');
      if (!code && !name) continue;

      const xnm = stripHtml(item.xnmc || item.xnm || '');
      const xqm = stripHtml(item.xqmmc || item.xqmc || item.xqm || '');
      const origGrade = stripHtml(item.cj || item.zcj || item.bfzcj || item.kccj || '');
      const retakeGrade = stripHtml(item.bkcj || '');
      const cxbj = stripHtml(item.cxbj || '');
      const ksxz = stripHtml(item.ksxz || '');

      const evalOrig = CreditLogic.evaluateGrade(origGrade);
      const evalRetake = CreditLogic.evaluateGrade(retakeGrade);
      // 若补考有有效成绩且通过，优先取补考；若原成绩已通过但补考字段异常，保留通过状态
      const useRetake = Boolean(retakeGrade && (evalRetake.passed || !evalOrig.passed));
      const finalGrade = useRetake ? retakeGrade : origGrade;
      const evalFinal = useRetake ? evalRetake : evalOrig;
      const passed = Boolean(evalFinal.passed || evalOrig.passed || evalRetake.passed);

      const isRetake = Boolean(
        useRetake || cxbj === '1' || cxbj === '重修' ||
        ksxz.includes('补考') || ksxz.includes('重修') ||
        evalFinal.isRetake || (retakeGrade && !evalOrig.passed)
      );

      const record = { grade: finalGrade, originalGrade: origGrade, passed, retake: isRetake, courseName: name, courseCode: code, xnm, xqm };

      const mergeInto = (key) => {
        if (!key) return;
        const prev = gradesMap[key];
        if (!prev) gradesMap[key] = { ...record };
        else if (!prev.passed && record.passed) gradesMap[key] = { ...record, retake: true };
        else if (prev.passed && !record.passed) gradesMap[key] = { ...prev, retake: true };
        else gradesMap[key] = { ...record, retake: prev.retake || record.retake };
      };

      if (code) mergeInto(code);
      if (name) mergeInto(`name:${name}`);
      // 写入按学年学期隔离的精确键，支持重修课程在明细中准确区分历史挂科与后续通过
      if (xnm && xqm) {
        if (code) mergeInto(`term:${xnm}|${xqm}|${code}`);
        if (name) mergeInto(`termName:${xnm}|${xqm}|${name}`);
      }

      if (name.includes('人工智能') && (name.includes('综合能力') || name.includes('提升培训') || name.includes('人工智能培训'))) {
        if (passed) {
          aiTrainingPassed = true;
          aiCourseInfo = { name, grade: finalGrade };
        }
      }
    }

    return { gradesMap, aiTrainingPassed, aiCourseInfo, count: (rawRows || []).length };
  }

  async hasVisibleGridRows() {
    return await this.safeExec(`
      (() => document.querySelectorAll('#tabGrid tbody tr.jqgrow').length > 0)()
    `, false);
  }

  async step4QueryCourses(username, password) {
    this.progress(60, '正在打开选课名单页面...', 4, 'running');
    this.log('Step 4: 查询全部学年选课名单...');

    let shouldReload = true;
    let reauthCount = 0;
    while (true) {
      this.checkCancelled();
      if (shouldReload) {
        const loadRes = await this.loadUrlSafe(this.urls.courseList, 32000);
        if (!loadRes.ok) {
          const res = await this.requestIntervention({
            step: 4,
            kind: 'network',
            title: '选课名单页加载失败',
            message: `${loadRes.errorDescription || '页面加载超时'}，可点击「重试」或手动刷新后点「读取当前页」。`,
            canRetry: true,
            canExtractNow: true,
            canSkip: true,
            autoCheckFn: async () => await this.hasVisibleGridRows()
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'skip') return [];
          if (res.action === 'retry') { shouldReload = true; continue; }
          if (res.action === 'extract' || res.action === 'auto-detected') {
            const list = this.normalizeCourses((await this.extractGridRows()).rows);
            if (list.length > 0) return list;
            shouldReload = false;
            continue;
          }
        }
      }
      shouldReload = true;

      const pageState = await this.waitForQueryPageReady(14000);
      if (pageState.status === 'need-webvpn' || pageState.status === 'need-auth') {
        reauthCount++;
        if (reauthCount > 2) {
          const res = await this.requestIntervention({
            step: 4,
            kind: 'login-error',
            title: '教务登录会话失效',
            message: '自动重新登录超过 2 次仍被拦截，请在浏览器中手动登录后点击「重试」或「读取当前页」。',
            canRetry: true,
            canExtractNow: true,
            canSkip: true,
            autoCheckFn: async () => (await this.inspectJwxtQueryPage()).status === 'ready'
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'skip') return [];
          reauthCount = 0;
          continue;
        }
        if (pageState.status === 'need-webvpn') {
          this.setRoute('webvpn');
          await this.step1LoginWebVpn(username, password);
          await this.step2EnterJwxt();
          await this.step3UnifiedAuth(username, password);
        } else {
          await this.loadUrlSafe(this.urls.jwxtSso, 24000);
          await this.step3UnifiedAuth(username, password);
        }
        continue;
      }

      if (pageState.status !== 'ready') {
        const res = await this.requestIntervention({
          step: 4,
          kind: pageState.status === 'captcha' ? 'captcha' : 'popup',
          title: pageState.status === 'captcha' ? '选课查询页需要验证码' : '选课查询页出现弹窗或拦截',
          message: '请在浏览器中关闭弹窗、完成评教或处理提示，完成后程序将自动继续。',
          hintText: pageState.popupText || '',
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => (await this.inspectJwxtQueryPage()).status === 'ready'
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'skip') return [];
        if (res.action === 'retry') { shouldReload = true; continue; }
        if (res.action === 'extract') {
          const list = this.normalizeCourses((await this.extractGridRows()).rows);
          if (list.length > 0) return list;
          shouldReload = false;
          continue;
        }
      }

      this.progress(70, '正在拉取全部选课记录...', 4, 'running');
      await this.triggerJwxtTableQuery({ clearNature: true });

      const settle = await this.waitForGridSettle(20000);
      if (!settle.ok && settle.interrupted) {
        const res = await this.requestIntervention({
          step: 4,
          kind: settle.interrupted,
          title: settle.interrupted === 'captcha' ? '选课查询触发验证码' : '选课查询出现系统弹窗',
          message: '请在浏览器中处理后点击「读取当前页」继续（若表格自动加载出数据也会自动继续）。',
          hintText: settle.text,
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => await this.hasVisibleGridRows()
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'skip') return [];
        if (res.action === 'retry') { shouldReload = true; continue; }
      }

      const ext = await this.extractGridRows();
      const courses = this.normalizeCourses(ext.rows);
      this.log(`已通过 ${ext.source} 获取 ${courses.length} 条选课记录`, courses.length > 0 ? 'success' : 'warn');
      if (courses.length > 0) return courses;

      let emptyAttemptHint = '';
      while (true) {
        const res = await this.requestIntervention({
          step: 4,
          kind: 'empty-data',
          title: '暂未读到选课记录',
          message: '请在浏览器中检查表格（可先将学年/学期选为「全部」后点一次「查询」），出现数据后将自动读取。',
          hintText: emptyAttemptHint,
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => await this.hasVisibleGridRows()
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') { shouldReload = true; break; }
        if (res.action === 'skip' || res.action === 'continue') return [];
        if (res.action === 'extract' || res.action === 'auto-detected') {
          const retryList = this.normalizeCourses((await this.extractGridRows()).rows);
          if (retryList.length > 0) return retryList;
          emptyAttemptHint = '刚才尝试读取当前页共 0 条记录：请确认浏览器表格中已显示课程行，或先点击页面上的「查询」按钮后再试。';
          this.log(emptyAttemptHint, 'warn');
        }
      }
    }
  }

  async step5QueryGrades(username, password) {
    this.progress(82, '正在打开成绩查询页面...', 5, 'running');
    this.log('Step 5: 查询全部学年成绩...');

    let shouldReload = true;
    let reauthCount = 0;
    while (true) {
      this.checkCancelled();
      if (shouldReload) {
        const loadRes = await this.loadUrlSafe(this.urls.gradeList, 32000);
        if (!loadRes.ok) {
          const res = await this.requestIntervention({
            step: 5,
            kind: 'network',
            title: '成绩查询页加载失败',
            message: `${loadRes.errorDescription || '页面加载超时'}，可点击「重试」、手动刷新后「读取当前页」，或「跳过」先看选课。`,
            canRetry: true,
            canExtractNow: true,
            canSkip: true,
            autoCheckFn: async () => await this.hasVisibleGridRows()
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'retry') { shouldReload = true; continue; }
          if (res.action === 'skip') return { gradesMap: {}, aiTrainingPassed: false, skipped: true };
          if (res.action === 'extract' || res.action === 'auto-detected') {
            const p = this.normalizeGrades((await this.extractGridRows()).rows);
            if (p.count > 0) return p;
            shouldReload = false;
            continue;
          }
        }
      }
      shouldReload = true;

      const pageState = await this.waitForQueryPageReady(14000);
      if (pageState.status === 'need-webvpn' || pageState.status === 'need-auth') {
        reauthCount++;
        if (reauthCount > 2) {
          const res = await this.requestIntervention({
            step: 5,
            kind: 'login-error',
            title: '教务登录会话失效',
            message: '自动重新登录超过 2 次仍被拦截，请在浏览器中手动登录后重试，或点「跳过」先展示已选课程。',
            canRetry: true,
            canExtractNow: true,
            canSkip: true,
            autoCheckFn: async () => (await this.inspectJwxtQueryPage()).status === 'ready'
          });
          if (res.action === 'cancel') throw new CrawlerCancelledError();
          if (res.action === 'skip') return { gradesMap: {}, aiTrainingPassed: false, skipped: true };
          reauthCount = 0;
          continue;
        }
        if (pageState.status === 'need-webvpn') {
          this.setRoute('webvpn');
          await this.step1LoginWebVpn(username, password);
          await this.step2EnterJwxt();
          await this.step3UnifiedAuth(username, password);
        } else {
          await this.loadUrlSafe(this.urls.jwxtSso, 24000);
          await this.step3UnifiedAuth(username, password);
        }
        continue;
      }

      if (pageState.status !== 'ready') {
        const res = await this.requestIntervention({
          step: 5,
          kind: pageState.status === 'captcha' ? 'captcha' : 'popup',
          title: pageState.status === 'captcha' ? '成绩查询页需要验证码' : '成绩查询页出现提示或拦截',
          message: '请在浏览器中关闭弹窗或完成评教后自动继续，也可点「跳过」先展示已选课程。',
          hintText: pageState.popupText || '',
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => (await this.inspectJwxtQueryPage()).status === 'ready'
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') { shouldReload = true; continue; }
        if (res.action === 'skip') return { gradesMap: {}, aiTrainingPassed: false, skipped: true };
        if (res.action === 'extract') {
          const p = this.normalizeGrades((await this.extractGridRows()).rows);
          if (p.count > 0) return p;
          shouldReload = false;
          continue;
        }
      }

      this.progress(92, '正在拉取全部学年成绩...', 5, 'running');
      await this.triggerJwxtTableQuery({ clearNature: false });

      const settle = await this.waitForGridSettle(20000);
      if (!settle.ok && settle.interrupted) {
        const res = await this.requestIntervention({
          step: 5,
          kind: settle.interrupted,
          title: settle.interrupted === 'captcha' ? '成绩查询需要验证码' : '成绩查询出现弹窗',
          message: '请在浏览器中处理后点「读取当前页」，或跳过此步先查看选课记录。',
          hintText: settle.text,
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => await this.hasVisibleGridRows()
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') { shouldReload = true; continue; }
        if (res.action === 'skip') return { gradesMap: {}, aiTrainingPassed: false, skipped: true };
      }

      const ext = await this.extractGridRows();
      const parsed = this.normalizeGrades(ext.rows);
      this.log(`已通过 ${ext.source} 获取 ${parsed.count} 条成绩记录`, parsed.count > 0 ? 'success' : 'warn');
      if (parsed.aiTrainingPassed && parsed.aiCourseInfo) {
        this.log(`自动检测到人工智能培训合格: ${parsed.aiCourseInfo.name}（+2.0学分）`, 'success');
      }
      if (parsed.count > 0) return parsed;

      let emptyAttemptHint = '';
      while (true) {
        const res = await this.requestIntervention({
          step: 5,
          kind: 'empty-data',
          title: '暂未读到成绩记录',
          message: '若刚入学尚未出分请点「跳过」；若浏览器中可手动查询成绩，显示表格后将自动读取。',
          hintText: emptyAttemptHint,
          canRetry: true,
          canExtractNow: true,
          canSkip: true,
          autoCheckFn: async () => await this.hasVisibleGridRows()
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') { shouldReload = true; break; }
        if (res.action === 'skip' || res.action === 'continue') return { gradesMap: {}, aiTrainingPassed: false, skipped: true };
        if (res.action === 'extract' || res.action === 'auto-detected') {
          const p = this.normalizeGrades((await this.extractGridRows()).rows);
          if (p.count > 0) return p;
          emptyAttemptHint = '刚才尝试读取当前页共 0 条成绩：请确认浏览器中表格已显示成绩行，或点「跳过」直接查看选课结果。';
          this.log(emptyAttemptHint, 'warn');
        }
      }
    }
  }

  async runStepWithRecovery(stepNum, stepTitle, fn, { canSkip = true, defaultVal = null } = {}) {
    while (true) {
      this.checkCancelled();
      try {
        return await fn();
      } catch (err) {
        if (err instanceof CrawlerCancelledError) throw err;
        const msg = err?.message || String(err);
        this.log(`${stepTitle} 发生异常: ${msg}`, 'error');
        const res = await this.requestIntervention({
          step: stepNum,
          kind: 'unknown',
          title: `${stepTitle} 遇到异常`,
          message: '已自动暂停并保留当前浏览器页面，请检查后重试或跳过。',
          hintText: msg,
          canRetry: true,
          canSkip,
          canExtractNow: stepNum === 4 || stepNum === 5
        });
        if (res.action === 'cancel') throw new CrawlerCancelledError();
        if (res.action === 'retry') continue;
        if (res.action === 'extract' && (stepNum === 4 || stepNum === 5)) {
          const ext = await this.extractGridRows();
          return stepNum === 4 ? this.normalizeCourses(ext.rows) : this.normalizeGrades(ext.rows);
        }
        return defaultVal;
      }
    }
  }

  async runQuery({ username, password, silentMode = false, networkMode = 'auto' }) {
    if (this.isRunning) return { ok: false, error: '当前已有查询正在执行中' };
    this.isRunning = true;
    this.cancelled = false;
    this.silentMode = Boolean(silentMode);
    const warnings = [];
    let courses = [];
    let gradesMap = {};
    let aiTrainingPassed = false;
    let studentName = '';

    try {
      if (this.lastUsername && this.lastUsername !== username) {
        this.log('检测到切换学号，自动清理旧会话...', 'info');
        await this.clearSession();
      }
      this.lastUsername = username;

      // 通知主进程：收起主窗口 + 弹出左下角置顶极简进度 HUD
      if (this.hudHooks.onQueryStart) this.hudHooks.onQueryStart();

      // 网络通道智能决策：默认优先探测校园网直连（jwxt.fjut.edu.cn），不可达再走 WebVPN
      const requestedMode = ['auto', 'direct', 'webvpn'].includes(networkMode) ? networkMode : 'auto';
      if (requestedMode === 'direct') {
        this.setRoute('direct');
        this.progress(8, '已选择校园网直连，跳过 WebVPN...', 1, 'running');
        this.log('网络通道：强制使用校园网直连（jwxt.fjut.edu.cn），跳过 WebVPN 登录', 'info');
      } else if (requestedMode === 'webvpn') {
        this.setRoute('webvpn');
        this.progress(8, '已选择 WebVPN 通道，准备登录...', 1, 'running');
        this.log('网络通道：强制使用 WebVPN 校外通道（webvpn.fjut.edu.cn）', 'info');
      } else {
        this.setRoute('webvpn');
        this.progress(6, '正在检测网络环境（优先校园网直连）...', 1, 'running');
        this.log('正在探测校园网直连可达性（jwxt.fjut.edu.cn）...', 'info');
        const probe = await this.probeCampusDirect(2800);
        this.checkCancelled();
        if (probe.reachable) {
          this.setRoute('direct');
          this.log(`校园网直连可用（耗时 ${probe.ms}ms），优先直连教务系统，跳过 WebVPN！`, 'success');
          this.progress(18, '检测到校园网直连，已跳过 WebVPN', 2, 'running');
        } else {
          this.setRoute('webvpn');
          this.log(`当前无法直连校园网教务（${probe.reason}），自动切换为 WebVPN 通道`, 'info');
          this.progress(10, '正在切换至 WebVPN 校外通道...', 1, 'running');
        }
      }

      this.ensureAuthWindow(!silentMode);

      if (this.activeRoute === 'direct') {
        const step2Res = await this.runStepWithRecovery(
          2,
          '校园网直连教务系统',
          () => this.step2EnterJwxt({ allowFallbackToWebvpn: requestedMode === 'auto' }),
          { defaultVal: { fallbackToWebvpn: false } }
        );
        if (step2Res && step2Res.fallbackToWebvpn) {
          this.setRoute('webvpn');
          const step1Res = await this.runStepWithRecovery(1, 'WebVPN 登录', () => this.step1LoginWebVpn(username, password), { defaultVal: { studentName: '' } });
          studentName = (step1Res && step1Res.studentName) || '';
          await this.runStepWithRecovery(2, '进入教务系统', () => this.step2EnterJwxt({ allowFallbackToWebvpn: false }), { defaultVal: null });
        }
      } else {
        const step1Res = await this.runStepWithRecovery(1, 'WebVPN 登录', () => this.step1LoginWebVpn(username, password), { defaultVal: { studentName: '' } });
        studentName = (step1Res && step1Res.studentName) || '';
        await this.runStepWithRecovery(2, '进入教务系统', () => this.step2EnterJwxt({ allowFallbackToWebvpn: false }), { defaultVal: null });
      }

      await this.runStepWithRecovery(3, '统一身份认证', () => this.step3UnifiedAuth(username, password), { defaultVal: null });

      if (!studentName) {
        studentName = await this.extractJwxtStudentName();
      }

      courses = await this.runStepWithRecovery(4, '查询选课名单', () => this.step4QueryCourses(username, password), { defaultVal: [] });
      const gradeRes = await this.runStepWithRecovery(5, '查询成绩单', () => this.step5QueryGrades(username, password), { defaultVal: { gradesMap: {}, aiTrainingPassed: false, skipped: true } });

      gradesMap = (gradeRes && gradeRes.gradesMap) || {};
      aiTrainingPassed = Boolean(gradeRes && gradeRes.aiTrainingPassed);
      if (gradeRes && gradeRes.skipped) {
        warnings.push('已跳过成绩查询或暂无成绩，部分公选课显示为「待出分」。');
      }

      this.progress(100, '查询完成，正在打开结果页...', 5, 'done');
      this.log(`查询全部完成（${this.urls.label}）！共获取 ${courses.length} 门选课记录。`, 'success');

      this.hideAuthWindow();
      const result = {
        ok: true,
        routeMode: this.activeRoute,
        routeLabel: this.urls.label,
        courses,
        gradesMap,
        aiTrainingPassed,
        studentName,
        warnings,
        queriedAt: new Date().toISOString()
      };
      this.sendToMain('crawler:result', result);

      // 短暂展示「完成」绿勾后自动关闭左下角 HUD 并恢复置顶展示主窗口结果页
      await sleep(550);
      if (this.hudHooks.onQueryEnd) this.hudHooks.onQueryEnd({ ok: true });
      return result;
    } catch (err) {
      this.hideAuthWindow();
      if (err instanceof CrawlerCancelledError) {
        this.log('查询已中止', 'warn');
        this.progress(0, '已中止', 0, 'idle');
        if (courses.length > 0) {
          warnings.push('查询提前中止，已保留并展示已获取的课程数据。');
          const partial = { ok: true, partial: true, courses, gradesMap, aiTrainingPassed, studentName, warnings, queriedAt: new Date().toISOString() };
          this.sendToMain('crawler:result', partial);
          if (this.hudHooks.onQueryEnd) this.hudHooks.onQueryEnd({ ok: true, partial: true });
          return partial;
        }
        if (this.hudHooks.onQueryEnd) this.hudHooks.onQueryEnd({ ok: false, cancelled: true });
        return { ok: false, cancelled: true, error: err.message };
      }

      const msg = err?.message || String(err);
      this.log(`查询异常: ${msg}`, 'error');
      this.progress(0, `异常: ${msg}`, 0, 'error');
      if (this.hudHooks.onQueryEnd) this.hudHooks.onQueryEnd({ ok: false, error: msg });
      return { ok: false, error: msg };
    } finally {
      this.isRunning = false;
      this.pendingIntervention = null;
      this.sendToMain('crawler:intervention-cleared', { id: 'final', action: 'done' });
    }
  }
}

module.exports = { FjutCrawler };

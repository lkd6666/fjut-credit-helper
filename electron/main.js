const { app, BrowserWindow, ipcMain, dialog, Menu, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const { FjutCrawler } = require('./crawler');
const { parseCourseFile } = require('./excelParser');

app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');

process.on('uncaughtException', (err) => console.error('[Main uncaughtException]', err));
process.on('unhandledRejection', (reason) => console.error('[Main unhandledRejection]', reason));

app.on('certificate-error', (event, webContents, url, error, certificate, callback) => {
  try {
    const parsed = new URL(url);
    if (parsed.hostname.endsWith('.fjut.edu.cn') || parsed.hostname === 'fjut.edu.cn') {
      event.preventDefault();
      callback(true);
      return;
    }
  } catch (_) {}
  callback(false);
});

let mainWindow = null;
let hudWindow = null;
let crawler = null;
let isQuitting = false;
let hudUserMoved = false;
let hudProgrammaticResize = false;

function writeJsonAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf-8');
  fs.renameSync(tmpPath, filePath);
}

function getConfigPath() {
  return path.join(app.getPath('userData'), 'config.json');
}

function getCustomCatalogPath() {
  return path.join(app.getPath('userData'), 'custom_catalog.json');
}

function getBuiltinCatalogPath() {
  return path.join(__dirname, '..', 'data', 'courses_data.json');
}

function getIconPath() {
  return path.join(__dirname, '..', 'assets', 'icon.png');
}

function loadConfigSafe() {
  const defaultCfg = {
    username: '',
    password: '',
    grade: '2024',
    networkMode: 'auto',
    silentMode: false,
    rememberPassword: true,
    theme: 'light',
    wishlist: []
  };
  try {
    const cfgPath = getConfigPath();
    if (fs.existsSync(cfgPath)) {
      return { ...defaultCfg, ...JSON.parse(fs.readFileSync(cfgPath, 'utf-8')) };
    }
  } catch (_) {}
  return defaultCfg;
}

function saveConfigSafe(cfg) {
  try {
    const cfgPath = getConfigPath();
    const toSave = {
      username: String(cfg.username || ''),
      password: cfg.rememberPassword ? String(cfg.password || '') : '',
      grade: String(cfg.grade || '2024'),
      networkMode: ['auto', 'direct', 'webvpn'].includes(cfg.networkMode) ? cfg.networkMode : 'auto',
      silentMode: Boolean(cfg.silentMode),
      rememberPassword: Boolean(cfg.rememberPassword),
      theme: cfg.theme === 'dark' ? 'dark' : 'light',
      wishlist: Array.isArray(cfg.wishlist) ? cfg.wishlist : []
    };
    writeJsonAtomic(cfgPath, toSave);
    if (hudWindow && !hudWindow.isDestroyed()) {
      hudWindow.webContents.send('hud:theme', toSave.theme);
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function loadBuiltinCatalog() {
  try {
    const raw = JSON.parse(fs.readFileSync(getBuiltinCatalogPath(), 'utf-8'));
    if (Array.isArray(raw)) {
      return {
        isCustom: false,
        meta: { title: '2026-2027学年第二学期全校通识选修课可选课程', totalCount: raw.length },
        courses: raw
      };
    }
    return { isCustom: false, ...raw };
  } catch (_) {
    return { isCustom: false, meta: { title: '2026-2027学年第二学期全校通识选修课可选课程', totalCount: 0 }, courses: [] };
  }
}

function loadActiveCatalog() {
  try {
    const customPath = getCustomCatalogPath();
    if (fs.existsSync(customPath)) {
      const raw = JSON.parse(fs.readFileSync(customPath, 'utf-8'));
      if (raw && Array.isArray(raw.courses) && raw.courses.length > 0) {
        return { isCustom: true, ...raw };
      }
    }
  } catch (_) {}
  return loadBuiltinCatalog();
}

// ==================== 左下角极简置顶悬浮进度窗（HUD） ====================

const HUD_COMPACT = { width: 364, height: 144 };
const HUD_EXPANDED = { width: 396, height: 266 };

function applyHudBounds(win, { width, height }, forceBottomLeft = false) {
  if (!win || win.isDestroyed()) return;
  const curBounds = win.getBounds();
  const display = hudUserMoved && !forceBottomLeft
    ? screen.getDisplayMatching(curBounds)
    : screen.getPrimaryDisplay();
  const wa = display.workArea;

  const targetW = Math.round(width || curBounds.width || HUD_COMPACT.width);
  const targetH = Math.max(132, Math.min(380, Math.round(height || curBounds.height || HUD_COMPACT.height)));

  let x;
  let y;
  if (hudUserMoved && !forceBottomLeft) {
    // 保留用户拖拽后的位置，底边锚定向上展开，同时防止超出工作区边缘
    const bottomEdge = curBounds.y + curBounds.height;
    x = Math.max(wa.x + 8, Math.min(curBounds.x, wa.x + wa.width - targetW - 8));
    y = Math.max(wa.y + 8, Math.min(bottomEdge - targetH, wa.y + wa.height - targetH - 8));
  } else {
    x = wa.x + 18;
    y = wa.y + wa.height - targetH - 18;
  }

  hudProgrammaticResize = true;
  win.setBounds({ x, y, width: targetW, height: targetH }, true);
  setTimeout(() => { hudProgrammaticResize = false; }, 120);
}

function ensureHudWindow() {
  if (hudWindow && !hudWindow.isDestroyed()) return hudWindow;

  const wa = screen.getPrimaryDisplay().workArea;
  hudWindow = new BrowserWindow({
    width: HUD_COMPACT.width,
    height: HUD_COMPACT.height,
    x: wa.x + 18,
    y: wa.y + wa.height - HUD_COMPACT.height - 18,
    frame: false,
    transparent: true,
    resizable: false,
    movable: true,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'hudPreload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  hudWindow.setAlwaysOnTop(true, 'floating');
  hudWindow.loadFile(path.join(__dirname, '..', 'renderer', 'hud.html'));

  hudWindow.webContents.once('did-finish-load', () => {
    const cfg = loadConfigSafe();
    hudWindow.webContents.send('hud:theme', cfg.theme || 'light');
  });

  hudWindow.on('moved', () => {
    if (!hudProgrammaticResize && hudWindow && hudWindow.isVisible()) {
      hudUserMoved = true;
    }
  });

  hudWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      hudWindow.hide();
    }
  });

  return hudWindow;
}

function showHudWindow() {
  hudUserMoved = false;
  const hud = ensureHudWindow();
  applyHudBounds(hud, HUD_COMPACT, true);
  const cfg = loadConfigSafe();
  if (!hud.webContents.isLoading()) {
    hud.webContents.send('hud:theme', cfg.theme || 'light');
    hud.webContents.send('hud:update', { type: 'start', silentMode: Boolean(cfg.silentMode) });
  }
  hud.showInactive();
  hud.setAlwaysOnTop(true, 'floating');
}

function hideHudWindow() {
  if (hudWindow && !hudWindow.isDestroyed()) {
    hudWindow.hide();
  }
}

function showMainWindowAndFocus() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.setAlwaysOnTop(true);
  mainWindow.focus();
  setTimeout(() => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.setAlwaysOnTop(false);
    }
  }, 250);
}

// ==================== 主窗口创建 ====================

function createMainWindow() {
  Menu.setApplicationMenu(null);
  const initialCfg = loadConfigSafe();

  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 980,
    minHeight: 660,
    title: '福工选课助手 · 福建理工大学公选课学分查询',
    icon: getIconPath(),
    backgroundColor: initialCfg.theme === 'dark' ? '#0c0f16' : '#f6f7f9',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => mainWindow.show());

  mainWindow.on('closed', () => {
    isQuitting = true;
    mainWindow = null;
    if (crawler) {
      crawler.setQuitting(true);
      if (crawler.authWin && !crawler.authWin.isDestroyed()) crawler.authWin.destroy();
    }
    if (hudWindow && !hudWindow.isDestroyed()) hudWindow.destroy();
    app.quit();
  });

  // 预先创建隐藏的 HUD，确保查询一点击即可零延迟弹出
  ensureHudWindow();

  crawler = new FjutCrawler({
    mainWindow,
    iconPath: getIconPath(),
    hudHooks: {
      onQueryStart: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.hide();
        }
        showHudWindow();
      },
      onProgress: (p) => {
        if (hudWindow && !hudWindow.isDestroyed()) {
          applyHudBounds(hudWindow, HUD_COMPACT);
          hudWindow.webContents.send('hud:update', { type: 'progress', ...p });
        }
      },
      onIntervention: (payload) => {
        const hud = ensureHudWindow();
        applyHudBounds(hud, HUD_EXPANDED);
        hud.show();
        hud.setAlwaysOnTop(true, 'floating');
        hud.webContents.send('hud:update', { type: 'intervention', ...payload });
      },
      onInterventionCleared: (info) => {
        if (hudWindow && !hudWindow.isDestroyed()) {
          applyHudBounds(hudWindow, HUD_COMPACT);
          hudWindow.webContents.send('hud:update', { type: 'intervention-cleared', ...info });
        }
      },
      onQueryEnd: () => {
        hideHudWindow();
        showMainWindowAndFocus();
      }
    }
  });
}

// ==================== IPC ====================

ipcMain.handle('app:info', () => ({
  name: '福工选课助手',
  version: app.getVersion(),
  electron: process.versions.electron
}));

ipcMain.handle('config:load', () => loadConfigSafe());
ipcMain.handle('config:save', (_, cfg) => saveConfigSafe(cfg));
ipcMain.handle('courses:catalog', () => loadActiveCatalog());

ipcMain.handle('catalog:pick-and-parse', async () => {
  try {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '导入教务处选课一览表（支持 .xlsx / .xls / .csv / .json）',
      properties: ['openFile'],
      filters: [
        { name: '选课表格文件', extensions: ['xlsx', 'xls', 'csv', 'tsv', 'json'] },
        { name: '所有文件', extensions: ['*'] }
      ]
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false, canceled: true };
    return parseCourseFile(res.filePaths[0]);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('catalog:parse-path', (_, { filePath, customMapping, headerRowOverride }) => {
  try {
    return parseCourseFile(filePath, customMapping || null, headerRowOverride ?? null);
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('catalog:save-custom', (_, { title, fileName, courses }) => {
  try {
    if (!Array.isArray(courses) || courses.length === 0) return { ok: false, error: '课程列表为空，无法保存' };
    const payload = {
      isCustom: true,
      meta: {
        title: String(title || '自定义导入选课表').trim(),
        sourceFile: String(fileName || ''),
        importedAt: new Date().toISOString(),
        totalCount: courses.length
      },
      courses
    };
    const p = getCustomCatalogPath();
    writeJsonAtomic(p, payload);
    return { ok: true, catalog: payload };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('catalog:reset-default', () => {
  try {
    const p = getCustomCatalogPath();
    if (fs.existsSync(p)) fs.unlinkSync(p);
    return { ok: true, catalog: loadBuiltinCatalog() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('query:start', async (_, params) => {
  if (!crawler) return { ok: false, error: '抓取引擎未初始化' };
  const username = String(params?.username || '').trim();
  // 注意：不对密码执行 trim()，避免误删首尾含空格的合法密码
  const password = String(params?.password || '');
  if (!username || !password) return { ok: false, error: '请先填写学号和统一认证密码' };
  return await crawler.runQuery({
    username,
    password,
    silentMode: Boolean(params?.silentMode),
    networkMode: params?.networkMode || 'auto'
  });
});

ipcMain.handle('query:cancel', () => {
  if (crawler) crawler.cancel();
  return { ok: true };
});

ipcMain.handle('query:clear-session', async () => {
  if (crawler) await crawler.clearSession();
  return { ok: true };
});

ipcMain.handle('browser:open', async () => {
  if (!crawler) return { visible: false };
  const cfg = loadConfigSafe();
  return await crawler.openOrFocusBrowser(cfg.networkMode || 'auto');
});
ipcMain.handle('browser:focus', () => {
  if (crawler) crawler.showAuthWindow();
  return { ok: true };
});
ipcMain.handle('main:show', () => {
  showMainWindowAndFocus();
  return { ok: true };
});
ipcMain.handle('hud:resize', (_, { width, height } = {}) => {
  if (hudWindow && !hudWindow.isDestroyed()) {
    applyHudBounds(hudWindow, { width, height });
  }
  return { ok: true };
});
ipcMain.handle('intervention:resolve', (_, action) => (crawler ? crawler.resolveIntervention(action) : { ok: false }));

ipcMain.handle('diagnostics:export', async (_, payload) => {
  try {
    const res = await dialog.showSaveDialog(mainWindow, {
      title: '导出诊断日志（不含密码）',
      defaultPath: `fjut-logs-${new Date().toISOString().slice(0, 10)}.txt`,
      filters: [{ name: '文本文件', extensions: ['txt', 'log'] }]
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, String(payload?.content || ''), 'utf-8');
    return { ok: true, filePath: res.filePath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => showMainWindowAndFocus());
  app.whenReady().then(createMainWindow);
  app.on('before-quit', () => {
    isQuitting = true;
    if (crawler) crawler.setQuitting(true);
  });
  app.on('window-all-closed', () => {
    isQuitting = true;
    if (crawler) crawler.setQuitting(true);
    app.quit();
  });
}

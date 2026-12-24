/**
 * 福工选课助手 · 交互与动效控制器
 */
(function () {
  'use strict';

  const Logic = window.CreditLogic;
  const CustomSelect = window.CustomSelect;
  const api = window.fjutAPI;

  const STEP_NAMES = {
    1: 'WebVPN 登录',
    2: '进入教务系统',
    3: '统一身份认证',
    4: '查询选课名单',
    5: '查询成绩统计'
  };

  const KIND_META = {
    captcha: { label: '图形验证码', cls: 'warn' },
    slider: { label: '滑块验证', cls: 'warn' },
    'login-error': { label: '登录异常', cls: 'err' },
    popup: { label: '页面弹窗拦截', cls: 'warn' },
    network: { label: '网络异常', cls: 'err' },
    'empty-data': { label: '数据待确认', cls: 'info' },
    timeout: { label: '等待超时', cls: 'warn' },
    unknown: { label: '未知状态', cls: 'warn' }
  };

  const state = {
    activeTab: 'overview',
    config: {
      username: '',
      password: '',
      grade: '2024',
      networkMode: 'auto',
      silentMode: false,
      rememberPassword: true,
      theme: 'light',
      wishlist: []
    },
    isCustomCatalog: false,
    catalogMeta: { title: '2026-2027学年第二学期全校通识选修课可选课程', totalCount: 0 },
    catalog: [],
    importDraft: null,
    importMappingSelects: [],
    importHeaderRowSelect: null,
    appVersion: '2.0.0',
    isRunning: false,
    hasQueried: false,
    queriedAt: null,
    rawCourses: [],
    gradesMap: {},
    aiTrainingDetected: false,
    aiTrainingOverride: null,
    studentName: '',
    lastRouteLabel: '',
    warnings: [],
    analysis: null,
    lastDisplayedCredits: 0,

    courseFilter: 'all',
    courseSearch: '',
    recMode: 'smart',
    recGradeFilter: 'match',
    recCampusFilter: 'all',
    recModuleFilter: 'all',
    recTypeFilter: 'all',
    recSearch: '',
    wishlist: new Set(),

    logs: [],
    logFilter: 'all'
  };

  const selects = {};
  const $ = (id) => document.getElementById(id);

  function escapeHtml(s) {
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function showToast(msg, type = 'info', duration = null) {
    const stack = $('toast-container');
    while (stack.children.length >= 4) {
      stack.firstElementChild.remove();
    }

    const ms = duration || (
      type === 'error' ? 5000 :
      type === 'warn' ? 3600 :
      String(msg || '').length > 26 ? 4200 : 2300
    );

    const el = document.createElement('div');
    el.className = `toast toast-${type}`;
    el.title = '点击立即关闭';
    el.innerHTML = `<span class="toast-dot"></span><span class="toast-msg">${escapeHtml(msg)}</span>`;
    stack.appendChild(el);

    let timer = null;
    const dismiss = () => {
      if (el.dataset.closing) return;
      el.dataset.closing = '1';
      if (timer) clearTimeout(timer);
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px) scale(0.97)';
      el.style.transition = 'all 0.22s ease';
      setTimeout(() => el.remove(), 230);
    };

    const scheduleDismiss = (delay) => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(dismiss, delay);
    };

    el.addEventListener('click', dismiss);
    el.addEventListener('mouseenter', () => { if (timer) clearTimeout(timer); });
    el.addEventListener('mouseleave', () => scheduleDismiss(1200));
    scheduleDismiss(ms);
  }

  async function copyText(text, tip) {
    try {
      await navigator.clipboard.writeText(text);
    } catch (_) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    showToast(tip || '已复制', 'success');
  }

  // ==================== 丝滑滑动指示器与数值补间动画 ====================

  function updateNavSlider() {
    const nav = $('sidebar-nav');
    const active = nav && nav.querySelector('.nav-item.active');
    const slider = $('nav-slider');
    if (!active || !slider) return;
    slider.style.transform = `translateY(${active.offsetTop}px)`;
    slider.style.height = `${active.offsetHeight}px`;
  }

  function updateSegSlider(wrapId, sliderId) {
    const wrap = $(wrapId);
    const slider = $(sliderId);
    const active = wrap && wrap.querySelector('.seg-btn.active');
    if (!active || !slider) return;
    slider.style.width = `${active.offsetWidth}px`;
    slider.style.transform = `translateX(${active.offsetLeft - 3}px)`;
  }

  function animateCreditNumber(el, from, to, duration = 620) {
    const start = performance.now();
    const tick = (now) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const cur = from + (to - from) * eased;
      el.textContent = cur.toFixed(1);
      if (t < 1) requestAnimationFrame(tick);
      else el.textContent = to.toFixed(1);
    };
    requestAnimationFrame(tick);
  }

  // ==================== 主题与账号配置 ====================

  function applyTheme(theme) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    state.config.theme = t;
    $('icon-sun').classList.toggle('hidden', t !== 'dark');
    $('icon-moon').classList.toggle('hidden', t === 'dark');
  }

  function updateDockAccount() {
    const u = state.config.username || '';
    const display = state.studentName || u || '点击配置学号';
    const netText = state.config.networkMode === 'direct'
      ? '校园网直连'
      : state.config.networkMode === 'webvpn'
        ? 'WebVPN'
        : '智能直连';
    $('dock-avatar').textContent = state.studentName ? state.studentName.slice(-1) : (u ? u.slice(-2) : '学');
    $('dock-user').textContent = display;
    $('dock-sub').textContent = `${state.config.grade}级 · ${netText}${state.config.silentMode ? ' · 静默' : ''}`;
  }

  function persistConfig() {
    state.config.wishlist = Array.from(state.wishlist);
    updateDockAccount();
    if (api) api.saveConfig(state.config).catch(() => {});
  }

  function resetPasswordVisibility() {
    const pwdInput = $('input-password');
    if (pwdInput) pwdInput.type = 'password';
    if ($('icon-eye-open')) $('icon-eye-open').classList.remove('hidden');
    if ($('icon-eye-off')) $('icon-eye-off').classList.add('hidden');
  }

  function flashInvalidField(el) {
    if (!el) return;
    el.classList.remove('input-invalid');
    void el.offsetWidth;
    el.classList.add('input-invalid');
    el.focus();
    setTimeout(() => el.classList.remove('input-invalid'), 900);
  }

  function openAccountModal() {
    $('input-username').value = state.config.username || '';
    $('input-password').value = state.config.password || '';
    $('input-username').classList.remove('input-invalid');
    $('input-password').classList.remove('input-invalid');
    resetPasswordVisibility();
    $('chk-silent').checked = Boolean(state.config.silentMode);
    $('chk-remember').checked = state.config.rememberPassword !== false;
    selects.grade.setValue(state.config.grade || '2024', true);
    selects.network.setValue(state.config.networkMode || 'auto', true);
    $('account-modal').classList.remove('hidden');
    requestAnimationFrame(() => {
      if (!$('input-username').value.trim()) $('input-username').focus();
      else if (!$('input-password').value) $('input-password').focus();
      else $('input-username').focus();
    });
  }

  function closeAccountModal() {
    $('account-modal').classList.add('hidden');
    resetPasswordVisibility();
  }

  function saveAccountForm(requireCredentials = false) {
    const username = $('input-username').value.trim();
    const password = $('input-password').value;
    if (requireCredentials) {
      if (!username) {
        flashInvalidField($('input-username'));
        showToast('请先输入福建理工大学学号', 'warn');
        return false;
      }
      if (!password) {
        flashInvalidField($('input-password'));
        showToast('请先输入统一认证密码', 'warn');
        return false;
      }
    }
    state.config.username = username;
    state.config.password = password;
    state.config.grade = selects.grade.getValue() || '2024';
    state.config.networkMode = selects.network.getValue() || 'auto';
    state.config.silentMode = $('chk-silent').checked;
    state.config.rememberPassword = $('chk-remember').checked;
    persistConfig();
    recalculateAndRender();
    return true;
  }

  /**
   * 根据当前激活的选课表（内置或用户导入）动态刷新校区、模块、年级筛选下拉项与页面文案
   */
  function applyCatalogToUI(catalogData) {
    if (!catalogData) return;
    state.isCustomCatalog = Boolean(catalogData.isCustom);
    state.catalogMeta = catalogData.meta || { title: '2026-2027学年第二学期全校通识选修课可选课程', totalCount: 0 };
    state.catalog = Array.isArray(catalogData.courses) ? catalogData.courses : [];

    // 清理预选清单中在当前课程表里不再存在的失效 ID，避免底部悬浮胶囊显示“预选 0 门”
    const validIds = new Set(state.catalog.map((c, idx) => `${String(c['课程代码'] || '').trim()}-${idx}`));
    let pruned = false;
    for (const id of Array.from(state.wishlist)) {
      if (!validIds.has(id)) {
        state.wishlist.delete(id);
        pruned = true;
      }
    }
    if (pruned) persistConfig();

    const catTitle = state.catalogMeta.title || '全校通识选修课可选课程';
    $('rec-catalog-eyebrow').textContent = catTitle;
    $('btn-reset-catalog').classList.toggle('hidden', !state.isCustomCatalog);

    const welcomeBrowseBtn = $('btn-welcome-browse');
    if (welcomeBrowseBtn) {
      welcomeBrowseBtn.textContent = state.catalog.length > 0
        ? `浏览 ${state.catalog.length} 门可选课程`
        : '浏览可选通识课程';
    }

    const allBtn = document.querySelector('#recommend-mode-switch [data-mode="all"]');
    if (allBtn) allBtn.textContent = `全部 ${state.catalog.length} 门`;

    const mods = Array.from(new Set(state.catalog.map((c) => c['课程归属']).filter(Boolean))).sort();
    selects.recModule.setOptions([
      { value: 'all', label: '全部课程归属' },
      ...mods.map((m) => ({ value: m, label: m }))
    ], false);

    const campuses = Array.from(new Set(state.catalog.map((c) => c['校区名称']).filter(Boolean)));
    selects.recCampus.setOptions([
      { value: 'all', label: '全部校区' },
      ...campuses.map((cp) => ({ value: cp, label: cp }))
    ], false);

    const rawGrades = Array.from(new Set(state.catalog.map((c) => c['选课年级']).filter(Boolean)));
    selects.recGrade.setOptions([
      { value: 'match', label: '适配当前年级' },
      { value: 'all', label: '全部选课年级' },
      ...rawGrades.map((g) => ({ value: `exact:${g}`, label: g }))
    ], false);

    state.recCampusFilter = 'all';
    state.recModuleFilter = 'all';
    state.recTypeFilter = 'all';
    syncRecFiltersUI();
    renderRecommendations();
  }

  // ==================== 高兼容选课表导入浮层逻辑 ====================

  function destroyImportSelects() {
    for (const s of state.importMappingSelects) {
      if (s && typeof s.destroy === 'function') s.destroy();
    }
    state.importMappingSelects = [];
    if (state.importHeaderRowSelect && typeof state.importHeaderRowSelect.destroy === 'function') {
      state.importHeaderRowSelect.destroy();
    }
    state.importHeaderRowSelect = null;
  }

  function updateImportStatusUI(parsed) {
    const count = (parsed.courses || []).length;
    const statsBadge = $('imp-stats-badge');
    statsBadge.textContent = `共识别 ${count} 门课程`;
    statsBadge.className = `dot-tag ${count > 0 ? 'ok' : 'warn'}`;

    const sheetInfo = (parsed.sheetsSummary || []).map((s) => `${s.name}(${s.count}门)`).join('、');
    $('imp-file-desc').textContent = `${parsed.fileName}${sheetInfo ? ` · 工作表：${sheetInfo}` : ''}`;

    const notes = [];
    if (parsed.stoppedCount > 0) notes.push(`已过滤 ${parsed.stoppedCount} 门停开/不可选`);
    if (parsed.skippedCount > 0) notes.push(`跳过 ${parsed.skippedCount} 行说明/表头`);
    $('imp-extra-note').textContent = notes.join(' · ');

    const alertEl = $('imp-manual-alert');
    if (parsed.needsManualMapping || count === 0) {
      alertEl.textContent = parsed.warning || '当前列映射暂未识别到有效课程，请确认「表头所在行」与「课程名称」对应列。';
      alertEl.classList.remove('hidden');
    } else {
      alertEl.classList.add('hidden');
    }

    $('btn-confirm-import').disabled = count === 0;
  }

  function openImportPreview(parsed, { keepTitle = null, keepMappingOpen = false } = {}) {
    state.importDraft = parsed;
    $('imp-format-badge').textContent = parsed.format || 'EXCEL';
    $('input-import-title').value = keepTitle !== null ? keepTitle : (parsed.suggestedTitle || '');
    updateImportStatusUI(parsed);

    const mapBox = $('imp-mapping-box');
    const mapPanel = $('imp-mapping-panel');
    const mapGrid = $('imp-mapping-grid');
    const headerRowWrap = $('imp-header-row-wrap');
    destroyImportSelects();

    if (Array.isArray(parsed.headers) && parsed.headers.length > 0 && Array.isArray(parsed.fieldDefs)) {
      mapBox.classList.remove('hidden');

      // 表头行手动切换选择器（兼容前几行存在大标题、多级表头的复杂课表）
      if (Array.isArray(parsed.rowPreviews) && parsed.rowPreviews.length > 1) {
        headerRowWrap.classList.remove('hidden');
        const headerRowOpts = parsed.rowPreviews.map((r) => ({
          value: String(r.rowIndex),
          label: `第 ${r.rowIndex + 1} 行：${r.preview}`
        }));
        const curHeaderRow = String(parsed.headerRowIdx ?? 0);
        const slot = $('sel-imp-header-row');
        slot.innerHTML = '';
        state.importHeaderRowSelect = new CustomSelect(slot, {
          size: 'sm',
          value: curHeaderRow,
          options: headerRowOpts,
          onChange: async (newRowVal) => {
            if (!state.importDraft || !api) return;
            try {
              const titleNow = $('input-import-title').value;
              const reparsed = await api.parseCatalogPath(state.importDraft.filePath, null, parseInt(newRowVal, 10));
              if (reparsed && reparsed.ok) {
                openImportPreview(reparsed, { keepTitle: titleNow, keepMappingOpen: true });
              } else if (reparsed && reparsed.error) {
                showToast(reparsed.error, 'error');
              }
            } catch (err) {
              showToast(`切换表头行失败：${err.message}`, 'error');
            }
          }
        });
      } else {
        headerRowWrap.classList.add('hidden');
      }

      const colOpts = [
        { value: '-1', label: '（不映射 / 留空）' },
        ...parsed.headers.map((h, idx) => ({ value: String(idx), label: `${h} (列${idx + 1})` }))
      ];
      const coreKeys = ['课程名称', '课程代码', '课程归属', '学分', '校区名称', '教师', '上课时间', '上课地点', '选课年级', '任务人数', '开课学院', '备注'];
      const fields = parsed.fieldDefs.filter((f) => coreKeys.includes(f.key));
      mapGrid.innerHTML = '';

      for (const f of fields) {
        const wrap = document.createElement('div');
        wrap.className = 'map-field';
        wrap.innerHTML = `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}</label><div class="map-sel-slot"></div>`;
        mapGrid.appendChild(wrap);
        const curCol = parsed.mapping && parsed.mapping[f.key] !== undefined ? String(parsed.mapping[f.key]) : '-1';
        const sel = new CustomSelect(wrap.querySelector('.map-sel-slot'), {
          size: 'sm',
          value: curCol,
          options: colOpts,
          onChange: async (newColVal) => {
            if (!state.importDraft || !api) return;
            try {
              const nextMap = { ...(state.importDraft.mapping || {}) };
              nextMap[f.key] = parseInt(newColVal, 10);
              const headerRowIdx = state.importDraft.headerRowIdx ?? null;
              const reparsed = await api.parseCatalogPath(state.importDraft.filePath, nextMap, headerRowIdx);
              if (reparsed && reparsed.ok) {
                state.importDraft = reparsed;
                updateImportStatusUI(reparsed);
                renderImportPreviewRows(reparsed.courses);
              } else if (reparsed && reparsed.error) {
                showToast(reparsed.error, 'error');
              }
            } catch (err) {
              showToast(`更新列映射失败：${err.message}`, 'error');
            }
          }
        });
        state.importMappingSelects.push(sel);
      }

      const shouldOpen = Boolean(keepMappingOpen || parsed.needsManualMapping || (parsed.courses || []).length === 0);
      mapPanel.classList.toggle('hidden', !shouldOpen);
      $('btn-toggle-mapping').classList.toggle('open', shouldOpen);
    } else {
      mapBox.classList.add('hidden');
    }

    renderImportPreviewRows(parsed.courses);
    $('import-modal').classList.remove('hidden');
  }

  function renderImportPreviewRows(courses) {
    const tbody = $('imp-preview-tbody');
    if (!courses || courses.length === 0) {
      tbody.innerHTML = '<tr><td colspan="6" class="empty-view" style="padding:20px 10px;">暂未识别出课程行，请在上方调整「表头所在行」或「课程名称」对应列</td></tr>';
      return;
    }
    tbody.innerHTML = courses
      .slice(0, 5)
      .map((c) => `
        <tr>
          <td title="${escapeHtml(c['课程名称'])}">${escapeHtml(c['课程名称'])}</td>
          <td><code>${escapeHtml(c['课程代码'] || '—')}</code></td>
          <td title="${escapeHtml(c['课程归属'])}">${escapeHtml(c['课程归属'] || '—')}</td>
          <td>${Logic.parseCredit(c['学分']).toFixed(1)}</td>
          <td>${escapeHtml(c['校区名称'] || '—')}</td>
          <td>${escapeHtml(c['选课年级'] || '—')}</td>
        </tr>
      `)
      .join('');
  }

  function closeImportModal() {
    $('import-modal').classList.add('hidden');
    $('imp-mapping-panel').classList.add('hidden');
    $('btn-toggle-mapping').classList.remove('open');
    destroyImportSelects();
  }

  async function handlePickCatalogFile() {
    if (!api) return;
    try {
      const res = await api.pickAndParseCatalog();
      if (!res || res.canceled) return;
      if (!res.ok) {
        showToast(res.error || '解析选课表失败', 'error');
        return;
      }
      openImportPreview(res);
    } catch (err) {
      showToast(`打开选课表失败：${err.message}`, 'error');
    }
  }

  async function handleDropFilePath(filePath) {
    if (!api || !filePath) return;
    try {
      const res = await api.parseCatalogPath(filePath, null, null);
      if (!res || !res.ok) {
        showToast((res && res.error) || '未能解析该文件，请拖入 .xlsx / .xls / .csv / .json 选课表', 'error');
        return;
      }
      openImportPreview(res);
    } catch (err) {
      showToast(`解析拖入文件失败：${err.message}`, 'error');
    }
  }

  // ==================== 导航切换 ====================

  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.stage-view').forEach((sec) => {
      sec.classList.toggle('active', sec.id === `view-${tabName}`);
    });
    updateNavSlider();
    requestAnimationFrame(() => {
      if (tabName === 'courses') updateSegSlider('courses-filter-pills', 'courses-seg-slider');
      if (tabName === 'recommend') updateSegSlider('recommend-mode-switch', 'rec-mode-slider');
      if (tabName === 'logs') updateSegSlider('logs-filter-pills', 'logs-seg-slider');
    });
    updateWishlistVisibility();
  }

  // ==================== 查询启动与进度 ====================

  async function triggerStartQuery() {
    if (state.isRunning) return;
    if (!state.config.username || !state.config.password) {
      openAccountModal();
      showToast('请先填写学号和统一认证密码', 'warn');
      return;
    }

    state.aiTrainingOverride = null;
    setRunningState(true);
    updateProgress({ percent: 5, text: '正在启动教务查询...', stepState: 'running' });

    try {
      const res = await api.startQuery({
        username: state.config.username,
        password: state.config.password,
        silentMode: Boolean(state.config.silentMode),
        networkMode: state.config.networkMode || 'auto'
      });
      if (res && !res.ok && !res.cancelled) {
        showToast(`查询失败：${res.error || '请查看运行日志'}`, 'error');
      } else if (res && res.cancelled && !res.partial) {
        showToast('已中止本次学分查询', 'warn');
      }
    } catch (err) {
      showToast(`查询异常：${err.message || '请查看运行日志'}`, 'error');
    } finally {
      setRunningState(false);
    }
  }

  function setRunningState(running) {
    state.isRunning = running;
    $('btn-start-query').disabled = running;
    $('btn-clear-session').disabled = running;
    $('btn-start-label').textContent = running ? '正在查询...' : (state.hasQueried ? '重新查询' : '开始查询学分');
    $('query-pulse-dot').classList.toggle('running', running);
    $('btn-cancel-query').classList.toggle('hidden', !running);
    $('dock-progress').classList.toggle('show', running);
  }

  function updateProgress({ percent, text, stepState }) {
    if (typeof percent === 'number') {
      $('progress-fill').style.width = `${Math.max(0, Math.min(100, percent))}%`;
      $('progress-percent').textContent = `${Math.round(percent)}%`;
    }
    if (text) $('progress-text').textContent = text;
    if (stepState === 'done') {
      setTimeout(() => {
        if (!state.isRunning) $('dock-progress').classList.remove('show');
      }, 1500);
    }
  }

  // ==================== 日志 ====================

  function addLog(entry) {
    state.logs.push(entry);
    if (state.logs.length > 500) state.logs.shift();
    $('badge-logs').textContent = String(state.logs.length);
    renderLogs();
  }

  function renderLogs() {
    const box = $('log-terminal');
    const filtered = state.logFilter === 'all' ? state.logs : state.logs.filter((l) => l.level === state.logFilter);
    if (filtered.length === 0) {
      box.innerHTML = '<div class="empty-view">暂无日志记录</div>';
      return;
    }
    const labels = { info: 'INFO', success: 'OK', warn: 'WARN', error: 'ERR' };
    box.innerHTML = filtered
      .map((l) => `<div class="log-row"><span class="log-t">${escapeHtml(l.time)}</span><span class="log-l ${escapeHtml(l.level)}">${labels[l.level] || 'INFO'}</span><span class="log-m">${escapeHtml(l.message)}</span></div>`)
      .join('');
    box.scrollTop = box.scrollHeight;
  }

  // ==================== 学分分析与渲染 ====================

  function renderEmptyPlan() {
    const req = Logic.getRequirementByGrade(state.config.grade);
    $('empty-plan-label').textContent = req.label;
    $('empty-plan-note').textContent = req.note;
    $('empty-plan-total').innerHTML = `${req.total.toFixed(1)} <span>学分</span>`;
    $('empty-plan-modules').innerHTML = req.modules
      .map((m) => `<div class="plan-mod-pill"><span>${escapeHtml(m.name)}</span><strong>≥ ${m.required.toFixed(1)} 分</strong></div>`)
      .join('');
  }

  function recalculateAndRender() {
    renderEmptyPlan();
    updateDockAccount();

    if (!state.hasQueried) {
      $('overview-empty').classList.remove('hidden');
      $('overview-data').classList.add('hidden');
      renderRecommendations();
      return;
    }

    state.analysis = Logic.analyzeCredits({
      courses: state.rawCourses,
      gradesMap: state.gradesMap,
      grade: state.config.grade,
      aiTrainingPassed: state.aiTrainingDetected,
      aiTrainingOverride: state.aiTrainingOverride
    });

    $('overview-empty').classList.add('hidden');
    $('overview-data').classList.remove('hidden');

    renderOverview();
    renderCoursesTable();
    renderRecommendations();
    updateBadges();
  }

  function updateBadges() {
    const a = state.analysis;
    if (!a) return;
    const ob = $('badge-overview');
    ob.classList.remove('hidden', 'ok', 'warn');
    if (a.allSatisfied) {
      ob.textContent = '达标';
      ob.classList.add('ok');
    } else {
      ob.textContent = a.totalDeficit > 0 ? `-${a.totalDeficit.toFixed(1)}` : `缺${a.missingModules.length}项`;
      ob.classList.add('warn');
    }
    $('badge-courses').textContent = String(a.publicCourses.length);
  }

  function jumpToCoursesWithFilter(filterKey) {
    state.courseFilter = filterKey || 'all';
    document.querySelectorAll('#courses-filter-pills .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.filter === state.courseFilter);
    });
    renderCoursesTable();
    switchTab('courses');
  }

  function renderOverview() {
    const a = state.analysis;
    const displayName = state.studentName || state.config.username || '我的';
    let timeSuffix = '';
    if (state.queriedAt) {
      const d = new Date(state.queriedAt);
      if (!Number.isNaN(d.getTime())) {
        const hh = String(d.getHours()).padStart(2, '0');
        const mm = String(d.getMinutes()).padStart(2, '0');
        timeSuffix = ` · 更新于 ${hh}:${mm}`;
      }
    }
    const routeSuffix = state.lastRouteLabel ? ` · ${state.lastRouteLabel}` : '';
    $('dash-student-meta').textContent = `${displayName} · ${a.grade}级 · ${a.requirement.label}${routeSuffix}${timeSuffix}`;
    $('dash-headline').textContent = a.allSatisfied
      ? '公选课学分已全部达标'
      : (a.totalDeficit > 0 ? `距离达标还差 ${a.totalDeficit.toFixed(1)} 学分` : `还有 ${a.missingModules.length} 个必修模块待补齐`);

    const warnEl = $('overview-warnings');
    if (state.warnings.length > 0) {
      warnEl.classList.remove('hidden');
      warnEl.innerHTML = state.warnings.map((w) => `<div class="notice-line">${escapeHtml(w)}</div>`).join('');
    } else {
      warnEl.classList.add('hidden');
    }

    // 环形图平滑过渡 + 数值计数动画
    const circ = 2 * Math.PI * 41;
    const arc = $('gauge-arc');
    arc.style.strokeDashoffset = (circ * (1 - a.totalPercent / 100)).toFixed(2);
    arc.classList.toggle('ok', a.totalDeficit === 0);

    animateCreditNumber($('kpi-total-earned'), state.lastDisplayedCredits, a.totalCredits);
    state.lastDisplayedCredits = a.totalCredits;
    $('kpi-total-req').textContent = `/ ${a.requiredTotal.toFixed(1)}`;
    $('kpi-total-badge').textContent = a.totalDeficit === 0 ? `已达标 · 超出 ${a.totalSurplus.toFixed(1)} 分` : `还差 ${a.totalDeficit.toFixed(1)} 学分`;
    $('kpi-total-badge').style.color = a.totalDeficit === 0 ? 'var(--emerald)' : 'var(--text)';
    $('kpi-pure-detail').textContent = `合格公选课 ${a.pureCourseCredits.toFixed(1)} 分${a.aiTrainingCredit > 0 ? ' + AI 培训 2.0 分' : ''}`;

    // 课程统计
    $('kpi-pub-count').textContent = `共 ${a.publicCourses.length} 门`;
    $('kpi-pass-cnt').textContent = String(a.passedPublic.length);
    $('kpi-pending-cnt').textContent = String(a.pendingPublic.length);
    $('kpi-fail-cnt').textContent = String(a.failedPublic.length);
    $('kpi-projected-meta').textContent = a.pendingCredits > 0
      ? `含待出分预计 ${a.projectedTotalCredits.toFixed(1)} 学分`
      : (a.retakeCount > 0 ? `含 ${a.retakeCount} 门补考/重修通过` : '所有公选课均已出分');

    // AI 培训
    $('toggle-ai-override').checked = a.aiTrainingEffective;
    $('kpi-ai-badge').textContent = a.aiTrainingEffective
      ? (a.aiTrainingDetected ? '成绩单已合格' : '手动试算')
      : '未计入';
    $('kpi-ai-note').textContent = a.aiTrainingEffective
      ? '已计入总学分 +2.0（不占特定模块）'
      : '成绩单未检测到，可切换右侧开关试算';
    $('kpi-career-note').classList.toggle('hidden', !a.careerPlanningAdjusted);

    // 必修模块卡片
    const doneMods = a.requiredModulesProgress.filter((m) => m.satisfied).length;
    $('kpi-mod-summary').textContent = `${doneMods} / ${a.requiredModulesProgress.length} 项已达标`;
    $('required-modules-grid').innerHTML = a.requiredModulesProgress
      .map((m) => `
        <div class="mod-item">
          <div class="mod-top">
            <span class="mod-name">${escapeHtml(m.name)}</span>
            <span class="mod-state ${m.satisfied ? 'ok' : 'need'}">${m.earned.toFixed(1)} / ${m.required.toFixed(1)}</span>
          </div>
          <div class="bar-track">
            <div class="bar-fill ${m.satisfied ? 'ok' : 'need'}" style="width: ${m.percent}%"></div>
          </div>
          <div class="mod-foot">
            <span>${m.courses.length > 0 ? m.courses.map((c) => escapeHtml(c['课程名称'])).join('、') : '暂无已通过课程'}</span>
            ${!m.satisfied ? `<button class="link-btn" type="button" data-jump-module="${escapeHtml(m.name)}">去选课 →</button>` : '<span style="color:var(--emerald);font-weight:600;">已达标</span>'}
          </div>
        </div>
      `)
      .join('');

    document.querySelectorAll('[data-jump-module]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.jumpModule;
        state.recMode = 'smart';
        state.recGradeFilter = 'match';
        const modOpts = selects.recModule.options.map((o) => o.value);
        const matched = modOpts.find((v) => v !== 'all' && Logic.matchesModule(v, target));
        state.recModuleFilter = matched || 'all';
        syncRecFiltersUI();
        renderRecommendations();
        switchTab('recommend');
      });
    });

    // 其他已修模块
    const otherSum = a.otherModules.reduce((s, m) => s + m.earned, 0);
    $('other-modules-total').textContent = `${otherSum.toFixed(1)} 分`;
    $('other-modules-list').innerHTML = a.otherModules.length === 0
      ? '<div class="empty-view" style="padding:20px 0;">暂无其他已修模块</div>'
      : a.otherModules
          .map((m) => `
            <div class="list-row">
              <div>
                <div class="list-row-title">${escapeHtml(m.name)}</div>
                <div class="list-row-sub">${m.courses.map((c) => escapeHtml(c['课程名称'])).join(' · ')}</div>
              </div>
              <strong style="font-variant-numeric:tabular-nums;">${m.earned.toFixed(1)} 分</strong>
            </div>
          `)
          .join('');

    // 待出分与不合格（点击可直接跳到已选课程筛选页）
    const attn = [
      ...a.failedPublic.map((c) => ({ type: 'failed', c })),
      ...a.pendingPublic.map((c) => ({ type: 'pending', c }))
    ];
    $('attention-count').textContent = `${attn.length} 门`;
    $('attention-courses-list').innerHTML = attn.length === 0
      ? '<div class="empty-view" style="padding:20px 0;">全部正常，无不合格或待出分公选课</div>'
      : attn
          .map(({ type, c }) => `
            <div class="list-row clickable" data-jump-course-filter="${type}" title="点击查看已选课程明细">
              <div>
                <div class="list-row-title">${escapeHtml(c['课程名称'])}</div>
                <div class="list-row-sub">${escapeHtml(c['课程归属'] || '公选课')} · ${c._effectiveCredit.toFixed(1)} 学分</div>
              </div>
              <span class="dot-tag ${type === 'failed' ? 'err' : 'warn'}">${type === 'failed' ? escapeHtml(c._grade || '不合格') : '待出分'}</span>
            </div>
          `)
          .join('');
  }

  // ==================== 已选课程表 ====================

  function renderCoursesTable() {
    const emptyEl = $('courses-empty-state');
    const wrapEl = $('courses-table-wrap');
    const tbody = $('courses-tbody');

    if (!state.hasQueried || !state.analysis || state.analysis.allCourses.length === 0) {
      emptyEl.classList.remove('hidden');
      wrapEl.classList.add('hidden');
      return;
    }
    emptyEl.classList.add('hidden');
    wrapEl.classList.remove('hidden');

    const q = state.courseSearch.trim().toLowerCase();
    const list = state.analysis.allCourses.filter((c) => {
      if (state.courseFilter === 'public' && !c._isPublic) return false;
      if (state.courseFilter === 'passed' && c._status !== 'passed' && c._status !== 'retake') return false;
      if (state.courseFilter === 'retake' && c._status !== 'retake') return false;
      if (state.courseFilter === 'pending' && c._status !== 'pending') return false;
      if (state.courseFilter === 'failed' && c._status !== 'failed') return false;
      if (q) {
        const hay = `${c['课程名称']} ${c['课程代码']} ${c['课程归属']} ${c['课程性质']} ${c['学年']}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if (list.length === 0) {
      tbody.innerHTML = '<tr><td colspan="5" class="empty-view">当前筛选条件下没有匹配的课程记录</td></tr>';
      return;
    }

    const badge = (c) => {
      if (c._resolvedByRetake) {
        return `<span class="dot-tag muted" title="该课程后续已重修通过，此处不计为挂科">${escapeHtml(c._grade || '原未过')} · 已重修过</span>`;
      }
      if (c._duplicateIgnored) {
        return `<span class="dot-tag muted" title="同一门课程已计分一次，重复记录不叠加学分">${escapeHtml(c._grade || '重复')} · 不重复计分</span>`;
      }
      if (c._status === 'passed') return `<span class="dot-tag ok">${escapeHtml(c._grade)}</span>`;
      if (c._status === 'retake') return `<span class="dot-tag info">${escapeHtml(c._grade)} · 重修过</span>`;
      if (c._status === 'failed') return `<span class="dot-tag err">${escapeHtml(c._grade)}</span>`;
      return '<span class="dot-tag warn">待出分</span>';
    };

    tbody.innerHTML = list
      .map((c) => `
        <tr>
          <td>
            <div style="font-weight:600;font-variant-numeric:tabular-nums;">${escapeHtml(c['学年'] || '—')}</div>
            <div style="font-size:11.5px;color:var(--text-muted);">第 ${escapeHtml(c['学期'] || '—')} 学期</div>
          </td>
          <td>
            <div style="font-weight:600;display:flex;align-items:center;gap:7px;">
              <span>${escapeHtml(c['课程名称'])}</span>
              ${c._isPublic ? '<span class="dot-tag ok" style="font-size:10.5px;padding:1px 7px;">公选</span>' : ''}
            </div>
            <div style="margin-top:2px;font-size:11.5px;color:var(--text-muted);">
              ${c['课程代码'] ? `<button class="code-chip" data-copy="${escapeHtml(c['课程代码'])}" title="点击复制代码">${escapeHtml(c['课程代码'])}</button>` : ''}
              ${c['课程性质'] ? ` · ${escapeHtml(c['课程性质'])}` : ''}
            </div>
          </td>
          <td style="color:var(--text-2);font-size:12.5px;">${escapeHtml(c['课程归属'] || '—')}</td>
          <td class="text-right" style="font-weight:700;font-variant-numeric:tabular-nums;">
            ${c._effectiveCredit.toFixed(1)}
            ${c._careerAdjusted ? '<div style="font-size:10.5px;font-weight:500;color:var(--brand);">原1.0折算</div>' : ''}
          </td>
          <td class="text-right">${badge(c)}</td>
        </tr>
      `)
      .join('');
  }

  // ==================== 2026-2027-2 极简推荐与选课库 ====================

  function syncRecFiltersUI() {
    document.querySelectorAll('#recommend-mode-switch .seg-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === state.recMode);
    });
    updateSegSlider('recommend-mode-switch', 'rec-mode-slider');
    selects.recGrade.setValue(state.recGradeFilter, true);
    selects.recCampus.setValue(state.recCampusFilter, true);
    selects.recModule.setValue(state.recModuleFilter, true);
    selects.recType.setValue(state.recTypeFilter, true);
    $('rec-search').value = state.recSearch;
  }

  function renderRecommendations() {
    const grade = state.config.grade || '2024';
    const allRecs = Logic.generateRecommendations({
      catalog: state.catalog,
      analysis: state.analysis,
      grade,
      onlyMatchGrade: false,
      catalogTitle: state.catalogMeta.title || ''
    });

    const q = state.recSearch.trim().toLowerCase();
    const hasMissing = Boolean(state.analysis && state.analysis.missingModules.length > 0);
    const hasDeficit = Boolean(state.analysis && state.analysis.totalDeficit > 0);

    const list = allRecs.filter((c) => {
      if (state.recGradeFilter === 'match' && !c._gradeMatch) return false;
      if (state.recGradeFilter.startsWith('exact:')) {
        const target = state.recGradeFilter.slice(6);
        if (String(c['选课年级']) !== target) return false;
      } else if (state.recGradeFilter === '2022-2025' && !String(c['选课年级']).includes('2022')) return false;
      else if (state.recGradeFilter === '2026' && !String(c['选课年级']).includes('2026')) return false;

      if (state.recMode === 'smart') {
        if (c._isPassed) return false;
        if (hasMissing && state.recModuleFilter === 'all' && !q && c._priority < 3) return false;
      }

      if (state.recCampusFilter !== 'all' && c['校区名称'] !== state.recCampusFilter) return false;
      if (state.recModuleFilter !== 'all' && c['课程归属'] !== state.recModuleFilter) return false;
      if (state.recTypeFilter !== 'all' && c._courseTypeTag !== state.recTypeFilter) return false;

      if (q) {
        const hay = `${c['课程名称']} ${c['课程代码']} ${c['课程归属']} ${c['教师']} ${c['开课学院']} ${c['校区名称']} ${c['备注']}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    $('badge-recommend').textContent = String(list.length);

    // 简洁的一行标题说明（无多余引用条框）
    $('rec-page-title').textContent = state.recMode === 'smart' ? '智能选课推荐' : '全部可选课程';
    if (state.recMode === 'smart' && state.hasQueried) {
      if (hasMissing) {
        const names = state.analysis.missingModules.map((m) => `${m.name}缺${m.deficit.toFixed(1)}分`).join('、');
        $('rec-page-sub').textContent = `已优先筛选缺失模块（${names}），共 ${list.length} 门可选`;
      } else if (hasDeficit) {
        $('rec-page-sub').textContent = `必修模块已全过，总学分还差 ${state.analysis.totalDeficit.toFixed(1)} 分 · 当前展示 ${list.length} 门适配课程`;
      } else {
        $('rec-page-sub').textContent = `您的公选课学分已全部达标 · 以下列出 ${grade} 级 ${list.length} 门可选课程供兴趣选修`;
      }
    } else {
      $('rec-page-sub').textContent = `当前筛选命中 ${list.length} / ${state.catalog.length} 门 · 点击代码一键复制，点书签可模拟算分`;
    }

    const grid = $('recommend-list');
    if (list.length === 0) {
      grid.innerHTML = `
        <div class="surface" style="grid-column:1/-1;">
          <div class="empty-view">
            当前筛选条件下暂无匹配课程
            <div style="margin-top:12px;">
              <button id="btn-empty-reset" class="btn btn-soft btn-sm" type="button">查看全部 ${state.catalog.length} 门课程</button>
            </div>
          </div>
        </div>
      `;
      const btn = $('btn-empty-reset');
      if (btn) {
        btn.addEventListener('click', () => {
          state.recMode = 'all';
          state.recGradeFilter = 'all';
          state.recCampusFilter = 'all';
          state.recModuleFilter = 'all';
          state.recTypeFilter = 'all';
          state.recSearch = '';
          $('btn-clear-rec-search').classList.add('hidden');
          syncRecFiltersUI();
          renderRecommendations();
        });
      }
      renderWishlistBar();
      return;
    }

    grid.innerHTML = list
      .map((c, i) => {
        const starred = state.wishlist.has(c._id);
        const delay = Math.min(i, 12) * 24;
        const metaParts = [c['校区名称'], c['课程归属'], c['教师'], c['任务人数'] ? `${c['任务人数']}人` : ''].filter(Boolean).join(' · ');
        const sched = [c['上课时间'], c['上课地点']].filter(Boolean).join(' · ') || c['备注'] || '网络自主学习';
        const statusFlag = c._isPassed
          ? '<span class="cc-urgent done">已通过</span>'
          : c._priority === 3
            ? `<span class="cc-urgent">${escapeHtml(c._matchedMissingModule || '急需模块')}</span>`
            : c._isFailed
              ? '<span class="cc-urgent">可重修</span>'
              : c._isPending
                ? '<span class="cc-urgent">待出分</span>'
                : `<span>${escapeHtml(c['选课年级'])}</span>`;

        return `
          <article class="course-card ${starred ? 'starred' : ''} ${c._isPassed ? 'is-passed' : ''}" style="animation-delay:${delay}ms">
            <div class="cc-top">
              <div class="cc-title-group">
                <div class="cc-title">${escapeHtml(c['课程名称'])}</div>
                <div class="cc-code-line">
                  <button class="code-chip" data-copy="${escapeHtml(c['课程代码'])}" title="点击复制课程代码">${escapeHtml(c['课程代码'])}</button>
                  <span>${escapeHtml(c['开课学院'])}</span>
                </div>
              </div>
              <div class="cc-right">
                <span class="cc-credit">${Logic.parseCredit(c['学分']).toFixed(1)} 分</span>
                <button class="bookmark-btn ${starred ? 'active' : ''}" data-star="${escapeHtml(c._id)}" type="button" title="${starred ? '移出预选清单' : '加入预选算分'}">
                  <svg viewBox="0 0 24 24" fill="${starred ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9">
                    <path d="M6 4h12a1 1 0 011 1v16l-7-4-7 4V5a1 1 0 011-1z" stroke-linejoin="round" />
                  </svg>
                </button>
              </div>
            </div>

            <div class="cc-meta">${escapeHtml(metaParts)}</div>

            <div class="cc-foot">
              <span class="cc-schedule" title="${escapeHtml(sched)}">${escapeHtml(sched)}</span>
              ${statusFlag}
            </div>
          </article>
        `;
      })
      .join('');

    renderWishlistBar();
  }

  function updateWishlistVisibility() {
    $('wishlist-bar').classList.toggle('hidden', !(state.activeTab === 'recommend' && state.wishlist.size > 0));
  }

  function renderWishlistBar() {
    const picked = [];
    state.catalog.forEach((c, idx) => {
      if (state.wishlist.has(`${String(c['课程代码'] || '').trim()}-${idx}`)) picked.push(c);
    });
    if (picked.length === 0) {
      $('wishlist-bar').classList.add('hidden');
      return;
    }
    updateWishlistVisibility();
    const add = picked.reduce((s, c) => s + Logic.parseCredit(c['学分']), 0);
    $('wishlist-count').textContent = `预选 ${picked.length} 门 (+${add.toFixed(1)}分)`;

    if (state.analysis) {
      const next = +(state.analysis.totalCredits + add).toFixed(2);
      const req = state.analysis.requiredTotal;
      // 同步核算预选课程是否补齐了缺失的必修模块，避免“总分够了但仍缺必修模块”造成误导
      const stillMissing = [];
      for (const m of state.analysis.missingModules || []) {
        const addedForMod = picked
          .filter((c) => Logic.matchesModule(c['课程归属'], m.name, m.aliases))
          .reduce((s, c) => s + Logic.parseCredit(c['学分']), 0);
        if (m.earned + addedForMod + 1e-6 < m.required) {
          stillMissing.push(m.name.replace(/类课程$|模块$/, ''));
        }
      }

      if (next >= req && stillMissing.length === 0) {
        $('wishlist-calc').textContent = `预计总学分 ${next.toFixed(1)} / ${req.toFixed(1)}（全部达标 ✓）`;
      } else if (next >= req && stillMissing.length > 0) {
        $('wishlist-calc').textContent = `预计 ${next.toFixed(1)} / ${req.toFixed(1)}（仍缺必修：${stillMissing.join('、')}）`;
      } else {
        const remain = Math.max(0, req - next).toFixed(1);
        const modHint = stillMissing.length > 0 ? ` · 仍缺 ${stillMissing.length} 个必修模块` : '';
        $('wishlist-calc').textContent = `预计 ${next.toFixed(1)} / ${req.toFixed(1)}（还差 ${remain} 分${modHint}）`;
      }
    } else {
      const req = Logic.getRequirementByGrade(state.config.grade);
      $('wishlist-calc').textContent = `${req.label}总要求 ${req.total.toFixed(1)} 分`;
    }
  }

  // ==================== 人工介入弹窗 ====================

  function showInterventionModal(data) {
    const meta = KIND_META[data.kind] || KIND_META.unknown;
    const badge = $('int-kind-badge');
    badge.className = `dot-tag ${meta.cls}`;
    badge.textContent = meta.label;
    $('int-auto-pill').classList.toggle('hidden', !data.hasAutoDetect);
    $('int-title').textContent = data.title || '需要人工操作';
    $('int-message').textContent = data.message || '';

    const hintBox = $('int-hint-box');
    if (data.hintText) {
      hintBox.classList.remove('hidden');
      $('int-hint-text').textContent = data.hintText;
    } else {
      hintBox.classList.add('hidden');
    }

    $('int-step-name').textContent = STEP_NAMES[data.step] || `Step ${data.step || ''}`;
    $('int-browser-name').textContent = '内置教务浏览器';
    $('int-page-url').textContent = data.url || '—';

    $('btn-int-retry').classList.toggle('hidden', !data.canRetry);
    $('btn-int-skip').classList.toggle('hidden', !data.canSkip);
    $('btn-int-extract').classList.toggle('hidden', !data.canExtractNow);
    $('intervention-modal').classList.remove('hidden');
  }

  // ==================== 初始化自定义组件与事件 ====================

  function initSelects() {
    selects.grade = new CustomSelect('#sel-grade', {
      size: 'md',
      value: '2024',
      options: ['2026', '2025', '2024', '2023', '2022', '2021', '2020', '2019', '2018'].map((y) => ({
        value: y,
        label: `${y} 级`,
        sub: Number(y) >= 2026 ? '通识拓展课程' : Number(y) >= 2022 ? '8 学分方案' : '10 学分方案'
      }))
    });

    selects.network = new CustomSelect('#sel-network', {
      size: 'md',
      value: 'auto',
      options: [
        { value: 'auto', label: '自动检测（优先校园网）', sub: '校内免 WebVPN，校外自动切换' },
        { value: 'direct', label: '仅校园网直连', sub: '直连 jwxt.fjut.edu.cn' },
        { value: 'webvpn', label: '强制 WebVPN 通道', sub: '经 webvpn.fjut.edu.cn 访问' }
      ]
    });

    selects.recGrade = new CustomSelect('#sel-rec-grade', {
      size: 'sm',
      value: 'match',
      options: [
        { value: 'match', label: '适配当前年级' },
        { value: 'all', label: '全部选课年级' },
        { value: '2022-2025', label: '2022–2025级' },
        { value: '2026', label: '2026级 (通识拓展)' }
      ],
      onChange: (v) => { state.recGradeFilter = v; renderRecommendations(); }
    });

    selects.recCampus = new CustomSelect('#sel-rec-campus', {
      size: 'sm',
      value: 'all',
      options: [
        { value: 'all', label: '全部校区' },
        { value: '网络课程', label: '网络课程' },
        { value: '北校区', label: '北校区' },
        { value: '南校区', label: '南校区' },
        { value: '鼓山校区', label: '鼓山校区' }
      ],
      onChange: (v) => { state.recCampusFilter = v; renderRecommendations(); }
    });

    selects.recModule = new CustomSelect('#sel-rec-module', {
      size: 'sm',
      value: 'all',
      searchable: true,
      options: [{ value: 'all', label: '全部课程归属' }],
      onChange: (v) => { state.recModuleFilter = v; renderRecommendations(); }
    });

    selects.recType = new CustomSelect('#sel-rec-type', {
      size: 'sm',
      value: 'all',
      options: [
        { value: 'all', label: '全部形式' },
        { value: '超星网课', label: '超星网课' },
        { value: '校内网课', label: '校内网课' },
        { value: '线下课程', label: '线下课程' },
        { value: '实验公选', label: '实验公选' }
      ],
      onChange: (v) => { state.recTypeFilter = v; renderRecommendations(); }
    });
  }

  function bindEvents() {
    document.querySelectorAll('#sidebar-nav .nav-item').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    window.addEventListener('resize', () => {
      updateNavSlider();
      updateSegSlider('courses-filter-pills', 'courses-seg-slider');
      updateSegSlider('recommend-mode-switch', 'rec-mode-slider');
      updateSegSlider('logs-filter-pills', 'logs-seg-slider');
    });

    // 账号浮层与键盘快捷流转
    $('btn-open-account').addEventListener('click', openAccountModal);
    $('btn-close-account').addEventListener('click', closeAccountModal);
    $('account-modal').addEventListener('click', (e) => { if (e.target === $('account-modal')) closeAccountModal(); });
    $('btn-toggle-pwd').addEventListener('click', () => {
      const i = $('input-password');
      const showing = i.type === 'password';
      i.type = showing ? 'text' : 'password';
      $('icon-eye-open').classList.toggle('hidden', showing);
      $('icon-eye-off').classList.toggle('hidden', !showing);
    });
    $('input-username').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('input-password').focus();
      }
    });
    $('input-password').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        $('btn-save-and-query').click();
      }
    });
    $('btn-save-only').addEventListener('click', () => {
      saveAccountForm(false);
      closeAccountModal();
      showToast('账号与设置已保存', 'success');
    });
    $('btn-save-and-query').addEventListener('click', () => {
      if (state.isRunning) {
        showToast('当前已有查询正在执行中', 'warn');
        return;
      }
      if (!saveAccountForm(true)) return;
      closeAccountModal();
      triggerStartQuery();
    });

    // 全局 ESC 键优雅关闭账号或导入浮层（不干扰下拉框与人工介入浮层）
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      if (CustomSelect.hasOpen && CustomSelect.hasOpen()) return;
      if (!$('import-modal').classList.contains('hidden')) {
        closeImportModal();
      } else if (!$('account-modal').classList.contains('hidden')) {
        closeAccountModal();
      }
    });

    // 查询与工具
    $('btn-start-query').addEventListener('click', triggerStartQuery);
    $('btn-welcome-query').addEventListener('click', () => {
      if (state.config.username && state.config.password) triggerStartQuery();
      else openAccountModal();
    });
    $('btn-welcome-browse').addEventListener('click', () => {
      state.recMode = 'all';
      state.recGradeFilter = 'all';
      syncRecFiltersUI();
      renderRecommendations();
      switchTab('recommend');
    });
    $('btn-dash-recommend').addEventListener('click', () => {
      state.recMode = 'smart';
      state.recGradeFilter = 'match';
      syncRecFiltersUI();
      renderRecommendations();
      switchTab('recommend');
    });
    $('btn-cancel-query').addEventListener('click', () => api && api.cancelQuery());
    $('btn-open-browser').addEventListener('click', async () => {
      if (!api) return;
      try {
        await api.openBrowser();
        showToast('已打开内置教务浏览器', 'info');
      } catch (err) {
        showToast(`打开浏览器失败：${err.message}`, 'error');
      }
    });
    $('btn-clear-session').addEventListener('click', async () => {
      if (!api || state.isRunning) return;
      try {
        await api.clearSession();
        showToast('已清除教务登录缓存，下次查询将重新登录', 'success');
      } catch (err) {
        showToast(`清除缓存失败：${err.message}`, 'error');
      }
    });
    $('btn-theme').addEventListener('click', () => {
      applyTheme(state.config.theme === 'dark' ? 'light' : 'dark');
      persistConfig();
    });

    $('toggle-ai-override').addEventListener('change', (e) => {
      state.aiTrainingOverride = e.target.checked;
      recalculateAndRender();
    });

    $('btn-copy-report').addEventListener('click', () => {
      if (state.analysis) copyText(Logic.buildTextReport(state.analysis, state.catalogMeta.title), '已复制学分统计报告');
    });

    // 已选课程分段筛选与搜索清空
    document.querySelectorAll('#courses-filter-pills .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#courses-filter-pills .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        updateSegSlider('courses-filter-pills', 'courses-seg-slider');
        state.courseFilter = btn.dataset.filter;
        renderCoursesTable();
      });
    });
    $('courses-search').addEventListener('input', (e) => {
      state.courseSearch = e.target.value;
      $('btn-clear-courses-search').classList.toggle('hidden', !state.courseSearch);
      renderCoursesTable();
    });
    $('btn-clear-courses-search').addEventListener('click', () => {
      state.courseSearch = '';
      $('courses-search').value = '';
      $('btn-clear-courses-search').classList.add('hidden');
      renderCoursesTable();
      $('courses-search').focus();
    });

    // 推荐模式分段切换与搜索清空
    document.querySelectorAll('#recommend-mode-switch .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.recMode = btn.dataset.mode;
        state.recGradeFilter = state.recMode === 'all' ? 'all' : 'match';
        syncRecFiltersUI();
        renderRecommendations();
      });
    });
    $('rec-search').addEventListener('input', (e) => {
      state.recSearch = e.target.value;
      $('btn-clear-rec-search').classList.toggle('hidden', !state.recSearch);
      renderRecommendations();
    });
    $('btn-clear-rec-search').addEventListener('click', () => {
      state.recSearch = '';
      $('rec-search').value = '';
      $('btn-clear-rec-search').classList.add('hidden');
      renderRecommendations();
      $('rec-search').focus();
    });
    $('btn-reset-rec-filters').addEventListener('click', () => {
      state.recGradeFilter = state.recMode === 'all' ? 'all' : 'match';
      state.recCampusFilter = 'all';
      state.recModuleFilter = 'all';
      state.recTypeFilter = 'all';
      state.recSearch = '';
      $('btn-clear-rec-search').classList.add('hidden');
      syncRecFiltersUI();
      renderRecommendations();
    });

    // 全局委托：复制代码、收藏预选（零闪烁局部更新）、总览跳转已选课程筛选
    document.addEventListener('click', (e) => {
      const cp = e.target.closest('[data-copy]');
      if (cp) {
        copyText(cp.dataset.copy, `已复制代码 ${cp.dataset.copy}`);
        return;
      }
      const jump = e.target.closest('[data-jump-course-filter]');
      if (jump && state.hasQueried) {
        jumpToCoursesWithFilter(jump.dataset.jumpCourseFilter);
        return;
      }
      const st = e.target.closest('[data-star]');
      if (st) {
        const id = st.dataset.star;
        const nextStarred = !state.wishlist.has(id);
        if (nextStarred) state.wishlist.add(id);
        else state.wishlist.delete(id);
        persistConfig();

        // 局部切换样式，避免全量重建 DOM 触发所有卡片重复入场闪烁
        st.classList.toggle('active', nextStarred);
        st.title = nextStarred ? '移出预选清单' : '加入预选算分';
        const svg = st.querySelector('svg');
        if (svg) svg.setAttribute('fill', nextStarred ? 'currentColor' : 'none');
        const card = st.closest('.course-card');
        if (card) card.classList.toggle('starred', nextStarred);
        renderWishlistBar();
      }
    });

    $('btn-copy-wishlist').addEventListener('click', () => {
      const lines = [];
      state.catalog.forEach((c, i) => {
        if (state.wishlist.has(`${String(c['课程代码'] || '').trim()}-${i}`)) {
          lines.push(`${c['课程代码']}  ${c['课程名称']}（${c['课程归属']} · ${c['学分']}分）`);
        }
      });
      if (lines.length) copyText(lines.join('\n'), `已复制 ${lines.length} 门预选课程代码`);
    });
    $('btn-clear-wishlist').addEventListener('click', () => {
      state.wishlist.clear();
      persistConfig();
      document.querySelectorAll('.course-card.starred').forEach((card) => card.classList.remove('starred'));
      document.querySelectorAll('.bookmark-btn.active').forEach((btn) => {
        btn.classList.remove('active');
        btn.title = '加入预选算分';
        const svg = btn.querySelector('svg');
        if (svg) svg.setAttribute('fill', 'none');
      });
      renderWishlistBar();
      showToast('已清空预选清单', 'info');
    });

    // 日志分段筛选
    document.querySelectorAll('#logs-filter-pills .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#logs-filter-pills .seg-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        updateSegSlider('logs-filter-pills', 'logs-seg-slider');
        state.logFilter = btn.dataset.level;
        renderLogs();
      });
    });
    $('btn-clear-logs').addEventListener('click', () => {
      if (state.logs.length === 0) return;
      state.logs = [];
      $('badge-logs').textContent = '0';
      renderLogs();
      showToast('日志已清空', 'info');
    });
    $('btn-export-logs').addEventListener('click', async () => {
      if (!api) return;
      if (state.logs.length === 0) {
        showToast('当前暂无运行日志可导出', 'warn');
        return;
      }
      try {
        const header = [
          `# 福工选课助手诊断日志（已脱敏，不含密码）`,
          `# 版本: v${state.appVersion} | 年级: ${state.config.grade}级 | 当前课表: ${state.catalogMeta.title} (${state.catalog.length}门)`,
          `# 导出时间: ${new Date().toLocaleString('zh-CN')}`,
          '------------------------------------------------------------'
        ].join('\n');
        const body = state.logs.map((l) => `[${l.time}] [${l.level.toUpperCase()}] ${l.message}`).join('\n');
        const res = await api.exportDiagnostics({ content: `${header}\n${body}\n` });
        if (res && res.ok) showToast('脱敏诊断日志已导出', 'success');
        else if (res && !res.canceled && res.error) showToast(`导出失败：${res.error}`, 'error');
      } catch (err) {
        showToast(`导出日志失败：${err.message}`, 'error');
      }
    });

    // 选课表导入、表头行与列映射微调、恢复默认
    $('btn-import-catalog').addEventListener('click', handlePickCatalogFile);
    $('btn-repick-file').addEventListener('click', handlePickCatalogFile);
    $('btn-close-import').addEventListener('click', closeImportModal);
    $('btn-cancel-import').addEventListener('click', closeImportModal);
    $('import-modal').addEventListener('click', (e) => { if (e.target === $('import-modal')) closeImportModal(); });
    $('btn-toggle-mapping').addEventListener('click', () => {
      const open = $('imp-mapping-panel').classList.toggle('hidden') === false;
      $('btn-toggle-mapping').classList.toggle('open', open);
    });
    $('btn-confirm-import').addEventListener('click', async () => {
      if (!state.importDraft || !api) return;
      if (!Array.isArray(state.importDraft.courses) || state.importDraft.courses.length === 0) {
        showToast('当前未识别到有效课程，请先调整表头行或「课程名称」对应列', 'warn');
        return;
      }
      const title = $('input-import-title').value.trim() || state.importDraft.suggestedTitle;
      try {
        const res = await api.saveCustomCatalog({
          title,
          fileName: state.importDraft.fileName,
          courses: state.importDraft.courses
        });
        if (res && res.ok) {
          state.wishlist.clear();
          persistConfig();
          applyCatalogToUI(res.catalog);
          closeImportModal();
          switchTab('recommend');
          addLog({ time: new Date().toTimeString().slice(0, 8), level: 'success', message: `已导入自定义选课表「${title}」（${res.catalog.courses.length} 门）` });
          showToast(`已成功导入 ${res.catalog.courses.length} 门课程`, 'success');
        } else {
          showToast((res && res.error) || '保存失败', 'error');
        }
      } catch (err) {
        showToast(`保存自定义课表失败：${err.message}`, 'error');
      }
    });
    $('btn-reset-catalog').addEventListener('click', async () => {
      if (!api) return;
      try {
        const res = await api.resetDefaultCatalog();
        if (res && res.ok) {
          state.wishlist.clear();
          persistConfig();
          applyCatalogToUI(res.catalog);
          showToast('已恢复内置 2026-2027-2 课程表', 'success');
        } else if (res && res.error) {
          showToast(`恢复失败：${res.error}`, 'error');
        }
      } catch (err) {
        showToast(`恢复默认课表失败：${err.message}`, 'error');
      }
    });

    // 全局拖拽导入 .xlsx / .xls / .csv / .json 选课表（附带防蒙层卡死保护）
    let dragDepth = 0;
    const resetDragOverlay = () => {
      dragDepth = 0;
      $('drop-overlay').classList.add('hidden');
    };
    document.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
      dragDepth++;
      $('drop-overlay').classList.remove('hidden');
    });
    document.addEventListener('dragover', (e) => {
      if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes('Files')) return;
      e.preventDefault();
    });
    document.addEventListener('dragleave', () => {
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) $('drop-overlay').classList.add('hidden');
    });
    document.addEventListener('dragend', resetDragOverlay);
    window.addEventListener('blur', resetDragOverlay);
    document.addEventListener('drop', (e) => {
      e.preventDefault();
      resetDragOverlay();
      const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (!file || !api) return;
      const filePath = api.getPathForFile ? api.getPathForFile(file) : file.path;
      if (filePath) handleDropFilePath(filePath);
    });

    // 人工介入操作
    $('btn-int-browser').addEventListener('click', () => api && api.focusBrowser());
    $('btn-int-continue').addEventListener('click', () => api && api.resolveIntervention('continue'));
    $('btn-int-extract').addEventListener('click', () => api && api.resolveIntervention('extract'));
    $('btn-int-retry').addEventListener('click', () => api && api.resolveIntervention('retry'));
    $('btn-int-skip').addEventListener('click', () => api && api.resolveIntervention('skip'));
    $('btn-int-cancel').addEventListener('click', () => api && api.resolveIntervention('cancel'));

    // IPC 监听
    if (api) {
      api.onLog((e) => addLog(e));
      api.onProgress((p) => updateProgress(p));
      api.onIntervention((d) => showInterventionModal(d));
      api.onInterventionCleared(() => $('intervention-modal').classList.add('hidden'));
      api.onResult((res) => {
        state.hasQueried = true;
        state.queriedAt = res.queriedAt || new Date().toISOString();
        state.rawCourses = res.courses || [];
        state.gradesMap = res.gradesMap || {};
        state.aiTrainingDetected = Boolean(res.aiTrainingPassed);
        state.studentName = res.studentName || '';
        state.lastRouteLabel = res.routeLabel || '';
        state.warnings = res.warnings || [];
        if (!state.isRunning) $('btn-start-label').textContent = '重新查询';
        recalculateAndRender();
        switchTab('overview');
        showToast(res.partial ? '已展示提前中止前获取的课程' : `学分查询完成${res.routeLabel ? `（${res.routeLabel}）` : ''}`, res.partial ? 'warn' : 'success');
      });
    }
  }

  async function init() {
    initSelects();
    bindEvents();

    if (api) {
      try {
        const [info, cfg, cat] = await Promise.all([
          api.getAppInfo(),
          api.loadConfig(),
          api.getCourseCatalog()
        ]);

        if (info && info.version) {
          state.appVersion = info.version;
          $('app-version').textContent = `v${info.version}`;
        }

        if (cfg) {
          state.config = { ...state.config, ...cfg };
          state.wishlist = new Set(Array.isArray(cfg.wishlist) ? cfg.wishlist : []);
          applyTheme(state.config.theme);
          selects.grade.setValue(state.config.grade || '2024', true);
          selects.network.setValue(state.config.networkMode || 'auto', true);
        }

        if (cat) {
          applyCatalogToUI(cat);
        }

        addLog({
          time: new Date().toTimeString().slice(0, 8),
          level: 'info',
          message: `已加载「${state.catalogMeta.title}」（共 ${state.catalog.length} 门可选课程）。`
        });
      } catch (err) {
        addLog({ time: new Date().toTimeString().slice(0, 8), level: 'error', message: `初始化失败: ${err.message}` });
      }
    }

    recalculateAndRender();
    requestAnimationFrame(() => updateNavSlider());
  }

  document.addEventListener('DOMContentLoaded', init);
})();

/**
 * 自定义高质感动画下拉选择组件（彻底替代丑陋的原生 <select>）
 * 支持弹簧展开动效、长列表内置搜索、键盘操作、视口边缘防裁切、单选勾选态
 */
(function (root) {
  'use strict';

  const instances = new Set();

  // 点击空白处或按 ESC 关闭所有展开的下拉面板
  document.addEventListener('pointerdown', (e) => {
    for (const inst of instances) {
      if (inst.isOpen && !inst.el.contains(e.target) && !inst.popover.contains(e.target)) {
        inst.close();
      }
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      for (const inst of instances) {
        if (inst.isOpen) inst.close();
      }
    }
  });

  window.addEventListener('resize', () => {
    for (const inst of instances) {
      if (inst.isOpen) inst.positionPopover();
    }
  });

  class CustomSelect {
    constructor(container, { options = [], value = '', placeholder = '请选择', searchable = false, size = 'md', onChange = null } = {}) {
      this.el = typeof container === 'string' ? document.querySelector(container) : container;
      this.options = options;
      this.value = value;
      this.placeholder = placeholder;
      this.searchable = searchable;
      this.size = size;
      this.onChange = onChange;
      this.isOpen = false;
      this.searchQuery = '';

      this.el.classList.add('cselect', `cselect-${size}`);
      this.el.innerHTML = `
        <button type="button" class="cselect-trigger" aria-haspopup="listbox" aria-expanded="false">
          <span class="cselect-value"></span>
          <svg class="cselect-arrow" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.8">
            <path d="M5.5 7.75L10 12.25L14.5 7.75" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        </button>
      `;

      this.trigger = this.el.querySelector('.cselect-trigger');
      this.valueSpan = this.el.querySelector('.cselect-value');

      // 悬浮菜单挂载到 body，避免被任何父容器 overflow:hidden 裁切
      this.popover = document.createElement('div');
      this.popover.className = 'cselect-popover';
      this.popover.setAttribute('role', 'listbox');
      this.popover.innerHTML = `
        ${searchable ? `
          <div class="cselect-search-wrap">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5" stroke-linecap="round"/></svg>
            <input type="text" class="cselect-search" placeholder="筛选选项..." />
          </div>
        ` : ''}
        <div class="cselect-list"></div>
      `;
      document.body.appendChild(this.popover);

      this.listEl = this.popover.querySelector('.cselect-list');
      this.searchInput = this.popover.querySelector('.cselect-search');

      this.trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        this.toggle();
      });

      if (this.searchInput) {
        this.searchInput.addEventListener('input', (e) => {
          this.searchQuery = e.target.value.trim().toLowerCase();
          this.renderOptions();
        });
      }

      instances.add(this);
      this.renderValue();
      this.renderOptions();
    }

    setOptions(options, keepValue = true) {
      this.options = options || [];
      if (!keepValue || !this.options.some((o) => String(o.value) === String(this.value))) {
        this.value = this.options[0] ? this.options[0].value : '';
      }
      this.renderValue();
      this.renderOptions();
    }

    setValue(val, silent = true) {
      this.value = val;
      this.renderValue();
      this.renderOptions();
      if (!silent && typeof this.onChange === 'function') {
        this.onChange(this.value);
      }
    }

    getValue() {
      return this.value;
    }

    renderValue() {
      const found = this.options.find((o) => String(o.value) === String(this.value));
      this.valueSpan.textContent = found ? found.label : this.placeholder;
      this.trigger.classList.toggle('has-filter', Boolean(found && found.value !== 'all' && found.value !== 'match' && this.size === 'sm'));
    }

    renderOptions() {
      const filtered = this.searchQuery
        ? this.options.filter((o) => `${o.label} ${o.sub || ''}`.toLowerCase().includes(this.searchQuery))
        : this.options;

      if (filtered.length === 0) {
        this.listEl.innerHTML = '<div class="cselect-empty">无匹配选项</div>';
        return;
      }

      this.listEl.innerHTML = '';
      for (const opt of filtered) {
        const selected = String(opt.value) === String(this.value);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `cselect-option ${selected ? 'selected' : ''}`;
        item.innerHTML = `
          <div class="cselect-opt-text">
            <span class="cselect-opt-label">${escapeHtml(opt.label)}</span>
            ${opt.sub ? `<span class="cselect-opt-sub">${escapeHtml(opt.sub)}</span>` : ''}
          </div>
          <svg class="cselect-check" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M4.5 10.5L8.2 14.2L15.5 6.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        `;
        item.addEventListener('click', () => {
          const changed = String(this.value) !== String(opt.value);
          this.value = opt.value;
          this.renderValue();
          this.renderOptions();
          this.close();
          if (changed && typeof this.onChange === 'function') {
            this.onChange(this.value, opt);
          }
        });
        this.listEl.appendChild(item);
      }
    }

    positionPopover() {
      const rect = this.trigger.getBoundingClientRect();
      const popWidth = Math.max(rect.width, this.searchable ? 236 : 172);
      const maxH = 310;
      const spaceBelow = window.innerHeight - rect.bottom - 16;
      const openUp = spaceBelow < 210 && rect.top > spaceBelow;

      let left = rect.left;
      if (left + popWidth > window.innerWidth - 14) {
        left = Math.max(14, window.innerWidth - popWidth - 14);
      }

      this.popover.style.width = `${popWidth}px`;
      this.popover.style.left = `${left}px`;
      this.popover.style.maxHeight = `${Math.min(maxH, openUp ? rect.top - 16 : Math.max(180, spaceBelow))}px`;

      if (openUp) {
        this.popover.style.top = 'auto';
        this.popover.style.bottom = `${window.innerHeight - rect.top + 6}px`;
        this.popover.classList.add('open-up');
      } else {
        this.popover.style.bottom = 'auto';
        this.popover.style.top = `${rect.bottom + 6}px`;
        this.popover.classList.remove('open-up');
      }
    }

    open() {
      for (const inst of instances) {
        if (inst !== this && inst.isOpen) inst.close();
      }
      this.isOpen = true;
      this.searchQuery = '';
      if (this.searchInput) this.searchInput.value = '';
      this.renderOptions();
      this.positionPopover();
      this.el.classList.add('open');
      this.trigger.setAttribute('aria-expanded', 'true');
      this.popover.classList.add('open');
      if (this.searchInput) {
        requestAnimationFrame(() => this.searchInput.focus());
      }
    }

    close() {
      if (!this.isOpen) return;
      this.isOpen = false;
      this.el.classList.remove('open');
      this.trigger.setAttribute('aria-expanded', 'false');
      this.popover.classList.remove('open');
    }

    toggle() {
      if (this.isOpen) this.close();
      else this.open();
    }
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  root.CustomSelect = CustomSelect;
})(window);

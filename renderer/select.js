/**
 * 自定义高质感动画下拉选择组件（彻底替代原生 <select>）
 * 支持弹簧展开动效、长列表内置搜索、键盘上下键与回车选择、滚动防飘移、视口边缘防裁切、完整销毁防泄漏
 */
(function (root) {
  'use strict';

  const instances = new Set();

  // 点击空白处关闭所有展开的下拉面板
  document.addEventListener('pointerdown', (e) => {
    for (const inst of instances) {
      if (inst.isOpen && !inst.el.contains(e.target) && !inst.popover.contains(e.target)) {
        inst.close();
      }
    }
  });

  // 键盘事件：ESC 关闭、方向键/回车操作当前展开的下拉面板
  document.addEventListener('keydown', (e) => {
    let openInst = null;
    for (const inst of instances) {
      if (inst.isOpen) {
        openInst = inst;
        break;
      }
    }
    if (!openInst) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      openInst.close();
      openInst.trigger.focus();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      openInst.moveHighlight(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      openInst.moveHighlight(-1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      openInst.selectHighlighted();
    }
  });

  window.addEventListener('resize', () => {
    for (const inst of instances) {
      if (inst.isOpen) inst.positionPopover();
    }
  });

  // 外部容器滚动时自动重定位（若触发器已滚出可视区域则优雅关闭）
  document.addEventListener('scroll', (e) => {
    for (const inst of instances) {
      if (!inst.isOpen) continue;
      if (inst.popover.contains(e.target)) continue;
      const rect = inst.trigger.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight || rect.width === 0) {
        inst.close();
      } else {
        inst.positionPopover();
      }
    }
  }, true);

  class CustomSelect {
    static hasOpen() {
      for (const inst of instances) {
        if (inst.isOpen) return true;
      }
      return false;
    }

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
      this.filteredOptions = [];
      this.highlightIdx = -1;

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

      this.trigger.addEventListener('keydown', (e) => {
        if (!this.isOpen && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === ' ')) {
          e.preventDefault();
          this.open();
        }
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
      this.trigger.title = found ? found.label : this.placeholder;
      this.trigger.classList.toggle('has-filter', Boolean(found && found.value !== 'all' && found.value !== 'match' && this.size === 'sm'));
    }

    renderOptions() {
      const filtered = this.searchQuery
        ? this.options.filter((o) => `${o.label} ${o.sub || ''}`.toLowerCase().includes(this.searchQuery))
        : this.options;
      this.filteredOptions = filtered;

      if (filtered.length === 0) {
        this.highlightIdx = -1;
        this.listEl.innerHTML = '<div class="cselect-empty">无匹配选项</div>';
        return;
      }

      const selIdx = filtered.findIndex((o) => String(o.value) === String(this.value));
      this.highlightIdx = selIdx >= 0 ? selIdx : 0;

      this.listEl.innerHTML = '';
      filtered.forEach((opt, idx) => {
        const selected = String(opt.value) === String(this.value);
        const item = document.createElement('button');
        item.type = 'button';
        item.className = `cselect-option ${selected ? 'selected' : ''} ${idx === this.highlightIdx ? 'focused' : ''}`;
        item.dataset.optIdx = String(idx);
        item.innerHTML = `
          <div class="cselect-opt-text">
            <span class="cselect-opt-label">${escapeHtml(opt.label)}</span>
            ${opt.sub ? `<span class="cselect-opt-sub">${escapeHtml(opt.sub)}</span>` : ''}
          </div>
          <svg class="cselect-check" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.2">
            <path d="M4.5 10.5L8.2 14.2L15.5 6.8" stroke-linecap="round" stroke-linejoin="round" />
          </svg>
        `;
        item.addEventListener('mouseenter', () => {
          this.setHighlight(idx, false);
        });
        item.addEventListener('click', () => {
          this.chooseOption(opt);
        });
        this.listEl.appendChild(item);
      });
    }

    setHighlight(nextIdx, scrollIntoView = true) {
      if (this.filteredOptions.length === 0) return;
      const total = this.filteredOptions.length;
      this.highlightIdx = ((nextIdx % total) + total) % total;
      const items = this.listEl.querySelectorAll('.cselect-option');
      items.forEach((el, i) => el.classList.toggle('focused', i === this.highlightIdx));
      if (scrollIntoView && items[this.highlightIdx]) {
        items[this.highlightIdx].scrollIntoView({ block: 'nearest' });
      }
    }

    moveHighlight(delta) {
      if (this.filteredOptions.length === 0) return;
      this.setHighlight(this.highlightIdx + delta, true);
    }

    selectHighlighted() {
      const opt = this.filteredOptions[this.highlightIdx];
      if (opt) this.chooseOption(opt);
    }

    chooseOption(opt) {
      const changed = String(this.value) !== String(opt.value);
      this.value = opt.value;
      this.renderValue();
      this.renderOptions();
      this.close();
      if (changed && typeof this.onChange === 'function') {
        this.onChange(this.value, opt);
      }
    }

    positionPopover() {
      const rect = this.trigger.getBoundingClientRect();
      const popWidth = Math.max(rect.width, this.searchable ? 248 : 178);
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
      requestAnimationFrame(() => {
        if (this.searchInput) this.searchInput.focus();
        const selectedEl = this.listEl.querySelector('.cselect-option.selected');
        if (selectedEl) selectedEl.scrollIntoView({ block: 'nearest' });
      });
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

    destroy() {
      this.close();
      instances.delete(this);
      if (this.popover && this.popover.parentNode) {
        this.popover.parentNode.removeChild(this.popover);
      }
    }
  }

  function escapeHtml(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  root.CustomSelect = CustomSelect;
})(window);

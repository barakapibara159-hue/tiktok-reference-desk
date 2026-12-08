/* The ☆▾ category menu shared by cards, the toolbar batch and the account chip.
   It only renders and dismisses the menu; content.js decides what a choice saves. */
(function (root) {
  'use strict';
  // target: {key, pick, owner, current(), choose(name)}; loadChoices resolves to
  // the manual category names, or null when the page changed while loading.
  function create({ document: doc, window: win, node, button, css, clean }) {
    let menu = null;
    function close(restoreFocus = false) {
      if (!menu) return;
      const open = menu;
      menu = null;
      open.host.remove();
      win.removeEventListener('pointerdown', open.outside, true);
      win.removeEventListener('keydown', open.keys, true);
      win.removeEventListener('scroll', open.dismiss, true);
      win.removeEventListener('resize', open.dismiss);
      open.target.pick.setAttribute('aria-expanded', 'false');
      if (restoreFocus && open.target.pick.isConnected)
        open.target.pick.focus({ preventScroll: true });
    }
    // A fixed layer on <body>, outside native anchors, so it cannot navigate.
    function place(open) {
      const anchor = open.target.pick.getBoundingClientRect(),
        panel = open.panel.getBoundingClientRect();
      const width = panel.width || 208,
        height = panel.height || 0;
      const left = Math.max(8, Math.min(anchor.right - width, win.innerWidth - width - 8));
      const below = anchor.bottom + 4,
        top =
          below + height > win.innerHeight - 8 && anchor.top - 4 - height >= 8
            ? anchor.top - 4 - height
            : below;
      open.host.style.left = `${Math.round(left)}px`;
      open.host.style.top = `${Math.round(top)}px`;
    }
    function render(open, choices) {
      const current = open.target.current();
      const entries = choices.map((name) => {
        const entry = button('', () => open.target.choose(name), {
          role: 'menuitem',
          class: name === current ? 'current' : '',
          'aria-label': `收藏到分类 ${name}`,
        });
        entry.append(
          ...(name === current ? [node('span', '✓', { class: 'mark' })] : []),
          node('span', name),
        );
        return entry;
      });
      if (!choices.length) entries.push(node('p', '还没有手动分类', { class: 'hint' }));
      if (current)
        entries.push(
          button('移回未分类', () => open.target.choose(''), { role: 'menuitem', class: 'plain' }),
        );
      const create = button('新建分类…', () => showInput(open), {
        role: 'menuitem',
        class: 'plain create',
      });
      open.list.replaceChildren(...entries, node('div', undefined, { class: 'sep' }), create);
      place(open);
    }
    function showInput(open) {
      const form = node('form', undefined, { class: 'new' }),
        input = node('input', undefined, {
          type: 'text',
          maxlength: '80',
          placeholder: '新分类名称',
          'aria-label': '新分类名称',
          autocomplete: 'off',
        });
      const error = node('p', '', { class: 'error', role: 'alert' });
      const submit = () => {
        const value = clean(input.value);
        if (!value) {
          error.textContent = '请输入分类名称';
          input.focus();
          return;
        }
        if (input.value.trim().length > 80) {
          error.textContent = '分类名称最多 80 字';
          return;
        }
        open.target.choose(value);
      };
      form.append(input, button('收藏', submit, { class: 'primary' }));
      form.addEventListener('submit', (event) => {
        event.preventDefault();
        event.stopPropagation();
        submit();
      });
      open.list.querySelector('.create')?.replaceWith(form, error);
      place(open);
      input.focus({ preventScroll: true });
    }
    async function open(target, loadChoices) {
      close();
      const host = node('div', undefined, {
        'data-canzhao-owned': '',
        id: 'canzhao-category-menu',
      });
      host.style.cssText = 'position:fixed;left:0;top:0;z-index:2147483500;';
      const shadow = host.attachShadow({ mode: 'closed' });
      shadow.innerHTML = `<style>${css}</style><div class="panel" role="menu" aria-label="选择收藏分类"><div class="list"><p class="hint">正在读取分类…</p></div></div>`;
      for (const type of ['click', 'pointerdown', 'mousedown', 'mouseup', 'touchstart'])
        host.addEventListener(type, (event) => event.stopPropagation());
      const current = {
        target,
        host,
        shadow,
        panel: shadow.querySelector('.panel'),
        list: shadow.querySelector('.list'),
      };
      current.outside = (event) => {
        if (!event.composedPath().some((item) => item === host || item === target.owner)) close();
      };
      current.keys = (event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close(true);
          return;
        }
        if (!['ArrowDown', 'ArrowUp'].includes(event.key) || !event.composedPath().includes(host))
          return;
        const items = [...shadow.querySelectorAll('[role=menuitem]')],
          at = items.indexOf(shadow.activeElement);
        if (!items.length) return;
        event.preventDefault();
        items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length].focus();
      };
      current.dismiss = (event) => {
        if (event?.type === 'scroll' && event.composedPath?.().includes(host)) return;
        close();
      };
      win.addEventListener('pointerdown', current.outside, true);
      win.addEventListener('keydown', current.keys, true);
      win.addEventListener('scroll', current.dismiss, true);
      win.addEventListener('resize', current.dismiss);
      menu = current;
      target.pick.setAttribute('aria-expanded', 'true');
      doc.body.append(host);
      place(current);
      const choices = await loadChoices();
      if (menu !== current) return;
      if (!choices) {
        close();
        return;
      }
      render(current, choices);
      current.list.querySelector('[role=menuitem]')?.focus({ preventScroll: true });
    }
    return { open, close, isOpen: () => !!menu, isOpenFor: (key) => menu?.target.key === key };
  }
  root.CanzhaoCategoryMenu = { create };
})(typeof globalThis === 'object' ? globalThis : this);

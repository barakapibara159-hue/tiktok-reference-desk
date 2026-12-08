(function (root) {
  'use strict';
  const category = (value) => (typeof value === 'string' ? value.trim().slice(0, 80).trim() : '');
  const aiLabel = (value) =>
    value?.aiCategory?.status === 'classified' ? category(value.aiCategory.label) : '';
  const AI_CSS = `.library-ui .library-filters{flex-wrap:wrap}.library-ui .library-filters input{flex-basis:100%}.library-ui .library-filters select{flex:1;max-width:100%;min-width:0}.library-ui .library-ai-tools{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin:10px 0}.library-ui .library-ai-tools select{flex:1;min-width:155px;font-size:12px}.library-ui .library-ai-tools button{white-space:nowrap}.library-ui .library-ai-progress{font-size:12px;line-height:1.6;color:var(--canzhao-muted, #8a8b91);margin:5px 0 12px}.library-ui .library-ai-progress[data-error=true]{color:var(--canzhao-danger, #e5302f)}.library-ui .library-ai-category{font-size:11px;line-height:1.5;color:var(--canzhao-accent, #fe2c55)}.library-ui .library-ai-reason{font-size:11px;line-height:1.5;margin:5px 0;color:var(--canzhao-muted, #8a8b91);overflow-wrap:anywhere}.library-ui .library-ai-reason summary{cursor:pointer}.library-ui .library-manual-label{font-size:11px;color:var(--canzhao-muted, #8a8b91)}`;
  function safeUrl(value, media = false) {
    try {
      const url = new URL(value),
        hosts = media
          ? [
              'tiktok.com',
              'tiktokcdn.com',
              'tiktokcdn-us.com',
              'tiktokcdn-eu.com',
              'tiktokv.com',
              'byteoversea.com',
              'ibytedtos.com',
              'muscdn.com',
              'ttwstatic.com',
            ]
          : ['tiktok.com'];
      return url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        (!url.port || url.port === '443') &&
        hosts.some((host) => url.hostname === host || url.hostname.endsWith('.' + host))
        ? url.href
        : '';
    } catch {
      return '';
    }
  }
  function date(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return '时间未知';
    const d = new Date(value * 1000);
    return Number.isNaN(d.getTime()) ? '时间未知' : d.toLocaleString('zh-CN', { hour12: false });
  }
  function initial(author) {
    const name =
      String(author.nickname || author.uniqueId || '?')
        .trim()
        .replace(/^@/, '') || '?';
    try {
      return [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(name)][0]
        .segment;
    } catch {
      return [...name][0] || '?';
    }
  }
  const CSS = `.library-ui .library-thumb{position:relative;flex:none;width:62px;height:78px;display:inline-flex;align-items:center;justify-content:center;border-radius:7px;overflow:hidden;background:var(--canzhao-raised, #f1f1f2)}.library-ui .library-thumb .thumb{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}.library-ui .library-thumb-empty{font-size:11px;color:var(--canzhao-muted, #8a8b91)}.library-ui{color:var(--canzhao-text, #161823)}.library-ui .library-filters{display:flex;gap:8px;align-items:center;margin-bottom:10px}.library-ui .library-filters input{min-width:0;flex:1;width:auto;margin:0}.library-ui .library-filters select{max-width:48%;min-width:115px}.library-ui .library-tabs{display:flex;gap:6px;margin:0 0 5px}.library-ui .library-tabs button{background:transparent;color:var(--canzhao-muted, #8a8b91);border:1px solid transparent;border-radius:6px;font-weight:500}.library-ui .library-tabs button[aria-selected=true]{background:var(--canzhao-hover, #f1f1f2);color:var(--canzhao-accent, #fe2c55);border-color:var(--canzhao-border, #e3e3e4);font-weight:650}.library-ui .library-author{display:flex;gap:9px;align-items:center}.library-ui .library-author-name{display:flex;align-items:baseline;gap:7px;flex-wrap:wrap;min-width:0}.library-ui .library-author-name strong{font-size:14px;overflow-wrap:anywhere}.library-ui .library-handle{font-size:12px;color:var(--canzhao-muted, #8a8b91);overflow-wrap:anywhere}.library-ui .library-avatar{position:relative;display:inline-flex;align-items:center;justify-content:center;width:34px;height:34px;flex:0 0 34px;border-radius:50%;overflow:hidden;background:var(--canzhao-raised, #f1f1f2);color:var(--canzhao-text, #161823);font-size:15px;font-weight:600}.library-ui .library-avatar img{position:absolute;inset:0;display:block;width:100%;height:100%;object-fit:cover;opacity:0}.library-ui .library-category-row{display:flex;align-items:center;gap:8px;margin-top:9px;flex-wrap:wrap}.library-ui .library-category{font-size:11px;color:var(--canzhao-muted, #8a8b91);overflow-wrap:anywhere}.library-ui .library-category-row>button{border:0;background:transparent;padding:2px 4px;font-size:12px;color:var(--canzhao-accent, #fe2c55)}.library-ui .library-category-editor{display:flex;align-items:center;gap:6px;margin-top:8px;flex-wrap:wrap}.library-ui .library-category-editor input{min-width:100px;flex:1;font-size:12px}.library-ui .library-category-editor button{font-size:12px;padding:5px 8px}.library-ui .library-category-editor .error{flex-basis:100%;margin:0;color:var(--canzhao-danger, #e5302f);font-size:12px}.library-ui .library-status{font-size:12px;color:var(--canzhao-muted, #8a8b91);margin-bottom:12px}.library-ui .library-empty{padding:25px 0;font-size:13px;color:var(--canzhao-muted, #8a8b91)}.library-ui .tile{border-color:var(--canzhao-border, #e3e3e4)}.library-ui .desc{color:var(--canzhao-text, #161823)}.library-ui .tile p{color:var(--canzhao-muted, #8a8b91)}@media(max-width:430px){.library-ui .library-filters{flex-wrap:wrap}.library-ui .library-filters input{flex-basis:100%}.library-ui .library-filters select{max-width:100%}}`;
  async function open(ctx) {
    const { node, button } = ctx,
      panel = ctx.createDrawer('我的灵感库', 'library');
    panel.body.textContent = '正在读取收藏…';
    let response;
    try {
      response = await ctx.send({ type: 'PAGE_LIBRARY' });
    } catch (error) {
      response = { ok: false, error: error.message };
    }
    if (!ctx.isCurrent(panel)) return panel;
    panel.body.replaceChildren();
    if (!response?.ok) {
      panel.body.textContent = response?.error || '收藏读取失败，请稍后重试。';
      return panel;
    }
    let data = response,
      mode = 'items',
      selected = 'all',
      aiSelected = 'all',
      editor = null,
      pending = false,
      aiBusy = false;
    const failedAvatars = new Set(),
      failedCovers = new Set(),
      section = node('section', undefined, { class: 'library-ui' }),
      status = node('p', '', { class: 'library-status', role: 'status' });
    const filters = node('div', undefined, { class: 'library-filters' }),
      search = node('input', undefined, {
        type: 'search',
        placeholder: '搜索内容、达人、标签…',
        'aria-label': '搜索灵感库',
        class: 'search',
      });
    const select = node('select', undefined, { 'aria-label': '筛选收藏分类' }),
      tabs = node('div', undefined, {
        class: 'library-tabs',
        role: 'tablist',
        'aria-label': '收藏类型',
      }),
      list = node('div', undefined, { class: 'library-list' });
    const aiSelect = node('select', undefined, { 'aria-label': '筛选 AI 分类' }),
      aiTools = node('div', undefined, { class: 'library-ai-tools' }),
      strategy = node('select', undefined, { 'aria-label': 'AI 分类方式' }),
      aiStatus = node('p', '', { class: 'library-ai-progress', role: 'status' });
    strategy.append(
      node('option', '沿用我的分类，可建议新类', { value: 'existing' }),
      node('option', 'AI 重新分类', { value: 'fresh' }),
    );
    strategy.value = ctx.aiStrategy === 'fresh' ? 'fresh' : 'existing';
    const classify = button('AI 分类', () => startClassification()),
      aiCount = node('span', '', { class: 'library-ai-count', 'aria-live': 'polite' });
    aiCount.style.fontSize = '12px';
    aiCount.style.whiteSpace = 'nowrap';
    aiTools.append(classify, aiCount, strategy);
    if (typeof ctx.openJobs === 'function')
      aiTools.append(button('查看任务', () => ctx.openJobs()));
    const suggestions = node('datalist', undefined, { id: 'canzhao-library-category-suggestions' });
    const itemTab = button('', () => setMode('items'), { role: 'tab' }),
      authorTab = button('', () => setMode('authors'), { role: 'tab' });
    tabs.append(itemTab, authorTab);
    filters.append(search, select, aiSelect);
    section.append(status, filters, tabs, aiTools, aiStatus, list, suggestions);
    panel.body.append(section);
    panel.shadow.append(node('style', CSS + AI_CSS));
    const saved = (kind) =>
      (Array.isArray(data[kind]) ? data[kind] : []).filter((value) => value?.favorite === true);
    const allCategories = () =>
      [
        ...new Set(
          [...saved('items'), ...saved('authors')]
            .map((value) => category(value.category))
            .filter(Boolean),
        ),
      ].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
    function setMode(value) {
      if (!ctx.isCurrent(panel)) return;
      mode = value;
      editor = null;
      render();
    }
    function syncStatus(message) {
      status.textContent =
        message ||
        (data.synced ? '收藏已与本地素材库同步。' : '收藏保存在浏览器；启动本地库后自动同步。');
    }
    function updateOptions() {
      const categories = allCategories();
      select.replaceChildren(
        node('option', '所有分类', { value: 'all' }),
        node('option', '未分类', { value: 'none' }),
        ...categories.map((value) => node('option', value, { value: 'category:' + value })),
      );
      if (selected.startsWith('category:') && !categories.includes(selected.slice(9)))
        selected = 'all';
      select.value = selected;
      suggestions.replaceChildren(
        ...categories.map((value) => node('option', undefined, { value })),
      );
      const aiCategories = [
        ...new Set([...saved('items'), ...saved('authors')].map(aiLabel).filter(Boolean)),
      ].sort((a, b) => a.localeCompare(b, 'zh-CN', { numeric: true }));
      aiSelect.replaceChildren(
        node('option', '所有 AI 分类', { value: 'all' }),
        node('option', '尚无 AI 分类', { value: 'none' }),
        ...aiCategories.map((value) => node('option', value, { value: 'category:' + value })),
      );
      if (aiSelected.startsWith('category:') && !aiCategories.includes(aiSelected.slice(9)))
        aiSelected = 'all';
      aiSelect.value = aiSelected;
    }
    function filtered() {
      const query = search.value.trim().toLowerCase();
      return saved(mode).filter((value) => {
        const assigned = category(value.category),
          ai = aiLabel(value),
          haystack =
            mode === 'items'
              ? `${value.description || ''} ${value.author?.uniqueId || ''} ${(value.tags || []).join(' ')} ${value.note || ''} ${assigned} ${ai}`
              : `${value.uniqueId || ''} ${value.nickname || ''} ${assigned} ${ai}`;
        return !(
          (selected === 'none' && assigned) ||
          (selected.startsWith('category:') && assigned !== selected.slice(9)) ||
          (aiSelected === 'none' && ai) ||
          (aiSelected.startsWith('category:') && ai !== aiSelected.slice(9)) ||
          (query && !haystack.toLowerCase().includes(query))
        );
      });
    }
    function aiMessage(message, error = false) {
      aiStatus.textContent = message;
      aiStatus.dataset.error = String(error);
    }
    async function startClassification() {
      if (pending || aiBusy || !ctx.isCurrent(panel)) return;
      const kind = mode,
        values = filtered(),
        ids = values.map((value) => (kind === 'items' ? value.id : value.uniqueId));
      if (!ids.length) {
        aiMessage('当前筛选没有可分类的收藏。', true);
        return;
      }
      if (ids.length > 100) {
        aiMessage(`当前有 ${ids.length} 条，请先筛选至 100 条以内再分类。`, true);
        return;
      }
      aiBusy = true;
      editor = null;
      render();
      aiMessage(`正在提交 ${ids.length} 条${kind === 'items' ? '作品' : '达人'}…`);
      try {
        const result = await ctx.send({
          type: 'PAGE_AI_CLASSIFY',
          kind,
          ids,
          strategy: strategy.value,
        });
        if (!ctx.isCurrent(panel)) return;
        if (!result?.ok) throw Error(result?.error || 'AI 分类提交失败，请重试。');
        const job = result.jobs?.[0],
          jobId = job?.id || job?.jobId;
        if (!jobId) throw Error('未收到分类任务，请重试。');
        aiMessage(
          `已提交 ${ids.length} 条${kind === 'items' ? '作品' : '达人'}，可在任务中查看进度。`,
        );
        if (!root.CanzhaoCurationUI?.watchJob) return;
        const done = await root.CanzhaoCurationUI.watchJob(ctx, panel, jobId, (current) =>
          aiMessage(current.message || '正在分类…'),
        );
        if (!ctx.isCurrent(panel)) return;
        if (!done) {
          aiMessage('AI 分类仍在进行，可在“查看任务”中继续查看。');
          return;
        }
        if (done.status !== 'done')
          throw Error(
            typeof done.error === 'string'
              ? done.error
              : done.message || 'AI 分类未完成，请在任务中查看原因。',
          );
        const latest = await ctx.send({ type: 'PAGE_LIBRARY' });
        if (!ctx.isCurrent(panel)) return;
        if (!latest?.ok)
          throw Error(latest?.error || '任务已结束，收藏结果读取失败，请重新打开灵感库。');
        data = { ...data, ...latest };
        render();
        const counts = done.result?.classify?.counts || done.result?.counts;
        if (counts) {
          const number = (key) => Math.max(0, Number(counts[key]) || 0);
          aiMessage(
            `分类结果：${number('classified')} 条已分类，${number('insufficient')} 条依据不足，${number('skipped')} 条跳过，${number('failed')} 条失败。手动分类已保留。`,
            number('failed') > 0,
          );
        } else aiMessage('任务已结束，已更新收藏中的 AI 分类；手动分类已保留。');
      } catch (error) {
        if (ctx.isCurrent(panel)) aiMessage(error.message || 'AI 分类失败，请重试。', true);
      } finally {
        aiBusy = false;
        if (ctx.isCurrent(panel)) render();
      }
    }
    // TikTok cover URLs carry an x-expires signature and stop loading after it
    // passes. Try a fresh cover from the current page, the stored cover while
    // still valid, then a local first frame or image; otherwise keep a placeholder.
    const expired = (value) => {
      try {
        const at = Number(new URL(value).searchParams.get('x-expires'));
        return Number.isFinite(at) && at > 0 && at * 1000 < Date.now();
      } catch {
        return false;
      }
    };
    const localImage = (value) =>
      [value.firstFrame, ...(value.localFiles || [])].find(
        (path) => typeof path === 'string' && /\.(jpe?g|png|webp)$/i.test(path),
      );
    function thumbnail(value) {
      const wrap = node('span', undefined, { class: 'library-thumb' }),
        empty = node('span', '无封面', { class: 'library-thumb-empty' });
      wrap.append(empty);
      const urls = [
        ...new Set(
          [ctx.freshCover?.(value.id), value.cover]
            .map((url) => safeUrl(url, true))
            .filter((url) => url && !expired(url) && !failedCovers.has(url)),
        ),
      ];
      const local = localImage(value);
      const show = (src) => {
        const image = node('img', undefined, {
          alt: '',
          class: 'thumb',
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        });
        image.addEventListener('load', () => empty.remove(), { once: true });
        image.addEventListener(
          'error',
          () => {
            if (src.startsWith('http')) failedCovers.add(src);
            image.remove();
            next();
          },
          { once: true },
        );
        image.src = src;
        wrap.prepend(image);
      };
      async function next() {
        const url = urls.shift();
        if (url) {
          show(url);
          return;
        }
        if (!local || typeof ctx.assetImage !== 'function') return;
        const data = await ctx.assetImage(local).catch(() => null);
        if (data && wrap.isConnected) show(data);
      }
      void next();
      return wrap;
    }
    function avatar(author) {
      const name = String(author.nickname || author.uniqueId || '未知达人'),
        wrap = node('span', undefined, {
          class: 'library-avatar',
          role: 'img',
          'aria-label': name + '的头像',
        }),
        fallback = node('span', initial(author), { class: 'library-avatar-fallback' });
      wrap.append(fallback);
      const url = safeUrl(author.avatar, true);
      if (url && !failedAvatars.has(url)) {
        const image = node('img', undefined, {
          alt: '',
          loading: 'lazy',
          referrerpolicy: 'no-referrer',
        });
        image.addEventListener(
          'load',
          () => {
            if (image.naturalWidth > 0) {
              image.style.opacity = '1';
              fallback.hidden = true;
            } else fail();
          },
          { once: true },
        );
        function fail() {
          failedAvatars.add(url);
          image.remove();
          fallback.hidden = false;
        }
        image.addEventListener('error', fail, { once: true });
        image.src = url;
        wrap.append(image);
      }
      return wrap;
    }
    function categoryControls(tile, value, kind) {
      const id = kind === 'author' ? value.uniqueId : value.id,
        key = kind + ':' + id;
      const row = node('div', undefined, { class: 'library-category-row' }),
        label = node('span', category(value.category) || '未分类', { class: 'library-category' });
      const edit = button(
        '分类',
        () => {
          if (pending || aiBusy) return;
          editor = { key, kind, id, value: category(value.category), error: '' };
          render();
          list.querySelector('[aria-label="分类名称"]')?.focus();
        },
        {
          'data-category-edit': '',
          'aria-label': `分类${kind === 'author' ? '达人' : '作品'} ${id}`,
        },
      );
      edit.disabled = pending || aiBusy;
      row.append(node('span', '我的分类', { class: 'library-manual-label' }), label, edit);
      tile.append(row);
      const ai = aiLabel(value);
      if (ai || value.aiCategory?.status === 'insufficient') {
        const aiRow = node('div', undefined, { class: 'library-category-row' });
        aiRow.append(
          node('span', ai ? `AI：${ai}` : 'AI：依据不足', { class: 'library-ai-category' }),
        );
        if (ai && ai !== category(value.category)) {
          const adopt = button(
            '采用',
            async () => {
              if (pending || aiBusy || !ctx.isCurrent(panel)) return;
              pending = true;
              editor = null;
              render();
              aiMessage('正在保存分类…');
              try {
                const result = await ctx.send({
                  type: 'PAGE_LIBRARY_UPDATE',
                  kind,
                  id,
                  patch: { category: ai },
                });
                if (!ctx.isCurrent(panel)) return;
                if (!result?.ok) throw Error(result?.error || '分类保存失败，请重试。');
                data = { ...data, ...result };
                aiMessage(
                  `已采用「${ai}」作为我的分类${result.synced === false ? '，保存在浏览器，连接本地库后同步' : ''}。`,
                );
              } catch (error) {
                if (ctx.isCurrent(panel))
                  aiMessage(error.message || '分类保存失败，请重试。', true);
              } finally {
                pending = false;
                if (ctx.isCurrent(panel)) render();
              }
            },
            { 'aria-label': `采用 AI 分类 ${id}` },
          );
          adopt.disabled = pending || aiBusy;
          aiRow.append(adopt);
        }
        tile.append(aiRow);
        if (typeof value.aiCategory.reason === 'string' && value.aiCategory.reason.trim()) {
          const reason = node('details', undefined, { class: 'library-ai-reason' });
          reason.append(node('summary', '分类依据'), node('div', value.aiCategory.reason));
          const basisNames = { metadata: '标题与资料', visual: '画面', copywriting: '文案' },
            basis = (Array.isArray(value.aiCategory.basis) ? value.aiCategory.basis : [])
              .map((value) => basisNames[value])
              .filter(Boolean);
          if (basis.length) reason.append(node('div', '参考：' + basis.join('、')));
          tile.append(reason);
        }
      }
      if (editor?.key !== key) return;
      const current = editor,
        form = node('div', undefined, { class: 'library-category-editor' }),
        input = node('input', undefined, {
          type: 'text',
          maxlength: '80',
          placeholder: '输入分类，留空为未分类',
          'aria-label': '分类名称',
          list: suggestions.id,
        });
      input.value = current.value;
      input.addEventListener('input', () => {
        current.value = input.value;
      });
      const error = node('p', current.error, { class: 'error', role: 'alert' });
      const cancel = button('取消', () => {
        if (pending) return;
        editor = null;
        render();
      });
      const save = button(
        '保存分类',
        async () => {
          if (pending || !ctx.isCurrent(panel)) return;
          pending = true;
          save.disabled = cancel.disabled = input.disabled = true;
          search.disabled =
            select.disabled =
            aiSelect.disabled =
            strategy.disabled =
            classify.disabled =
            itemTab.disabled =
            authorTab.disabled =
              true;
          for (const control of list.querySelectorAll('[data-category-edit]'))
            control.disabled = true;
          current.value = input.value;
          const next = category(input.value);
          error.textContent = '';
          try {
            const result = await ctx.send({
              type: 'PAGE_LIBRARY_UPDATE',
              kind,
              id,
              patch: { category: next },
            });
            if (!ctx.isCurrent(panel)) return;
            if (!result?.ok) throw Error(result?.error || '分类保存失败，请重试。');
            data = { ...data, ...result };
            editor = null;
            pending = false;
            render();
            syncStatus(
              result.synced === false
                ? '分类已保存在浏览器，连接本地库后同步。'
                : next
                  ? `已移到「${next}」。`
                  : '已移到未分类。',
            );
          } catch (cause) {
            if (!ctx.isCurrent(panel)) return;
            current.error = cause.message || '分类保存失败，请重试。';
            pending = false;
            render();
          } finally {
            pending = false;
          }
        },
        { class: 'primary' },
      );
      save.disabled = cancel.disabled = input.disabled = pending;
      form.append(input, save, cancel, error);
      tile.append(form);
    }
    function render() {
      if (!ctx.isCurrent(panel)) return;
      updateOptions();
      syncStatus();
      list.replaceChildren();
      search.disabled =
        select.disabled =
        aiSelect.disabled =
        itemTab.disabled =
        authorTab.disabled =
          pending;
      strategy.disabled = classify.disabled = pending || aiBusy;
      classify.textContent = aiBusy ? '分类中…' : 'AI 分类';
      classify.title = `对当前筛选的 ${filtered().length} 条收藏分类，每次最多 100 条`;
      aiCount.textContent = `当前 ${filtered().length} 条`;
      itemTab.textContent = `作品 ${saved('items').length}`;
      authorTab.textContent = `达人 ${saved('authors').length}`;
      for (const [tab, value] of [
        [itemTab, 'items'],
        [authorTab, 'authors'],
      ]) {
        tab.setAttribute('aria-selected', String(mode === value));
        tab.classList.toggle('primary', mode === value);
      }
      const query = search.value.trim().toLowerCase();
      let count = 0;
      for (const value of filtered()) {
        count++;
        const tile = node('article', undefined, {
          class: 'tile',
          'data-library-kind': mode === 'items' ? 'item' : 'author',
          'data-library-id': mode === 'items' ? value.id : value.uniqueId,
        });
        if (mode === 'authors') {
          const header = node('div', undefined, { class: 'library-author' }),
            name = node('div', undefined, { class: 'library-author-name' });
          name.append(
            node('strong', value.nickname || value.uniqueId || '未知达人'),
            node('span', '@' + (value.uniqueId || '未知'), { class: 'library-handle' }),
          );
          header.append(avatar(value), name);
          tile.append(header, node('p', `公开地区：${value.region || '未知'}`));
          tile.append(
            node('a', '查看达人', {
              href: `https://www.tiktok.com/@${encodeURIComponent(value.uniqueId || '')}`,
            }),
          );
          categoryControls(tile, value, 'author');
        } else {
          const top = node('div', undefined, { class: 'row' });
          top.append(thumbnail(value));
          const description = node('div', undefined, { class: 'grow' });
          description.append(
            node('div', value.description || '无描述', { class: 'desc' }),
            node(
              'p',
              `@${value.author?.uniqueId || '未知'} · ${(ctx.formatDate || date)(value.createTime)}`,
            ),
          );
          top.append(description);
          tile.append(top);
          if (value.tags?.length || value.note)
            tile.append(
              node('p', [value.tags?.join(' · '), value.note].filter(Boolean).join('\n')),
            );
          const actions = node('div', undefined, { class: 'row actions' });
          actions.append(
            button('下载', () => ctx.runAction('DOWNLOAD', [value.id])),
            button('标签 / 备注', () => ctx.openNote(value)),
          );
          if (typeof ctx.openCopy === 'function')
            actions.append(button('提取文案', () => ctx.openCopy(value.id)));
          const source = safeUrl(value.url);
          if (source) actions.append(node('a', '原作品', { href: source }));
          if (value.firstFrame)
            actions.append(button('查看首帧', () => ctx.openAsset(value.firstFrame)));
          if (value.analysisPath)
            actions.append(button('报告', () => ctx.openAsset(value.analysisPath)));
          tile.append(actions);
          categoryControls(tile, value, 'item');
        }
        list.append(tile);
      }
      if (!count)
        list.append(
          node(
            'p',
            query || selected !== 'all' || aiSelected !== 'all'
              ? '没有匹配的收藏。'
              : '还没有收藏。',
            { class: 'library-empty' },
          ),
        );
    }
    search.addEventListener('input', () => {
      editor = null;
      render();
    });
    select.addEventListener('change', () => {
      selected = select.value;
      editor = null;
      render();
    });
    aiSelect.addEventListener('change', () => {
      aiSelected = aiSelect.value;
      editor = null;
      render();
    });
    render();
    return panel;
  }
  root.CanzhaoLibraryUI = { open };
})(globalThis);

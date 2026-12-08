(function (root) {
  'use strict';
  const terminal = new Set(['done', 'error', 'cancelled', 'canceled']);
  const CSS = `.curation-ui{color:var(--canzhao-text, #161823)}.curation-ui .copy-intro,.curation-ui .copy-status,.curation-ui .copy-reason,.curation-ui .copy-coverage{font-size:12px;line-height:1.6;color:var(--canzhao-muted, #8a8b91)}.curation-ui .copy-actions,.curation-ui .copy-heading{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.curation-ui .copy-actions{margin:12px 0}.curation-ui .copy-part{border-top:1px solid var(--canzhao-border, #e3e3e4);padding:14px 0}.curation-ui .copy-heading{justify-content:space-between}.curation-ui .copy-heading h3{margin:0;font-size:14px}.curation-ui .copy-heading button{font-size:12px;padding:4px 8px}.curation-ui pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;font-size:13px;line-height:1.7;margin:10px 0;color:var(--canzhao-text, #161823)}.curation-ui .copy-segment{margin:9px 0}.curation-ui .copy-segment time{font-size:11px;color:var(--canzhao-muted, #8a8b91)}.curation-ui .copy-segment pre{margin:3px 0}.curation-ui .copy-status[data-error=true]{color:var(--canzhao-danger, #e5302f)}`;
  const text = (value) => (typeof value === 'string' ? value : '');
  const parts = (value) =>
    Array.isArray(value?.segments)
      ? value.segments.filter((segment) => text(segment?.text).trim())
      : [];
  function time(value) {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '';
    const seconds = Math.floor(value);
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  }
  // Bounded to this drawer; closing or replacing it prevents all subsequent reads.
  async function watchJob(ctx, panel, jobId, onUpdate) {
    const win = panel.body.ownerDocument.defaultView;
    const interval = Math.max(1, Number(ctx.pollIntervalMs) || 1500),
      limit = Math.min(120, Math.max(1, Number(ctx.maxPolls) || 80));
    for (let attempt = 0; attempt < limit; attempt++) {
      if (!ctx.isCurrent(panel)) return undefined;
      if (attempt) await new Promise((resolve) => win.setTimeout(resolve, interval));
      if (!ctx.isCurrent(panel)) return undefined;
      const response = await ctx.send({ type: 'PAGE_AI_JOB', jobId });
      if (!ctx.isCurrent(panel)) return undefined;
      if (!response?.ok || !response.job)
        throw Error(response?.error || '任务进度读取失败，可稍后在任务中查看。');
      const job = response.job;
      if (String(job.id || job.jobId || '') !== String(jobId))
        throw Error('返回的任务不匹配，请在任务中查看。');
      onUpdate?.(job);
      if (terminal.has(job.status)) return job;
    }
    return null;
  }
  async function openCopy(ctx, itemId) {
    const { node, button } = ctx,
      panel = ctx.createDrawer('提取文案', 'copywriting'),
      id = String(itemId || '');
    const section = node('section', undefined, { class: 'curation-ui' }),
      status = node('p', '正在读取原文…', { class: 'copy-status', role: 'status' }),
      content = node('div');
    const actions = node('div', undefined, { class: 'copy-actions' });
    section.append(
      node('p', '发布文案可直接复制；提取后会分别显示画面文字和口播原文。', {
        class: 'copy-intro',
      }),
      actions,
      status,
      content,
    );
    panel.body.replaceChildren(section);
    panel.shadow.append(node('style', CSS));
    let item = ctx.item && String(ctx.item.id) === id ? ctx.item : null,
      copywriting = null,
      busy = false;
    function announce(message, error = false) {
      if (!ctx.isCurrent(panel)) return;
      status.textContent = message;
      status.dataset.error = String(error);
    }
    function copyButton(label, value) {
      const control = button(
        '复制',
        async (event) => {
          if (!event?.isTrusted || !ctx.isCurrent(panel)) return;
          try {
            const clipboard = panel.body.ownerDocument.defaultView.navigator.clipboard;
            if (!clipboard?.writeText) throw Error('浏览器暂不支持复制，请选中文字手动复制。');
            await clipboard.writeText(value);
            announce(`已复制${label}。`);
          } catch (error) {
            announce(error?.message || '复制失败，请选中文字手动复制。', true);
          }
        },
        { 'aria-label': `复制${label}` },
      );
      control.disabled = !value.trim();
      return control;
    }
    function renderPart(title, value, kind) {
      const block = node('section', undefined, { class: 'copy-part', 'data-copy-part': kind }),
        heading = node('div', undefined, { class: 'copy-heading' }),
        segments = parts(value);
      const raw =
        kind === 'caption' ? text(value?.text) : segments.map((segment) => segment.text).join('\n');
      heading.append(node('h3', title), copyButton(title, raw));
      block.append(heading);
      if (kind === 'caption') block.append(node('pre', raw || '这条作品没有发布文案。'));
      else {
        for (const segment of segments) {
          const row = node('div', undefined, { class: 'copy-segment' });
          const start = time(segment.start),
            end = time(segment.end),
            stamp =
              Number.isInteger(segment.page) && segment.page > 0
                ? `第 ${segment.page} 张`
                : start
                  ? end && end !== start
                    ? `${start}–${end}`
                    : start
                  : '';
          if (stamp) row.append(node('time', stamp));
          row.append(node('pre', segment.text));
          block.append(row);
        }
        const labels = {
          ok: '已提取',
          empty: kind === 'speech' ? '未检出口播' : '未检出文字',
          partial: '部分提取',
          unavailable: '暂不可提取',
          error: '提取失败',
          not_applicable: '不适用',
        };
        if (!value) block.append(node('p', '点击上方按钮开始提取。', { class: 'copy-reason' }));
        else if (value.status !== 'ok' || value.reason)
          block.append(
            node(
              'p',
              [labels[value.status] || '状态未知', text(value.reason)].filter(Boolean).join(' · '),
              { class: 'copy-reason' },
            ),
          );
        if (kind === 'visual' && value?.coverage) {
          const coverage = value.coverage,
            examined = Number.isFinite(coverage.examined) ? coverage.examined : 0,
            total = Number.isFinite(coverage.total) ? coverage.total : null;
          let detail =
            coverage.kind === 'gallery'
              ? `已检查 ${examined}${total === null ? '' : ` / ${total}`} 张图片`
              : `视频画面抽样：已检查 ${examined} 帧${Number.isFinite(coverage.sampleEverySeconds) ? `，约每 ${coverage.sampleEverySeconds} 秒一帧` : ''}`;
          if (coverage.kind !== 'gallery') detail += '；抽样结果，非逐帧全文；短暂字幕可能遗漏';
          else if (coverage.complete === false) detail += ' · 图片未全部检查';
          block.append(node('p', detail, { class: 'copy-coverage' }));
        }
      }
      content.append(block);
    }
    function render() {
      if (!ctx.isCurrent(panel)) return;
      content.replaceChildren();
      renderPart('发布文案', copywriting?.caption || { text: text(item?.description) }, 'caption');
      renderPart('画面文字', copywriting?.visual, 'visual');
      renderPart('口播原文', copywriting?.speech, 'speech');
    }
    function accept(value) {
      if (!value || String(value.itemId || '') !== id) return false;
      copywriting = value;
      return true;
    }
    const start = button(
      '提取字幕与口播',
      async () => {
        if (busy || !item || !ctx.isCurrent(panel)) return;
        busy = true;
        start.disabled = true;
        announce('正在提交提取任务…');
        try {
          const response = await ctx.send({ type: 'PAGE_COPYWRITING', id });
          if (!ctx.isCurrent(panel)) return;
          if (!response?.ok) throw Error(response?.error || '提取任务提交失败，请重试。');
          const job = response.jobs?.[0],
            jobId = job?.id || job?.jobId;
          if (!jobId) throw Error('未收到提取任务，请重试。');
          announce('已提交，正在提取字幕与口播…');
          const done = await watchJob(ctx, panel, jobId, (current) =>
            announce(text(current.message) || '正在提取字幕与口播…'),
          );
          if (!ctx.isCurrent(panel)) return;
          if (!done) {
            announce('提取仍在进行，可在“查看任务”中继续查看。');
            return;
          }
          const accepted = accept(done.result?.copywriting);
          if (accepted) render();
          if (done.status !== 'done')
            throw Error(
              text(done.error) || text(done.message) || '提取未完成，可在任务中查看原因。',
            );
          if (!accepted) {
            const latest = await ctx.send({ type: 'PAGE_LIBRARY' });
            if (!ctx.isCurrent(panel)) return;
            if (
              !latest?.ok ||
              !accept(latest.items?.find((value) => String(value.id) === id)?.copywriting)
            )
              throw Error('任务已结束，但未取得这条作品的文案结果，请在任务中查看。');
          }
          render();
          announce(text(done.message) || '提取已完成；未检出或未覆盖的部分已分别说明。');
          busy = false;
          start.disabled = false;
        } catch (error) {
          if (!ctx.isCurrent(panel)) return;
          busy = false;
          start.disabled = false;
          announce(error?.message || '提取失败，请重试。', true);
        }
      },
      { class: 'primary' },
    );
    start.disabled = true;
    actions.append(start);
    if (typeof ctx.openJobs === 'function')
      actions.append(button('查看任务', () => ctx.openJobs()));
    if (item) {
      accept(item.copywriting);
      render();
      announce('原文已就绪，正在读取已保存的提取结果…');
    }
    let lookupError = '';
    try {
      const response = await ctx.send({ type: 'PAGE_LIBRARY' });
      if (!ctx.isCurrent(panel)) return panel;
      if (!response?.ok) throw Error(response?.error || '原文读取失败。');
      const saved = response.items?.find((value) => String(value.id) === id);
      if (saved) {
        item = item ? { ...saved, ...item } : saved;
        accept(saved.copywriting);
      }
    } catch (error) {
      lookupError = error?.message || '原文读取失败。';
      if (!item) {
        announce(lookupError, true);
        return panel;
      }
    }
    if (!ctx.isCurrent(panel)) return panel;
    if (!item) {
      announce('未找到这条作品，请返回原页面重新打开。', true);
      return panel;
    }
    render();
    start.disabled = false;
    announce(
      lookupError
        ? `已显示页面原文；已保存的提取结果暂时读取失败：${lookupError}`
        : copywriting
          ? '已显示上次提取结果。'
          : '原文已就绪，提取字幕与口播需要一些时间。',
      Boolean(lookupError),
    );
    return panel;
  }
  root.CanzhaoCurationUI = { openCopy, watchJob };
})(globalThis);

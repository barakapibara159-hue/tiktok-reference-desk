/* Analysis is launched only by the isolated extension's trusted buttons. */
(function (root) {
  'use strict';
  const DEFAULTS = { followers: 200, comments: 1000, posts: 3000 };
  function errorIfStopped(signal, ctx, route) {
    if (signal.aborted || ctx.route() !== route) throw Error('已停止；已下载的文件会保留。');
  }
  function open(ctx, scope, ids = []) {
    const { node, button } = ctx,
      panel = ctx.createDrawer(scope === 'account' ? '账号分析' : '作品分析', 'research');
    let mode = 'content',
      running = false;
    const tabs = node('div', undefined, { class: 'row', style: 'margin-bottom:16px' }),
      intro = node('p', '', { class: 'intro' });
    const content = button('内容分析', () => select('content')),
      interaction = button('互动分析', () => select('interaction'));
    tabs.append(content, interaction);
    const sampleLabel = node('label', '采集数量 ', { style: 'margin:12px 0' }),
      sample = node('select', undefined, { 'aria-label': '互动采集数量' });
    const counts = scope === 'account' ? [100, 200, 500] : [300, 1000, 3000];
    for (const n of counts)
      sample.append(
        node('option', scope === 'account' ? `前 ${n} 名粉丝样本` : `最多 ${n} 条评论`, {
          value: n,
        }),
      );
    sample.value = String(scope === 'account' ? DEFAULTS.followers : DEFAULTS.comments);
    sampleLabel.append(sample);
    const note = node('textarea', undefined, {
      'aria-label': '额外关注点',
      placeholder: '额外关注点（可不填）',
      style: 'min-height:70px;margin-bottom:12px',
    });
    const status = node('p', '', {
        class: 'notice',
        role: 'status',
        style: 'white-space:pre-wrap',
      }),
      actions = node('div', undefined, { class: 'row' });
    const start = button('开始内容分析', run, { class: 'primary' }),
      stop = button('停止', () => ctx.abort());
    stop.hidden = true;
    actions.append(start, stop);
    const hint = node('p', '报告会标明实际获取量、审阅样本和未知项。', { class: 'muted' });
    function select(value) {
      if (running) return;
      mode = value;
      content.classList.toggle('primary', mode === 'content');
      interaction.classList.toggle('primary', mode === 'interaction');
      sampleLabel.hidden = mode !== 'interaction';
      intro.textContent =
        mode === 'content'
          ? scope === 'account'
            ? '自动载入账号作品并下载，概括占比、方向、风格、梗和发文频率。'
            : '看这条作品讲什么、怎么讲、画面风格，以及值得复刻的做法。'
          : scope === 'account'
            ? '采集可见粉丝样本，分别统计用户公开地区、作品参考地区及未知比例。'
            : '采集这条作品的评论，概括讨论焦点和梗，分别呈现评论用户的公开地区与作品参考地区。';
      start.textContent = mode === 'content' ? '开始内容分析' : '开始互动分析';
    }
    async function run() {
      if (running) return;
      running = true;
      start.disabled = true;
      content.disabled = true;
      interaction.disabled = true;
      stop.hidden = false;
      const controller = ctx.begin(),
        signal = controller.signal,
        route = ctx.route(),
        author = ctx.author();
      const update = (text) => {
        if (ctx.isCurrent(panel)) status.textContent = text;
      };
      try {
        if (!author?.uniqueId) throw Error('账号信息尚未读取，稍后重试。');
        // Check before minutes of scrolling, not after.
        if (ctx.bridgeReady && !(await ctx.bridgeReady()))
          throw Error('本地服务未启动：请先双击「启动本地素材库.command」，再点开始。');
        const kind = mode === 'content' ? 'posts' : scope === 'account' ? 'followers' : 'comments';
        let coverage = {
          complete: scope === 'item',
          collected: ids.length,
          count: ids.length,
          reason: '当前作品',
        };
        if (scope === 'account' || mode === 'interaction') {
          if (!root.CanzhaoCollection) throw Error('采集模块未加载，请刷新 TikTok 页面。');
          update(mode === 'content' ? '正在载入账号作品…' : '正在读取原生列表…');
          coverage = await root.CanzhaoCollection.collect({
            kind,
            author,
            itemId: ids[0],
            limit: mode === 'interaction' ? Number(sample.value) : DEFAULTS.posts,
            signal,
            onProgress: (p) =>
              update(
                typeof p === 'string'
                  ? p
                  : `已读取 ${p.count ?? p.collected ?? 0} 条${p.message ? ' · ' + p.message : ''}`,
              ),
            getSnapshot: () => ctx.snapshot(kind),
            rescan: ctx.rescan,
          });
          errorIfStopped(signal, ctx, route);
          // Unavailable means collection never ran or read nothing; leftover page data is not this run's sample.
          if (coverage?.status === 'unavailable')
            throw Error(coverage.reason || '本次未能采集，未生成报告。');
        }
        await ctx.sync();
        errorIfStopped(signal, ctx, route);
        const selected =
          scope === 'account'
            ? ctx
                .items()
                .filter((x) => x.author?.uniqueId?.toLowerCase() === author.uniqueId.toLowerCase())
                .map((x) => x.id)
            : ids;
        let audience = { users: [], comments: [] };
        if (mode === 'content') {
          if (!selected.length) throw Error('没有取得可分析的作品。');
          for (let at = 0; at < selected.length; at += 20) {
            errorIfStopped(signal, ctx, route);
            update(`准备下载素材 ${Math.min(at + 20, selected.length)}/${selected.length}…`);
            const response = await ctx.send({
              type: 'PAGE_RESEARCH_MEDIA',
              ids: selected.slice(at, at + 20),
            });
            if (!response?.ok) throw Error(response?.error || '素材准备失败');
          }
        } else {
          const snapshot = ctx.snapshot(kind),
            cap = Number(sample.value),
            comments = (snapshot.comments || []).slice(0, cap);
          const users =
            kind === 'followers'
              ? (snapshot.users || []).slice(0, cap)
              : [
                  ...new Map(
                    comments
                      .map((c) => [
                        c.author?.handle || c.author?.uniqueId || c.author?.id,
                        c.author,
                      ])
                      .filter(([key, value]) => key && value),
                  ).values(),
                ];
          audience = {
            users,
            comments: kind === 'followers' ? [] : comments,
            coverage: {
              [kind === 'followers' ? 'users' : 'comments']: {
                ...coverage,
                collected: kind === 'followers' ? users.length : comments.length,
                sampling:
                  kind === 'followers'
                    ? `原生列表前 ${users.length} 名粉丝，非随机样本`
                    : '原生评论排序与已展开回复',
              },
            },
          };
          if (!audience.users.length && !audience.comments.length)
            throw Error(coverage.reason || '当前页面没有开放这份列表，尚未获取可分析的数据。');
          const candidates = audience.users.filter((u) => !u.region).slice(0, 100);
          let checked = 0;
          for (let at = 0; at < candidates.length; at += 10) {
            errorIfStopped(signal, ctx, route);
            update(
              `补查用户公开资料与作品地区 ${Math.min(at + 10, candidates.length)}/${candidates.length}…`,
            );
            const response = await ctx.send({
              type: 'PAGE_RESEARCH_REGIONS',
              users: candidates.slice(at, at + 10),
            });
            if (response?.ok) {
              const values = new Map(
                (response.users || []).map((u) => [
                  (u.handle || u.uniqueId || '').toLowerCase(),
                  u,
                ]),
              );
              audience.users = audience.users.map((u) => ({
                ...u,
                ...(values.get((u.handle || u.uniqueId || '').toLowerCase()) || {}),
              }));
            }
            checked += Math.min(10, candidates.length - at);
          }
          audience.coverage.regionProfilesChecked = checked;
          const people = new Map(
            audience.users.map((u) => [(u.handle || u.uniqueId || '').toLowerCase(), u]),
          );
          audience.comments = audience.comments.map((c) => ({
            ...c,
            author: {
              ...c.author,
              ...(people.get((c.author?.handle || c.author?.uniqueId || '').toLowerCase()) || {}),
            },
          }));
        }
        errorIfStopped(signal, ctx, route);
        update('正在创建分析任务…');
        const result = await ctx.send({
          type: 'PAGE_RESEARCH_START',
          scope,
          mode,
          ids: selected,
          audience,
          coverage,
          prompt: note.value.slice(0, 2000),
        });
        if (!result?.ok) throw Error(result?.error || '分析未能开始');
        update('已开始，在任务中查看进度和报告。');
        await ctx.refresh();
        if (ctx.isCurrent(panel)) ctx.openJobs();
      } catch (error) {
        update(signal.aborted ? '已停止；已完成的素材会保留。' : error.message);
      } finally {
        running = false;
        start.disabled = false;
        content.disabled = false;
        interaction.disabled = false;
        stop.hidden = true;
        ctx.finish(controller);
      }
    }
    panel.body.append(tabs, intro, sampleLabel, note, actions, status, hint);
    select('content');
  }
  function renderReport(container, text) {
    const doc = container.ownerDocument;
    container.replaceChildren();
    let table = null,
      collection = null;
    const methodsByParent = new Map();
    function disclosure(label) {
      const details = doc.createElement('details');
      details.style.cssText =
        'margin:12px 0;padding:10px 12px;background:var(--canzhao-raised, #f1f1f2);border-radius:8px';
      const summary = doc.createElement('summary');
      summary.textContent = label;
      summary.style.cssText = 'cursor:pointer;font-size:13px;font-weight:600';
      details.append(summary);
      return details;
    }
    for (const line of String(text).split('\n')) {
      const heading = /^(#{1,6})\s+/.exec(line),
        plain = line.replace(/^#{1,6}\s+/, '').replace(/\*\*/g, '');
      if (heading) {
        table = null;
        if (collection && heading[1].length <= collection.level) collection = null;
        if (plain.trim() === '采集说明') {
          const details = disclosure('采集说明');
          container.append(details);
          collection = { element: details, level: heading[1].length };
          continue;
        }
      }
      const parent = collection?.element || container;
      if (/^\s*\|/.test(line)) {
        if (/^\s*\|?[\s:|\-]+\|\s*$/.test(line)) continue;
        if (!table) {
          table = doc.createElement('table');
          table.style.cssText =
            'border-collapse:collapse;width:100%;font-size:12px;margin:10px 0 16px';
          parent.append(table);
        }
        const row = doc.createElement('tr');
        for (const value of line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')) {
          const cell = doc.createElement('td');
          cell.textContent = value.trim().replace(/\*\*/g, '');
          cell.style.cssText =
            'padding:7px 8px;border-bottom:1px solid var(--canzhao-border, #e3e3e4);vertical-align:top';
          row.append(cell);
        }
        table.append(row);
        continue;
      }
      table = null;
      if (!line.trim()) continue;
      const el = doc.createElement(heading ? 'h3' : 'p');
      el.textContent = plain;
      el.style.cssText = heading
        ? 'margin:18px 0 8px;font-size:15px'
        : 'white-space:pre-wrap;line-height:1.65;margin:6px 0;font-size:13px';
      if (/^\*\*[^*\n]+怎么做\*\*：/.test(line)) {
        let methods = methodsByParent.get(parent);
        if (!methods) {
          methods = disclosure('各方向的结构、画面与复刻要点');
          methodsByParent.set(parent, methods);
          parent.append(methods);
        }
        methods.append(el);
      } else parent.append(el);
    }
  }
  root.CanzhaoAnalysisUI = { open, renderReport };
})(globalThis);

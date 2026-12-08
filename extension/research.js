(function (root, factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.CanzhaoResearch = api;
})(
  typeof window === 'object' ? window : typeof globalThis === 'object' ? globalThis : null,
  function () {
    'use strict';
    const CHANNEL = 'CANZHAO_RESEARCH_V1';
    const LIMITS = Object.freeze({
      bytes: 4 * 1024 * 1024,
      users: 1000,
      comments: 1500,
      posts: 1500,
    });
    const object = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
    const first = (...values) =>
      values.find((value) => value !== undefined && value !== null && value !== '');
    const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
    function id(value) {
      if (typeof value === 'number')
        return Number.isSafeInteger(value) && value > 0 ? String(value) : '';
      return typeof value === 'string' && /^\d{5,30}$/.test(value) ? value : '';
    }
    function count(value) {
      if (typeof value === 'string' && /^\d{1,15}$/.test(value)) value = Number(value);
      return Number.isSafeInteger(value) && value >= 0 ? value : null;
    }
    function handle(value) {
      value = text(value, 128).replace(/^@/, '');
      return /^[\w.-]{1,128}$/.test(value) ? value : '';
    }
    function regionCode(value) {
      const code = text(value, 8).trim().toUpperCase();
      return /^[A-Z]{2}$/.test(code) && !['XX', 'ZZ'].includes(code) ? code : null;
    }
    function route(pageUrl) {
      try {
        const parsed = new URL(pageUrl);
        if (parsed.protocol !== 'https:' || !/(^|\.)tiktok\.com$/.test(parsed.hostname))
          return null;
        const match = /^\/@([^/]+)(?:\/(video|photo)\/(\d+))?\/?$/.exec(parsed.pathname);
        if (!match) return null;
        const name = handle(decodeURIComponent(match[1]));
        return name
          ? {
              handle: name,
              itemId: id(match[3]),
              origin: parsed.origin,
              pageUrl: parsed.origin + parsed.pathname,
            }
          : null;
      } catch {
        return null;
      }
    }
    function user(raw) {
      if (object(raw?.user)) raw = raw.user;
      if (!object(raw)) return null;
      const uid = id(first(raw.id, raw.uid, raw.userId, raw.user_id));
      const name = handle(first(raw.uniqueId, raw.unique_id, raw.uniqueID, raw.handle));
      if (!uid && !name) return null;
      let region = null,
        regionSource = null;
      for (const key of ['region', 'countryCode', 'country_code']) {
        const value = text(raw[key], 8).trim().toUpperCase();
        if (/^[A-Z]{2}$/.test(value) && !['XX', 'ZZ'].includes(value)) {
          region = value;
          regionSource = `公开用户字段 user.${key}`;
          break;
        }
      }
      const result = {
        id: uid,
        handle: name,
        uniqueId: name,
        nickname: text(first(raw.nickname, raw.nickName), 200),
        region,
        regionSource,
      };
      if (Object.prototype.hasOwnProperty.call(raw, 'workRegion') || raw.workRegionLookupStatus) {
        const evidence = raw.workRegionEvidence,
          target = route(evidence?.url),
          itemId = id(evidence?.itemId);
        const verified =
          regionCode(raw.workRegion) &&
          raw.workRegionSource === 'item.locationCreated' &&
          name &&
          itemId &&
          target?.origin === 'https://www.tiktok.com' &&
          target.itemId === itemId &&
          target.handle.toLowerCase() === name.toLowerCase() &&
          target.pageUrl === evidence.url;
        result.workRegion = verified ? regionCode(raw.workRegion) : null;
        result.workRegionSource = verified ? 'item.locationCreated' : null;
        result.workRegionEvidence = verified ? { itemId, url: target.pageUrl } : null;
        result.workRegionLookupStatus = verified
          ? 'found'
          : ['missing', 'failed', 'not_requested'].includes(raw.workRegionLookupStatus)
            ? raw.workRegionLookupStatus
            : 'not_requested';
        if (!verified && LOOKUP_ERRORS.includes(raw.workRegionLookupError))
          result.workRegionLookupError = raw.workRegionLookupError;
      }
      return result;
    }
    // secUid stays private in MAIN and is used only to verify the request target.
    // It is never included in an emitted research envelope or sanitized URL.
    function profileIdentity(data, pageUrl) {
      const target = route(pageUrl);
      if (!target) return null;
      const candidates = [
        data?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user,
        data?.__DEFAULT_SCOPE__?.['webapp.video-detail']?.itemInfo?.itemStruct?.author,
        data?.userInfo?.user,
        data?.user,
        ...Object.values(data?.UserModule?.users || {}).slice(0, 1000),
      ];
      for (const raw of candidates) {
        const normalized = user(raw);
        if (!normalized || normalized.handle.toLowerCase() !== target.handle.toLowerCase())
          continue;
        const secUid = text(first(raw.secUid, raw.sec_uid), 256);
        return {
          id: normalized.id,
          uniqueId: normalized.handle,
          secUid: /^[\w=-]{1,256}$/.test(secUid) ? secUid : '',
          expected: count(
            first(
              data?.userInfo?.stats?.videoCount,
              data?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.stats?.videoCount,
            ),
          ),
        };
      }
      return null;
    }
    function endpoint(requestUrl, pageUrl) {
      try {
        const page = route(pageUrl),
          url = new URL(
            typeof requestUrl === 'string' ? requestUrl : requestUrl?.url || requestUrl?.href,
            page?.origin,
          );
        if (!page || url.origin !== page.origin || url.username || url.password) return null;
        const path = url.pathname.replace(/\/+$/, '') + '/';
        const kind = {
          '/api/post/item_list/': 'posts',
          '/api/user/list/': 'followers',
          '/api/comment/list/': 'comments',
          '/api/comment/list/reply/': 'replies',
          '/api/comment/reply/list/': 'replies',
        }[path];
        return kind ? { kind, path, params: url.searchParams } : null;
      } catch {
        return null;
      }
    }
    function matchesAuthor(raw, target, author) {
      const candidate = user(raw);
      if (!candidate) return false;
      if (author?.id && candidate.id && author.id !== candidate.id) return false;
      return candidate.handle
        ? candidate.handle.toLowerCase() === target.handle.toLowerCase()
        : !!author?.id && candidate.id === author.id;
    }
    function requestAuthor(params, target, author) {
      let verified = false;
      for (const key of ['user_id', 'userId', 'uid', 'author_id', 'authorId']) {
        if (!params.has(key)) continue;
        if (!author?.id || id(params.get(key)) !== author.id)
          return { verified: false, conflict: true };
        verified = true;
      }
      for (const key of ['secUid', 'sec_uid']) {
        if (!params.has(key)) continue;
        if (!author?.secUid || params.get(key) !== author.secUid)
          return { verified: false, conflict: true };
        verified = true;
      }
      for (const key of ['uniqueId', 'unique_id']) {
        if (!params.has(key)) continue;
        if (handle(params.get(key)).toLowerCase() !== target.handle.toLowerCase())
          return { verified: false, conflict: true };
        verified = true;
      }
      return { verified, conflict: false };
    }
    function pagination(raw, verifiedTarget, scope) {
      const value = first(raw?.hasMore, raw?.has_more);
      const hasMore =
        value === true || value === 1 || value === '1'
          ? true
          : value === false || value === 0 || value === '0'
            ? false
            : null;
      const rawCursor = first(raw?.cursor, raw?.maxCursor, raw?.max_cursor, raw?.offset);
      const cursor =
        typeof rawCursor === 'string' && /^[\w.-]{1,256}$/.test(rawCursor)
          ? rawCursor
          : Number.isSafeInteger(rawCursor) && rawCursor >= 0
            ? String(rawCursor)
            : null;
      const result = {
        hasMore,
        cursor,
        total: count(first(raw?.total, raw?.totalCount, raw?.total_count)),
        verifiedTarget,
        scope,
      };
      const statusCode = count(first(raw?.statusCode, raw?.status_code));
      if (statusCode !== null) result.statusCode = statusCode;
      const limited = first(raw?.isTruncated, raw?.is_truncated);
      if ([true, false, 1, 0, '1', '0'].includes(limited))
        result.isTruncated = limited === true || limited === 1 || limited === '1';
      if (result.isTruncated) result.truncated = true;
      // An error response's hasMore=false is not a successful end-of-list signal.
      if (statusCode) result.hasMore = null;
      return result;
    }
    function comment(raw, targetItemId, inheritedParentId = '') {
      if (!object(raw)) return null;
      const commentId = id(first(raw.cid, raw.id, raw.comment_id));
      const explicitItemId = id(first(raw.aweme_id, raw.item_id, raw.itemId));
      if (!commentId || (explicitItemId && explicitItemId !== targetItemId)) return null;
      const author = user(first(raw.user, raw.author));
      if (!author) return null;
      const parentId =
        id(
          first(raw.reply_id !== '0' ? raw.reply_id : null, raw.parent_comment_id, raw.parentId),
        ) || inheritedParentId;
      let createTime = count(first(raw.create_time, raw.createTime));
      if (createTime !== null && createTime > 1e12) createTime = Math.floor(createTime / 1000);
      if (createTime !== null && (createTime < 946684800 || createTime > 4102444800))
        createTime = null;
      return {
        id: commentId,
        itemId: targetItemId,
        parentId,
        text: text(first(raw.text, raw.comment_text), 4000),
        author,
        likes: count(first(raw.digg_count, raw.diggCount, raw.likes)),
        createTime,
        replyCount: count(first(raw.reply_comment_total, raw.replyCount, raw.reply_count)),
      };
    }
    function extract(
      data,
      {
        pageUrl,
        requestUrl = '',
        author = null,
        relation = '',
        parents = new Map(),
        hydration = false,
      } = {},
    ) {
      const target = route(pageUrl);
      if (!target || !object(data)) return null;
      if (hydration)
        return target.itemId
          ? hydrationComments(data, target, author)
          : hydrationPosts(data, target, author);
      const request = endpoint(requestUrl, pageUrl);
      if (!request) return null;
      const body = object(data.data) ? data.data : data;
      const status = first(data.status_code, data.statusCode, body.status_code, body.statusCode);
      const responseError =
        status !== undefined && status !== null && status !== 0 && status !== '0';
      if (responseError && count(status) === null) return null;
      const identity = requestAuthor(request.params, target, author);
      let verifiedTarget = false,
        users = [],
        comments = [],
        itemIds = [],
        parentId = '',
        truncated = false;
      if (request.kind === 'posts') {
        if (identity.conflict) return null;
        const posts = responseError ? [] : first(body.itemList, body.item_list, body.aweme_list);
        if (!Array.isArray(posts)) return null;
        const accepted = posts.filter((raw) => matchesAuthor(raw.author, target, author));
        verifiedTarget =
          identity.verified || (posts.length > 0 && accepted.length === posts.length);
        if (!verifiedTarget) return null;
        itemIds = accepted
          .slice(0, LIMITS.posts)
          .map((raw) => id(first(raw.id, raw.aweme_id, raw.itemId)))
          .filter(Boolean);
        truncated =
          accepted.length !== posts.length ||
          posts.length > LIMITS.posts ||
          itemIds.length !== accepted.length;
      } else if (request.kind === 'followers') {
        // user/list serves following and other lists too. The visible native
        // Followers dialog, plus the exact request subject, is required evidence.
        if (target.itemId || relation !== 'followers' || identity.conflict || !identity.verified)
          return null;
        const list = responseError ? [] : first(body.userList, body.user_list, body.users);
        if (!Array.isArray(list)) return null;
        users = list.slice(0, LIMITS.users).map(user).filter(Boolean);
        truncated = users.length !== list.length;
        verifiedTarget = true;
      } else {
        if (!target.itemId) return null;
        let requestItemId = '';
        for (const key of ['aweme_id', 'item_id', 'itemId']) {
          if (!request.params.has(key)) continue;
          const value = id(request.params.get(key));
          if (!value || value !== target.itemId) return null;
          requestItemId = value;
        }
        parentId = id(first(request.params.get('comment_id'), request.params.get('commentId')));
        if (
          request.kind === 'replies' &&
          (!parentId || (!requestItemId && parents.get(parentId) !== target.itemId))
        )
          return null;
        const list = responseError ? [] : first(body.comments, body.comment_list);
        if (!Array.isArray(list)) return null;
        const explicitMatches =
          list.length > 0 &&
          list.every((raw) => id(first(raw.aweme_id, raw.item_id, raw.itemId)) === target.itemId);
        verifiedTarget =
          !!requestItemId ||
          explicitMatches ||
          (request.kind === 'replies' && parents.get(parentId) === target.itemId);
        if (!verifiedTarget) return null;
        comments = list
          .slice(0, LIMITS.comments)
          .map((raw) => comment(raw, target.itemId, parentId))
          .filter(Boolean);
        truncated = comments.length !== list.length;
        for (const raw of list.slice(0, LIMITS.comments)) {
          const top = comment(raw, target.itemId, parentId);
          if (!top) continue;
          for (const nested of (Array.isArray(raw.reply_comment) ? raw.reply_comment : []).slice(
            0,
            100,
          )) {
            const reply = comment(nested, target.itemId, top.id);
            if (reply) comments.push(reply);
          }
        }
        users = comments.map((value) => value.author);
        truncated ||= comments.length > LIMITS.comments;
      }
      const envelope = {
        channel: CHANNEL,
        pageUrl: target.pageUrl,
        requestUrl: request.path,
        kind: request.kind,
        target: { handle: target.handle, authorId: author?.id || '', itemId: target.itemId },
        users: [
          ...new Map(
            users.map((value) => [value.id || value.handle.toLowerCase(), value]),
          ).values(),
        ],
        comments: [
          ...new Map(comments.slice(0, LIMITS.comments).map((value) => [value.id, value])).values(),
        ],
        itemIds,
        pagination: pagination(
          { ...body, ...(status !== undefined ? { statusCode: status } : {}) },
          verifiedTarget,
          request.kind,
        ),
        observedAt: new Date().toISOString(),
      };
      if (target.itemId) envelope.requestUrl += `?item_id=${target.itemId}`;
      else if (author?.id) envelope.requestUrl += `?author_id=${author.id}`;
      if (parentId) {
        envelope.pagination.parentId = parentId;
        envelope.requestUrl += `&comment_id=${parentId}`;
      }
      if (truncated) envelope.pagination.truncated = true;
      return envelope;
    }
    function hydrationPosts(data, target, author) {
      const posts = data?.__DEFAULT_SCOPE__?.['webapp.user-post'];
      if (!object(posts) || !Array.isArray(first(posts.itemList, posts.item_list))) return null;
      // Only the explicit creator-post hydration scope is eligible; ItemModule
      // can contain Liked/recommended records and cannot establish list coverage.
      const identity = profileIdentity(data, target.pageUrl);
      if (!identity) return null;
      const result = extract(posts, {
        pageUrl: target.pageUrl,
        requestUrl: `/api/post/item_list/?uniqueId=${encodeURIComponent(target.handle)}`,
        author: identity,
      });
      if (result) result.requestUrl = 'hydration:webapp.user-post';
      return result;
    }
    function hydrationComments(data, target, author) {
      if (!target.itemId) return null;
      const candidates = [
        data?.__DEFAULT_SCOPE__?.['webapp.video-detail'],
        data?.__DEFAULT_SCOPE__?.['webapp.comment'],
        data?.__DEFAULT_SCOPE__?.['webapp.comment-list'],
        data,
      ];
      for (const candidate of candidates) {
        if (!object(candidate)) continue;
        const item = first(candidate.itemInfo?.itemStruct, candidate.itemStruct);
        const declaredItemId = id(
          first(candidate.itemId, candidate.item_id, candidate.aweme_id, item?.id),
        );
        const list = first(
          candidate.comments,
          candidate.commentList?.comments,
          candidate.commentList,
        );
        if (!Array.isArray(list)) continue;
        if (declaredItemId && declaredItemId !== target.itemId) continue;
        if (item?.author && !matchesAuthor(item.author, target, author)) continue;
        if (
          !declaredItemId &&
          !list.every((raw) => id(first(raw.aweme_id, raw.item_id, raw.itemId)) === target.itemId)
        )
          continue;
        // Hydration embeds a sample. Its hasMore is not evidence that the native
        // paginated comment list (including replies) has been exhausted.
        const result = extract(
          { comments: list },
          {
            pageUrl: target.pageUrl,
            requestUrl: `/api/comment/list/?item_id=${target.itemId}`,
            author,
          },
        );
        if (result) {
          result.requestUrl = 'hydration';
          result.pagination.hasMore = null;
          result.pagination.scope = 'hydration-comments';
          return result;
        }
      }
      return null;
    }
    function parse(json, options) {
      if (typeof json !== 'string' || json.length > LIMITS.bytes) return null;
      try {
        return extract(JSON.parse(json), options);
      } catch {
        return null;
      }
    }
    function profileRegion(html, expectedHandle, expectedId = '') {
      const expected = handle(expectedHandle).toLowerCase();
      if (!expected || typeof html !== 'string' || html.length > LIMITS.bytes) return null;
      for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        if (
          !/\bid\s*=\s*["'](?:__UNIVERSAL_DATA_FOR_REHYDRATION__|SIGI_STATE|__NEXT_DATA__)["']/i.test(
            match[1],
          )
        )
          continue;
        try {
          const data = JSON.parse(match[2]);
          const candidates = [
            data?.__DEFAULT_SCOPE__?.['webapp.user-detail']?.userInfo?.user,
            data?.userInfo?.user,
            ...Object.values(data?.UserModule?.users || {}).slice(0, 1000),
          ];
          for (const candidate of candidates) {
            const normalized = user(candidate);
            if (
              normalized?.handle.toLowerCase() === expected &&
              (!expectedId || normalized.id === expectedId) &&
              normalized.region
            )
              return { region: normalized.region, regionSource: normalized.regionSource };
          }
        } catch {
          /* A malformed script is not user region evidence. */
        }
      }
      return null;
    }
    const LOOKUP_ERRORS = Object.freeze([
      '缺少可核验的用户账号或 ID',
      '公开主页暂时无法读取',
      '公开主页未返回账号资料',
      '公开主页身份与评论用户不匹配',
      '账号作品未公开或主页受限',
      '账号没有公开作品',
      '公开作品列表暂时无法读取',
      '公开作品列表未返回可核验资料',
      '公开作品列表身份不匹配',
      '公开作品列表没有可用作品',
      '作品详情暂时无法读取',
      '作品详情身份不匹配',
      '已核验作品未提供发布地区',
    ]);
    function htmlData(html, scriptId) {
      if (typeof html !== 'string' || html.length > LIMITS.bytes) return [];
      const result = [];
      for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
        const name = /\bid\s*=\s*["']([^"']+)["']/i.exec(match[1])?.[1];
        if (name !== scriptId) continue;
        try {
          const value = JSON.parse(match[2]);
          if (object(value)) result.push(value);
        } catch {
          /* Only structured public hydration is evidence. */
        }
      }
      return result;
    }
    function samePublicUser(raw, expected) {
      const value = user(raw);
      return (
        !!value &&
        !!expected.id &&
        value.id === expected.id &&
        value.handle.toLowerCase() === expected.handle.toLowerCase()
      );
    }
    function publicProfile(html, expected) {
      for (const data of htmlData(html, '__UNIVERSAL_DATA_FOR_REHYDRATION__')) {
        const scope = data.__DEFAULT_SCOPE__,
          info = scope?.['webapp.user-detail'],
          raw = info?.userInfo?.user;
        if (!object(raw)) continue;
        if (!samePublicUser(raw, expected)) return { error: LOOKUP_ERRORS[3], status: 'failed' };
        const profile = user(raw),
          statusCode = count(first(info.statusCode, info.status_code));
        const blocked = raw.privateAccount === true || (statusCode !== null && statusCode !== 0);
        const videoCount = count(info.userInfo?.stats?.videoCount);
        const posts = first(
          scope?.['webapp.user-post']?.itemList,
          scope?.['webapp.user-post']?.item_list,
        );
        const items = (Array.isArray(posts) ? posts : [])
          .filter((post) => samePublicUser(post.author, expected) && post.privateItem !== true)
          .slice(0, 10)
          .map((post) => ({ id: id(post.id), raw: post }))
          .filter((post) => post.id);
        return { profile, blocked, videoCount, items };
      }
      return { error: LOOKUP_ERRORS[2], status: 'failed' };
    }
    function publicEmbedPosts(html, expected) {
      for (const data of htmlData(html, '__FRONTITY_CONNECT_STATE__')) {
        const entries = Object.entries(data.source?.data || {}).slice(0, 100);
        for (const [key, value] of entries) {
          if (key.replace(/\/$/, '').toLowerCase() !== `/embed/@${expected.handle.toLowerCase()}`)
            continue;
          if (!samePublicUser(value?.userInfo, expected))
            return { error: LOOKUP_ERRORS[8], status: 'failed' };
          if (
            value.isError ||
            value.userInfo.privateAccount === true ||
            (value.userInfo.code !== undefined && Number(value.userInfo.code) !== 200) ||
            Number(value.userInfo.customErrorCode || 0)
          )
            return { error: LOOKUP_ERRORS[4], status: 'missing' };
          const list = Array.isArray(value.videoList) ? value.videoList : [];
          const items = list
            .slice(0, 10)
            .filter(
              (post) =>
                post.privateItem !== true &&
                handle(post.authorUniqueId).toLowerCase() === expected.handle.toLowerCase(),
            )
            .map((post) => ({ id: id(post.id) }))
            .filter((post) => post.id);
          return { items };
        }
      }
      return { error: LOOKUP_ERRORS[7], status: 'failed' };
    }
    function workReference(raw, expected, itemId) {
      if (!raw || id(raw.id) !== itemId || !samePublicUser(raw.author, expected)) return null;
      const code = regionCode(raw.locationCreated);
      return code
        ? {
            workRegion: code,
            workRegionSource: 'item.locationCreated',
            workRegionEvidence: {
              itemId,
              url: `https://www.tiktok.com/@${expected.handle}/video/${itemId}`,
            },
            workRegionLookupStatus: 'found',
          }
        : null;
    }
    // Public creator embeds supply recent visible post IDs when normal profile
    // HTML omits posts. No private endpoints, signatures, cookies or secUid calls.
    async function lookupUserRegion(raw, { readHtml, detail } = {}) {
      const expected = user(raw);
      const finish = (value = {}, status = 'missing', error = '') =>
        user({
          ...expected,
          workRegion: null,
          workRegionSource: null,
          workRegionEvidence: null,
          workRegionLookupStatus: status,
          ...(error ? { workRegionLookupError: error } : {}),
          ...value,
        });
      if (!expected?.id || !expected.handle) return finish({}, 'not_requested', LOOKUP_ERRORS[0]);
      if (typeof readHtml !== 'function' || typeof detail !== 'function')
        throw Error('readHtml and detail are required');
      let html;
      try {
        html = await readHtml(`https://www.tiktok.com/@${expected.handle}`);
      } catch {
        return finish({}, 'failed', LOOKUP_ERRORS[1]);
      }
      const profile = publicProfile(html, expected);
      if (profile.error) return finish({}, profile.status, profile.error);
      if (profile.profile.region) {
        expected.region = profile.profile.region;
        expected.regionSource = profile.profile.regionSource;
      }
      if (profile.blocked) return finish({}, 'missing', LOOKUP_ERRORS[4]);
      if (profile.videoCount === 0) return finish({}, 'missing', LOOKUP_ERRORS[5]);
      let items = profile.items;
      for (const item of items) {
        const found = workReference(item.raw, expected, item.id);
        if (found) return finish(found);
      }
      if (!items.length) {
        try {
          html = await readHtml(`https://www.tiktok.com/embed/@${expected.handle}`);
        } catch {
          return finish({}, 'failed', LOOKUP_ERRORS[6]);
        }
        const embedded = publicEmbedPosts(html, expected);
        if (embedded.error) return finish({}, embedded.status, embedded.error);
        items = embedded.items;
      }
      if (!items.length) return finish({}, 'missing', LOOKUP_ERRORS[9]);
      let failed = false,
        mismatched = false;
      for (const item of [...new Map(items.map((value) => [value.id, value])).values()].slice(
        0,
        2,
      )) {
        let candidate;
        try {
          html = await readHtml(`https://www.tiktok.com/@${expected.handle}/video/${item.id}`);
          candidate = detail(html, { id: item.id, handle: expected.handle });
        } catch {
          failed = true;
          continue;
        }
        if (
          !candidate ||
          !samePublicUser(candidate.author, expected) ||
          id(candidate.id) !== item.id
        ) {
          mismatched = true;
          continue;
        }
        const found = workReference(candidate, expected, item.id);
        if (found) return finish(found);
      }
      return finish(
        {},
        failed || mismatched ? 'failed' : 'missing',
        failed ? LOOKUP_ERRORS[10] : mismatched ? LOOKUP_ERRORS[11] : LOOKUP_ERRORS[12],
      );
    }
    return {
      CHANNEL,
      LIMITS,
      id,
      user,
      route,
      endpoint,
      profileIdentity,
      pagination,
      comment,
      extract,
      parse,
      profileRegion,
      publicProfile,
      publicEmbedPosts,
      lookupUserRegion,
    };
  },
);

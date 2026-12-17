const DEFAULT_PRIMARY_BACKEND_HOST = 'inland-marylin-hocnhanhtn-c3471a95.koyeb.app';
const BACKEND_HOST = DEFAULT_PRIMARY_BACKEND_HOST;
const EDGE_CACHE_VERSION = 'v1';
const BOT_UA_REGEX = /facebookexternalhit|facebot|zalo|zalobot|telegrambot|twitterbot|discordbot|linkedinbot|slackbot|whatsapp|skypeuripreview|googlebot|bingbot|duckduckbot|yandex|baiduspider|applebot|pinterest|embedly|quora|outbrain|vkshare|w3c_validator|crawler|spider|preview/i;
const RETRYABLE_STATUSES = new Set([502, 503, 504, 520, 522, 524]);

function normalizeBackendHost(raw) {
  if (!raw || typeof raw !== 'string') return '';
  return raw.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
}

function resolveBackendHosts(env) {
  const primaryHost = normalizeBackendHost(env && env.PRIMARY_BACKEND_HOST) || DEFAULT_PRIMARY_BACKEND_HOST;
  const backupHost = normalizeBackendHost(env && env.BACKUP_BACKEND_HOST);
  return {
    primaryHost,
    backupHost: backupHost && backupHost !== primaryHost ? backupHost : ''
  };
}

function isStatefulTaskRoute(pathname) {
  return (
    pathname === '/api/upload' ||
    pathname === '/api/generate_quiz_ai' ||
    pathname.startsWith('/api/task_status/')
  );
}

function withBackendOriginHeader(res, originLabel) {
  if (!originLabel) return res;
  const headers = new Headers(res.headers);
  headers.set('X-Backend-Origin', originLabel);
  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers
  });
}

function isSocialOrSearchBot(request) {
  return BOT_UA_REGEX.test(request.headers.get('user-agent') || '');
}

function safeWaitUntil(context, promise) {
  const p = Promise.resolve(promise).catch(() => {});
  if (context && typeof context.waitUntil === 'function') {
    context.waitUntil(p);
  }
  return p;
}

function getEdgeCache() {
  return (typeof caches !== 'undefined' && caches && caches.default) ? caches.default : null;
}

function buildCanonicalCacheKey(origin, cachePath) {
  return new Request(`${origin}/__edge_cache/${EDGE_CACHE_VERSION}${cachePath}`, { method: 'GET' });
}

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function fetchWithRetry(targetUrl, init = {}, options = {}) {
  const timeoutMs = options.timeoutMs !== undefined ? options.timeoutMs : 15000;
  const retries = options.retries !== undefined ? options.retries : 0;
  const retryDelayBaseMs = options.retryDelayBaseMs !== undefined ? options.retryDelayBaseMs : 250;

  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller && timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const reqInit = Object.assign({}, init);
      if (controller && !reqInit.signal) {
        reqInit.signal = controller.signal;
      }
      const res = await fetch(targetUrl, reqInit);
      if (timer) clearTimeout(timer);

      if (RETRYABLE_STATUSES.has(res.status) && attempt < retries) {
        try {
          if (res.body && typeof res.body.cancel === 'function') {
            await res.body.cancel();
          }
        } catch (e) {}
        const delay = retryDelayBaseMs * (attempt + 1) + Math.floor(Math.random() * 150);
        await sleepMs(delay);
        continue;
      }
      return res;
    } catch (err) {
      if (timer) clearTimeout(timer);
      lastError = err;
      if (attempt < retries) {
        const delay = retryDelayBaseMs * (attempt + 1) + Math.floor(Math.random() * 150);
        await sleepMs(delay);
        continue;
      }
      throw lastError;
    }
  }
  throw lastError || new Error('Fetch failed');
}

async function purgeQuizEdgeCaches(cache, origin, quizId) {
  if (!cache || !quizId) return;
  const cleanId = String(quizId).trim();
  if (!cleanId) return;
  const encodedId = encodeURIComponent(cleanId);
  const quizKey = buildCanonicalCacheKey(origin, `/api/get_quiz/${encodedId}`);
  const lbKey = buildCanonicalCacheKey(origin, `/api/leaderboard/${encodedId}`);
  await Promise.allSettled([cache.delete(quizKey), cache.delete(lbKey)]);
}

function buildEdgeJsonResponse(sourceRes, cacheStatus, cacheControl, originLabel = '') {
  const headers = new Headers(sourceRes.headers);
  headers.delete('Set-Cookie');
  headers.set('Cache-Control', cacheControl);
  headers.set('X-Edge-Cache', cacheStatus);
  if (originLabel) {
    headers.set('X-Backend-Origin', originLabel);
  }
  return new Response(sourceRes.body, {
    status: sourceRes.status,
    statusText: sourceRes.statusText,
    headers
  });
}

async function fetchWithFailover(pathAndQuery, initBuilder, hosts, options = {}) {
  const activeHosts = hosts || { primaryHost: DEFAULT_PRIMARY_BACKEND_HOST, backupHost: '' };
  const hasBackup = Boolean(activeHosts.backupHost);
  const allowFailover = options.allowFailover !== false && hasBackup;
  const primaryTimeoutMs = hasBackup
    ? (options.primaryTimeoutMs !== undefined ? options.primaryTimeoutMs : 10000)
    : (options.soloTimeoutMs !== undefined ? options.soloTimeoutMs : 15000);
  const primaryRetries = hasBackup
    ? (options.primaryRetries !== undefined ? options.primaryRetries : 1)
    : (options.soloRetries !== undefined ? options.soloRetries : 2);
  const backupTimeoutMs = options.backupTimeoutMs !== undefined ? options.backupTimeoutMs : 20000;
  const backupRetries = options.backupRetries !== undefined ? options.backupRetries : 1;

  const primaryUrl = `https://${activeHosts.primaryHost}${pathAndQuery}`;
  let primaryErr = null;
  try {
    const primaryRes = await fetchWithRetry(
      primaryUrl,
      initBuilder(activeHosts.primaryHost),
      { retries: primaryRetries, timeoutMs: primaryTimeoutMs }
    );
    if (!RETRYABLE_STATUSES.has(primaryRes.status) || !allowFailover) {
      return { response: primaryRes, originLabel: 'primary' };
    }
    try {
      if (primaryRes.body && typeof primaryRes.body.cancel === 'function') {
        await primaryRes.body.cancel();
      }
    } catch (e) {}
  } catch (err) {
    primaryErr = err;
    if (!allowFailover) {
      throw err;
    }
  }

  const backupUrl = `https://${activeHosts.backupHost}${pathAndQuery}`;
  try {
    const backupRes = await fetchWithRetry(
      backupUrl,
      initBuilder(activeHosts.backupHost),
      { retries: backupRetries, timeoutMs: backupTimeoutMs }
    );
    return { response: backupRes, originLabel: 'backup' };
  } catch (backupErr) {
    throw primaryErr || backupErr;
  }
}

async function cacheEdgeResponse(cache, context, cacheKey, backendRes, maxAgeSeconds) {
  if (!cache || !backendRes) return;
  try {
    const cacheHeaders = new Headers(backendRes.headers);
    cacheHeaders.delete('Set-Cookie');
    cacheHeaders.set('Cache-Control', `public, max-age=${maxAgeSeconds}`);
    cacheHeaders.set('X-Edge-Cached-At', String(Date.now()));
    const cacheableRes = new Response(backendRes.clone().body, {
      status: backendRes.status,
      statusText: backendRes.statusText,
      headers: cacheHeaders
    });
    safeWaitUntil(context, cache.put(cacheKey, cacheableRes));
  } catch (e) {}
}

async function fetchQuizMetaForBot(quizId, origin, cache, context, hosts) {
  const encodedId = encodeURIComponent(String(quizId).trim());
  const cacheKey = buildCanonicalCacheKey(origin, `/api/get_quiz/${encodedId}`);
  if (cache) {
    try {
      const cachedRes = await cache.match(cacheKey);
      if (cachedRes && cachedRes.ok) {
        return await cachedRes.json();
      }
    } catch (e) {}
  }

  try {
    const { response: backendRes } = await fetchWithFailover(
      `/api/get_quiz/${encodedId}`,
      () => ({ method: 'GET', headers: { 'User-Agent': 'Cloudflare-Pages-Edge/1.0' } }),
      hosts,
      { soloTimeoutMs: 1800, primaryTimeoutMs: 1600, backupTimeoutMs: 1800, soloRetries: 0, primaryRetries: 0, backupRetries: 0 }
    );
    if (backendRes.ok) {
      const contentType = backendRes.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        await cacheEdgeResponse(cache, context, cacheKey, backendRes, 60);
      }
      return await backendRes.json();
    }
  } catch (e) {}
  return null;
}

function buildApiProxyHeaders(request) {
  const headers = new Headers(request.headers);
  headers.delete('host');
  headers.set('X-Forwarded-Host', new URL(request.url).host);
  return headers;
}

function buildBackendErrorResponse(detail = 'Máy chủ đang bận, vui lòng thử lại sau giây lát.') {
  return new Response(
    JSON.stringify({ status: 'error', detail }),
    {
      status: 503,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Edge-Cache': 'ERROR'
      }
    }
  );
}

async function handleApiProxy(request, url, context) {
  const edgeCache = getEdgeCache();
  const hosts = resolveBackendHosts(context && context.env);
  const pathAndQuery = `${url.pathname}${url.search}`;
  const method = (request.method || 'GET').toUpperCase();

  // a) GET /api/get_quiz/:quizId (chỉ cache khi KHÔNG có teacher_token)
  const quizGetMatch = url.pathname.match(/^\/api\/get_quiz\/([^\/?#]+)$/);
  if (method === 'GET' && quizGetMatch) {
    const teacherToken = (url.searchParams.get('teacher_token') || '').trim();
    if (teacherToken) {
      try {
        const { response: bypassRes, originLabel } = await fetchWithFailover(
          pathAndQuery,
          () => ({ method: 'GET', headers: buildApiProxyHeaders(request) }),
          hosts,
          { soloRetries: 1, soloTimeoutMs: 20000, primaryRetries: 0, primaryTimeoutMs: 10000, backupRetries: 1, backupTimeoutMs: 20000 }
        );
        const headers = new Headers(bypassRes.headers);
        headers.set('X-Edge-Cache', 'BYPASS');
        headers.set('X-Backend-Origin', originLabel);
        return new Response(bypassRes.body, {
          status: bypassRes.status,
          statusText: bypassRes.statusText,
          headers
        });
      } catch (err) {
        return buildBackendErrorResponse();
      }
    }

    const quizId = decodeURIComponent(quizGetMatch[1]).trim();
    const encodedId = encodeURIComponent(quizId);
    const cacheKey = buildCanonicalCacheKey(url.origin, `/api/get_quiz/${encodedId}`);

    if (edgeCache) {
      try {
        const cachedRes = await edgeCache.match(cacheKey);
        if (cachedRes) {
          return buildEdgeJsonResponse(cachedRes, 'HIT', 'no-cache');
        }
      } catch (e) {}
    }

    try {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        `/api/get_quiz/${encodedId}`,
        () => ({ method: 'GET', headers: buildApiProxyHeaders(request) }),
        hosts,
        { soloRetries: 2, soloTimeoutMs: 15000, primaryRetries: 1, primaryTimeoutMs: 9000, backupRetries: 1, backupTimeoutMs: 15000 }
      );
      const contentType = backendRes.headers.get('content-type') || '';
      if (backendRes.ok && contentType.includes('application/json')) {
        await cacheEdgeResponse(edgeCache, context, cacheKey, backendRes, 45);
      }
      return buildEdgeJsonResponse(backendRes, 'MISS', 'no-cache', originLabel);
    } catch (err) {
      return buildBackendErrorResponse();
    }
  }

  // b) GET /api/leaderboard/:quizId và /api/student/leaderboard/:quizId
  const lbMatch = url.pathname.match(/^\/api\/(?:student\/)?leaderboard\/([^\/?#]+)$/);
  if (method === 'GET' && lbMatch) {
    const quizId = decodeURIComponent(lbMatch[1]).trim();
    const encodedId = encodeURIComponent(quizId);
    const cacheKey = buildCanonicalCacheKey(url.origin, `/api/leaderboard/${encodedId}`);

    if (edgeCache) {
      try {
        const cachedRes = await edgeCache.match(cacheKey);
        if (cachedRes) {
          return buildEdgeJsonResponse(cachedRes, 'HIT', 'no-cache');
        }
      } catch (e) {}
    }

    try {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({ method: 'GET', headers: buildApiProxyHeaders(request) }),
        hosts,
        { soloRetries: 2, soloTimeoutMs: 12000, primaryRetries: 1, primaryTimeoutMs: 8000, backupRetries: 1, backupTimeoutMs: 12000 }
      );
      const contentType = backendRes.headers.get('content-type') || '';
      if (backendRes.ok && contentType.includes('application/json')) {
        await cacheEdgeResponse(edgeCache, context, cacheKey, backendRes, 30);
      }
      return buildEdgeJsonResponse(backendRes, 'MISS', 'no-cache', originLabel);
    } catch (err) {
      return buildBackendErrorResponse();
    }
  }

  // c) GET /api/health
  if (method === 'GET' && url.pathname === '/api/health') {
    const cacheKey = buildCanonicalCacheKey(url.origin, '/api/health');
    if (edgeCache) {
      try {
        const cachedRes = await edgeCache.match(cacheKey);
        if (cachedRes) {
          return buildEdgeJsonResponse(cachedRes, 'HIT', 'public, max-age=60');
        }
      } catch (e) {}
    }

    try {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({ method: 'GET', headers: buildApiProxyHeaders(request) }),
        hosts,
        { soloRetries: 1, soloTimeoutMs: 10000, primaryRetries: 0, primaryTimeoutMs: 6000, backupRetries: 1, backupTimeoutMs: 10000 }
      );
      if (backendRes.ok) {
        await cacheEdgeResponse(edgeCache, context, cacheKey, backendRes, 60);
      }
      return buildEdgeJsonResponse(backendRes, 'MISS', 'public, max-age=60', originLabel);
    } catch (err) {
      return buildBackendErrorResponse('Backend unreachable');
    }
  }

  // d) GET /api/images/*
  if (method === 'GET' && url.pathname.startsWith('/api/images/')) {
    const cacheKey = buildCanonicalCacheKey(url.origin, url.pathname);
    if (edgeCache) {
      try {
        const cachedRes = await edgeCache.match(cacheKey);
        if (cachedRes) {
          return buildEdgeJsonResponse(cachedRes, 'HIT', 'public, max-age=86400, immutable');
        }
      } catch (e) {}
    }

    try {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({ method: 'GET', headers: buildApiProxyHeaders(request) }),
        hosts,
        { soloRetries: 2, soloTimeoutMs: 15000, primaryRetries: 1, primaryTimeoutMs: 10000, backupRetries: 1, backupTimeoutMs: 15000 }
      );
      if (backendRes.ok) {
        await cacheEdgeResponse(edgeCache, context, cacheKey, backendRes, 86400);
      }
      return buildEdgeJsonResponse(
        backendRes,
        'MISS',
        backendRes.ok ? 'public, max-age=86400, immutable' : 'no-store',
        originLabel
      );
    } catch (err) {
      return buildBackendErrorResponse();
    }
  }

  // e) Tự động xóa cache Edge khi giáo viên cập nhật/khóa/xóa đề thi
  const isQuizMutationRoute =
    method === 'POST' &&
    (url.pathname === '/api/save_quiz' ||
      url.pathname === '/api/teacher/toggle_publish' ||
      url.pathname === '/api/teacher/quiz_action');

  if (isQuizMutationRoute) {
    let reqQuizId = '';
    let bodyBuffer = null;
    try {
      bodyBuffer = await request.arrayBuffer();
      const bodyText = new TextDecoder().decode(bodyBuffer);
      const reqBody = bodyText ? JSON.parse(bodyText) : null;
      if (reqBody && (reqBody.quiz_id || reqBody.id)) {
        reqQuizId = String(reqBody.quiz_id || reqBody.id).trim();
      }
    } catch (e) {}

    try {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({
          method,
          headers: buildApiProxyHeaders(request),
          body: bodyBuffer !== null ? bodyBuffer.slice(0) : request.body
        }),
        hosts,
        { soloRetries: 0, soloTimeoutMs: 25000, primaryRetries: 0, primaryTimeoutMs: 12000, backupRetries: 0, backupTimeoutMs: 25000 }
      );
      if (backendRes.ok && edgeCache) {
        let targetPurgeId = reqQuizId;
        if (!targetPurgeId) {
          try {
            const resBody = await backendRes.clone().json();
            if (resBody && (resBody.quiz_id || resBody.id)) {
              targetPurgeId = String(resBody.quiz_id || resBody.id).trim();
            }
          } catch (e) {}
        }
        if (targetPurgeId) {
          safeWaitUntil(context, purgeQuizEdgeCaches(edgeCache, url.origin, targetPurgeId));
        }
      }
      return withBackendOriginHeader(backendRes, originLabel);
    } catch (err) {
      return buildBackendErrorResponse();
    }
  }

  // f) Các API khác
  const statefulRoute = isStatefulTaskRoute(url.pathname);
  try {
    if (method === 'GET' || method === 'HEAD') {
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({ method, headers: buildApiProxyHeaders(request) }),
        hosts,
        {
          allowFailover: !statefulRoute,
          soloRetries: 1,
          soloTimeoutMs: 25000,
          primaryRetries: statefulRoute ? 1 : 0,
          primaryTimeoutMs: statefulRoute ? 25000 : 10000,
          backupRetries: 1,
          backupTimeoutMs: 25000
        }
      );
      return withBackendOriginHeader(backendRes, originLabel);
    }

    const reqContentType = (request.headers.get('content-type') || '').toLowerCase();
    const canBufferJsonBody =
      !statefulRoute &&
      Boolean(hosts.backupHost) &&
      reqContentType.includes('application/json');

    if (canBufferJsonBody) {
      const bodyBuffer = await request.arrayBuffer();
      const { response: backendRes, originLabel } = await fetchWithFailover(
        pathAndQuery,
        () => ({
          method,
          headers: buildApiProxyHeaders(request),
          body: bodyBuffer.slice(0)
        }),
        hosts,
        {
          allowFailover: true,
          primaryRetries: 0,
          primaryTimeoutMs: 12000,
          backupRetries: 0,
          backupTimeoutMs: 25000
        }
      );
      return withBackendOriginHeader(backendRes, originLabel);
    }

    const primaryUrl = `https://${hosts.primaryHost}${pathAndQuery}`;
    const directRes = await fetch(new Request(primaryUrl, request));
    return withBackendOriginHeader(directRes, 'primary');
  } catch (err) {
    return buildBackendErrorResponse();
  }
}

export async function onRequest(context) {
  const { request, next } = context;
  const url = new URL(request.url);
  const edgeCache = getEdgeCache();

  // Chuyển tiếp (Reverse Proxy) tất cả API request về backend Koyeb + Edge Cache
  if (url.pathname.startsWith('/api/')) {
    return handleApiProxy(request, url, context);
  }

  // Chuyển tiếp các trang động độc lập (publish, editor, export) về file HTML tương ứng
  if (url.pathname === '/publish' || url.pathname.startsWith('/publish/') || url.pathname === '/publish.html') {
    const rewriteUrl = new URL(request.url);
    rewriteUrl.pathname = '/publish.html';
    return context.env && context.env.ASSETS ? context.env.ASSETS.fetch(new Request(rewriteUrl.toString(), request)) : next(new Request(rewriteUrl.toString(), request));
  }
  if (url.pathname === '/editor' || url.pathname.startsWith('/editor/') || url.pathname === '/editor.html') {
    const rewriteUrl = new URL(request.url);
    rewriteUrl.pathname = '/editor.html';
    return context.env && context.env.ASSETS ? context.env.ASSETS.fetch(new Request(rewriteUrl.toString(), request)) : next(new Request(rewriteUrl.toString(), request));
  }
  if (url.pathname === '/export' || url.pathname.startsWith('/export/') || url.pathname === '/export.html') {
    const rewriteUrl = new URL(request.url);
    rewriteUrl.pathname = '/export.html';
    return context.env && context.env.ASSETS ? context.env.ASSETS.fetch(new Request(rewriteUrl.toString(), request)) : next(new Request(rewriteUrl.toString(), request));
  }

  const quizId = url.searchParams.get('id') || url.searchParams.get('quiz_id');

  let targetQuizId = quizId;
  if (!targetQuizId) {
    const match = url.pathname.match(/^\/(quiz|thi|xep-hang)\/([^\/?#]+)/i);
    if (match) targetQuizId = decodeURIComponent(match[2]).replace(/\.html$/i, '').trim();
  }

  // Bỏ qua các tệp tĩnh (CSS, JS, hình ảnh, font chữ, ads.txt, robots.txt, sitemap.xml)
  if (url.pathname.match(/\.(css|js|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|map|txt|xml|webmanifest|webp|json)$/i) || url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml') {
    return next();
  }

  const response = await next();
  const contentType = response.headers.get('content-type') || '';
  if (!response.ok || !contentType.includes('text/html')) {
    return response;
  }

  const origin = url.origin;
  const absoluteOgImage = `${origin}/unnamed.jpg`;
  const isBot = isSocialOrSearchBot(request);

  if (!targetQuizId || !isBot) {
    return new HTMLRewriter()
      .on('meta[property="og:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[property="og:image:secure_url"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[name="twitter:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', url.href); } })
      .transform(response);
  }

  const quizData = await fetchQuizMetaForBot(targetQuizId, origin, edgeCache, context, resolveBackendHosts(context && context.env));
  if (quizData && quizData.status === 'success' && quizData.title) {
    const rawTitle = quizData.title.trim();
    const pageTitle = `${rawTitle} - HocNhanhTN`;
    const qCount = Array.isArray(quizData.data) ? quizData.data.length : 0;
    const timeLimit = quizData.time_limit || 0;

    let desc = `Đề thi: ${rawTitle}`;
    if (qCount > 0) desc += ` • ${qCount} câu hỏi`;
    if (timeLimit > 0) desc += ` • ${timeLimit} phút làm bài`;
    desc += `. Hệ thống học nhanh trắc nghiệm chuẩn GDPT 2018 trên HocNhanhTN.`;

    return new HTMLRewriter()
      .on('title', { element(el) { el.setInnerContent(pageTitle); } })
      .on('meta[property="og:title"]', { element(el) { el.setAttribute('content', rawTitle); } })
      .on('meta[name="twitter:title"]', { element(el) { el.setAttribute('content', rawTitle); } })
      .on('meta[name="description"]', { element(el) { el.setAttribute('content', desc); } })
      .on('meta[property="og:description"]', { element(el) { el.setAttribute('content', desc); } })
      .on('meta[name="twitter:description"]', { element(el) { el.setAttribute('content', desc); } })
      .on('meta[property="og:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[property="og:image:secure_url"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[name="twitter:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
      .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', url.href); } })
      .transform(response);
  }

  return new HTMLRewriter()
    .on('meta[property="og:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
    .on('meta[property="og:image:secure_url"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
    .on('meta[name="twitter:image"]', { element(el) { el.setAttribute('content', absoluteOgImage); } })
    .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', url.href); } })
    .transform(response);
}

const DEFAULT_PRIMARY_BACKEND_HOST = 'hocnhanhtn-backup.onrender.com';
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

function safeWaitUntil(ctx, promise) {
  const p = Promise.resolve(promise).catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(p);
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

async function cacheEdgeResponse(cache, ctx, cacheKey, backendRes, maxAgeSeconds) {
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
    safeWaitUntil(ctx, cache.put(cacheKey, cacheableRes));
  } catch (e) {}
}

async function fetchQuizMetaForBot(quizId, origin, cache, ctx, hosts) {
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
        await cacheEdgeResponse(cache, ctx, cacheKey, backendRes, 60);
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

async function handleApiProxy(request, url, env, ctx) {
  const edgeCache = getEdgeCache();
  const hosts = resolveBackendHosts(env);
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
        await cacheEdgeResponse(edgeCache, ctx, cacheKey, backendRes, 45);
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
        await cacheEdgeResponse(edgeCache, ctx, cacheKey, backendRes, 30);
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
        await cacheEdgeResponse(edgeCache, ctx, cacheKey, backendRes, 60);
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
        await cacheEdgeResponse(edgeCache, ctx, cacheKey, backendRes, 86400);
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
          safeWaitUntil(ctx, purgeQuizEdgeCaches(edgeCache, url.origin, targetPurgeId));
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

function applyHtmlRewriterWithFallback(response, titleText, ogTitleText, ogImage, pageUrl) {
  let rewriter = new HTMLRewriter();
  if (titleText) {
    rewriter = rewriter.on('title', { element(el) { el.setInnerContent(titleText); } });
  }
  if (ogTitleText) {
    rewriter = rewriter
      .on('meta[property="og:title"]', { element(el) { el.setAttribute('content', ogTitleText); } })
      .on('meta[name="twitter:title"]', { element(el) { el.setAttribute('content', ogTitleText); } });
  }
  return rewriter
    .on('meta[property="og:image"]', { element(el) { el.setAttribute('content', ogImage); } })
    .on('meta[property="og:image:secure_url"]', { element(el) { el.setAttribute('content', ogImage); } })
    .on('meta[name="twitter:image"]', { element(el) { el.setAttribute('content', ogImage); } })
    .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', pageUrl); } })
    .transform(response);
}

function withEdgeHtmlCacheHeaders(response) {
  const headers = new Headers(response.headers);
  headers.set('Cache-Control', 'public, max-age=60, s-maxage=300, stale-while-revalidate=3600');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function withSecurityHeaders(response) {
  if (!response || response.status === 101) return response;
  const headers = new Headers(response.headers);
  if (!headers.has('Referrer-Policy')) {
    headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  }
  if (!headers.has('X-Content-Type-Options')) {
    headers.set('X-Content-Type-Options', 'nosniff');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function handleWorkerFetch(request, env, ctx) {
    const url = new URL(request.url);
    const edgeCache = getEdgeCache();
    const hosts = resolveBackendHosts(env);

    // Chuyển tiếp (Reverse Proxy) tất cả API request về backend Koyeb + Edge Cache + Failover
    if (url.pathname.startsWith('/api/')) {
      return handleApiProxy(request, url, env, ctx);
    }

    // Xử lý llms.txt cho AI crawlers & Google PageSpeed Agentic Browsing
    if (url.pathname === '/llms.txt') {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        headers.set('Content-Type', 'text/plain; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        return new Response(assetRes.body, { status: 200, headers });
      }
      const llmsContent = `# HocNhanhTN\n\n> Hệ thống học nhanh trắc nghiệm thông minh cho học sinh & giáo viên - Chuẩn GDPT 2018.\n\nHocNhanhTN là nền tảng số hóa đề thi Word (.docx) và PDF thành phòng thi trực tuyến chuẩn Chương trình Giáo dục phổ thông 2018, tự động nhận diện công thức Toán Lý Hóa (LaTeX) và hình ảnh minh họa.\n\n## Tính năng & Liên kết chính\n- [Trang chủ HocNhanhTN](https://hocnhanhtn.online/): Nền tảng số hóa và tổ chức phòng thi trực tuyến.\n- [Kho đề thi](https://hocnhanhtn.online/de-thi): Danh mục đề thi và ôn tập trắc nghiệm.\n- [Quy trình số hóa đề thi](https://hocnhanhtn.online/#quy-trinh): Tự động nhận diện công thức Toán Lý Hóa và hình ảnh minh họa.\n- [Định dạng chuẩn GDPT 2018](https://hocnhanhtn.online/#dang-thuc-gdpt): Trắc nghiệm nhiều lựa chọn, đúng sai, trả lời ngắn.\n- [Studio biên tập đề thi](https://hocnhanhtn.online/editor): Giao diện biên soạn và soát lỗi đề thi trực quan.\n- [Giới thiệu về chúng tôi](https://hocnhanhtn.online/about): Sứ mệnh giáo dục, chuyển đổi số và công nghệ AI OCR.\n- [Chính sách bảo mật](https://hocnhanhtn.online/privacy): Cam kết bảo vệ quyền riêng tư người dùng và tuân thủ Google AdSense.\n- [Điều khoản dịch vụ](https://hocnhanhtn.online/terms): Quy định dịch vụ và bản quyền học liệu.\n- [Liên hệ & hỗ trợ](https://hocnhanhtn.online/contact): Kênh tiếp nhận góp ý và hỗ trợ kỹ thuật 24/7.\n`;
      return new Response(llmsContent, {
        status: 200,
        headers: {
          'Content-Type': 'text/plain; charset=utf-8',
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800'
        }
      });
    }

    // Xử lý ai-catalog.json theo chuẩn ARD (Agentic Resource Discovery 1.0)
    if (url.pathname === '/.well-known/ai-catalog.json' || url.pathname === '/ai-catalog.json') {
      const assetRes = await env.ASSETS.fetch(request);
      if (assetRes.ok) {
        const headers = new Headers(assetRes.headers);
        headers.set('Content-Type', 'application/json; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
        return new Response(assetRes.body, { status: 200, headers });
      }
      const catalogData = {
        specVersion: "1.0",
        host: {
          displayName: "HocNhanhTN",
          documentationUrl: "https://hocnhanhtn.online",
          logoUrl: "https://hocnhanhtn.online/og-home.jpg"
        },
        entries: [
          {
            identifier: "urn:air:hocnhanhtn:quiz:service",
            displayName: "HocNhanhTN Educational Quiz Service",
            type: "application/ai-catalog+json",
            url: "https://hocnhanhtn.online/.well-known/ai-catalog.json",
            description: "Nền tảng số hóa và tổ chức phòng thi trắc nghiệm trực tuyến chuẩn GDPT 2018.",
            tags: ["quiz", "education", "gdpt2018", "vietnam"],
            capabilities: ["DocxQuizParser", "OnlineExamRoom", "MathFormulaOCR"],
            representativeQueries: [
              "tạo đề thi trắc nghiệm online",
              "số hóa đề thi word sang trắc nghiệm",
              "làm bài trắc nghiệm chuẩn gdpt 2018"
            ],
            version: "1.0.0"
          }
        ]
      };
      return new Response(JSON.stringify(catalogData, null, 2), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800'
        }
      });
    }
    // Bỏ qua các tệp tĩnh (CSS, JS, hình ảnh, font chữ, ads.txt, robots.txt, sitemap.xml, webp, json)
    if (url.pathname.match(/\.(css|js|png|jpg|jpeg|gif|svg|ico|woff2?|ttf|map|txt|xml|webmanifest|webp|json)$/i) || url.pathname === '/robots.txt' || url.pathname === '/sitemap.xml' || url.pathname.startsWith('/.well-known/')) {
      const assetRes = await env.ASSETS.fetch(request);
      if (!assetRes.ok) return assetRes;
      const headers = new Headers(assetRes.headers);
      if (url.searchParams.has('v') || url.pathname.match(/\.(woff2?|ttf|ico|png|webp|jpg|jpeg|svg)$/i)) {
        headers.set('Cache-Control', 'public, max-age=31536000, immutable');
      } else {
        headers.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
      }
      return new Response(assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers: headers
      });
    }

    const origin = url.origin;
    const absoluteHomeOgImage = `${origin}/og-home.jpg`;
    const absoluteExamOgImage = `${origin}/og-exam.jpg`;
    const isBot = isSocialOrSearchBot(request);

    // Phục vụ trực tiếp các trang thông tin & chính sách pháp lý độc lập (AdSense & SEO compliance)
    const staticPageMap = {
      '/privacy': '/privacy.html',
      '/privacy/': '/privacy.html',
      '/terms': '/terms.html',
      '/terms/': '/terms.html',
      '/about': '/about.html',
      '/about/': '/about.html',
      '/contact': '/contact.html',
      '/contact/': '/contact.html',
      '/canvas': '/canvas.html',
      '/canvas/': '/canvas.html',
      '/huong-dan-tao-de': '/huong-dan-tao-de.html',
      '/huong-dan-tao-de/': '/huong-dan-tao-de.html',
      '/huong-dan': '/huong-dan-tao-de.html',
      '/huong-dan/': '/huong-dan-tao-de.html',
      '/cam-nang': '/cam-nang.html',
      '/cam-nang/': '/cam-nang.html',
      '/publish': '/publish.html',
      '/publish/': '/publish.html'
    };

    const targetStaticFile = staticPageMap[url.pathname.toLowerCase()];
    if (targetStaticFile) {
      const pageAssetUrl = new URL(request.url);
      pageAssetUrl.pathname = targetStaticFile;
      pageAssetUrl.search = '';
      const pageRes = await env.ASSETS.fetch(new Request(pageAssetUrl.toString(), request));
      if (pageRes.ok) {
        const headers = new Headers(pageRes.headers);
        headers.set('Content-Type', 'text/html; charset=utf-8');
        headers.set('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
        return new Response(pageRes.body, {
          status: 200,
          headers: headers
        });
      }
    }

    // Xử lý các bài viết cẩm nang giáo dục độc lập (/cam-nang/:slug)
    if (url.pathname.toLowerCase().startsWith('/cam-nang/')) {
      const slugMatch = url.pathname.match(/^\/cam-nang\/([^\/?#]+)/i);
      if (slugMatch && slugMatch[1]) {
        const cleanSlug = decodeURIComponent(slugMatch[1]).replace(/\.html$/i, '').trim();
        const articleAssetUrl = new URL(request.url);
        articleAssetUrl.pathname = `/cam-nang/${cleanSlug}.html`;
        articleAssetUrl.search = '';
        const articleRes = await env.ASSETS.fetch(new Request(articleAssetUrl.toString(), request));
        if (articleRes.ok) {
          const headers = new Headers(articleRes.headers);
          headers.set('Content-Type', 'text/html; charset=utf-8');
          headers.set('Cache-Control', 'public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800');
          return new Response(articleRes.body, {
            status: 200,
            headers: headers
          });
        }
      }
    }

    // 1b. Xử lý riêng cho Studio Xuất bản Word/PDF (/export, /export/*, /export.html)
    const isExportRoute = url.pathname === '/export' || url.pathname.startsWith('/export/') || url.pathname === '/export.html';
    if (isExportRoute) {
      let exportQuizId = url.searchParams.get('id') || url.searchParams.get('quiz_id');
      if (!exportQuizId) {
        const exportMatch = url.pathname.match(/^\/export\/([^\/?#]+)/);
        if (exportMatch && exportMatch[1]) {
          exportQuizId = decodeURIComponent(exportMatch[1]);
        }
      }

      const exportAssetUrl = new URL(request.url);
      exportAssetUrl.pathname = '/export.html';
      exportAssetUrl.search = '';
      let exportResponse = await env.ASSETS.fetch(new Request(exportAssetUrl.toString(), request));
      if (!exportResponse.ok) {
        exportAssetUrl.pathname = '/export';
        exportResponse = await env.ASSETS.fetch(new Request(exportAssetUrl.toString(), request));
      }
      if (!exportResponse.ok) {
        exportResponse = await env.ASSETS.fetch(request);
      }

      const exportContentType = exportResponse.headers.get('content-type') || '';
      if (!exportResponse.ok || !exportContentType.includes('text/html')) {
        return exportResponse;
      }

      if (!exportQuizId) {
        const exportHeaders = new Headers(exportResponse.headers);
        exportHeaders.set('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
        return new Response(exportResponse.body, {
          status: exportResponse.status,
          statusText: exportResponse.statusText,
          headers: exportHeaders
        });
      }

      if (!isBot) {
        return withEdgeHtmlCacheHeaders(
          applyHtmlRewriterWithFallback(exportResponse, null, null, absoluteHomeOgImage, url.href)
        );
      }

      const quizData = await fetchQuizMetaForBot(exportQuizId, origin, edgeCache, ctx, hosts);
      if (quizData && (quizData.title || (quizData.data && quizData.data.title))) {
        const quizTitle = quizData.title || (quizData.data && quizData.data.title) || `Đề thi #${exportQuizId}`;
        const pageTitle = `Xuất bản: ${quizTitle} - HocNhanhTN`;
        return applyHtmlRewriterWithFallback(exportResponse, pageTitle, pageTitle, absoluteHomeOgImage, url.href);
      }

      return applyHtmlRewriterWithFallback(exportResponse, null, null, absoluteHomeOgImage, url.href);
    }

    // 1. Xử lý riêng cho Studio Soát lỗi & Biên tập (/editor, /editor/*, /editor.html)
    const isEditorRoute = url.pathname === '/editor' || url.pathname.startsWith('/editor/') || url.pathname === '/editor.html';
    if (isEditorRoute) {
      let editorQuizId = url.searchParams.get('id') || url.searchParams.get('quiz_id');
      if (!editorQuizId) {
        const editorMatch = url.pathname.match(/^\/editor\/([^\/?#]+)/);
        if (editorMatch && editorMatch[1]) {
          editorQuizId = decodeURIComponent(editorMatch[1]);
        }
      }

      // Luôn tải đúng editor.html từ Cloudflare Pages ASSETS
      const editorAssetUrl = new URL(request.url);
      editorAssetUrl.pathname = '/editor.html';
      editorAssetUrl.search = '';
      let editorResponse = await env.ASSETS.fetch(new Request(editorAssetUrl.toString(), request));
      if (!editorResponse.ok) {
        editorAssetUrl.pathname = '/editor';
        editorResponse = await env.ASSETS.fetch(new Request(editorAssetUrl.toString(), request));
      }
      if (!editorResponse.ok) {
        editorResponse = await env.ASSETS.fetch(request);
      }

      const editorContentType = editorResponse.headers.get('content-type') || '';
      if (!editorResponse.ok || !editorContentType.includes('text/html')) {
        return editorResponse;
      }

      if (!editorQuizId) {
        const editorHeaders = new Headers(editorResponse.headers);
        editorHeaders.set('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
        return new Response(editorResponse.body, {
          status: editorResponse.status,
          statusText: editorResponse.statusText,
          headers: editorHeaders
        });
      }

      if (!isBot) {
        return withEdgeHtmlCacheHeaders(
          applyHtmlRewriterWithFallback(editorResponse, null, null, absoluteHomeOgImage, url.href)
        );
      }

      // Chỉ bot mạng xã hội / search mới truy vấn meta để tránh nhân đôi tải Koyeb
      const quizData = await fetchQuizMetaForBot(editorQuizId, origin, edgeCache, ctx, hosts);
      if (quizData && quizData.status === 'success' && quizData.title) {
        const rawTitle = quizData.title.trim();
        const pageTitle = `Soát lỗi đề: ${rawTitle} - HocNhanhTN`;
        return applyHtmlRewriterWithFallback(editorResponse, pageTitle, pageTitle, absoluteHomeOgImage, url.href);
      }

      return applyHtmlRewriterWithFallback(editorResponse, null, null, absoluteHomeOgImage, url.href);
    }

    // 1c. Xử lý riêng cho Tùy chọn Xuất bản (/publish, /publish/*, /publish.html)
    const isPublishRoute = url.pathname === '/publish' || url.pathname.startsWith('/publish/') || url.pathname === '/publish.html';
    if (isPublishRoute) {
      let publishQuizId = url.searchParams.get('id') || url.searchParams.get('quiz_id');
      if (!publishQuizId) {
        const publishMatch = url.pathname.match(/^\/publish\/([^\/?#]+)/i);
        if (publishMatch && publishMatch[1]) {
          publishQuizId = decodeURIComponent(publishMatch[1]);
        }
      }
      if (publishQuizId) {
        publishQuizId = publishQuizId.replace(/\.html$/i, '').trim();
      }

      // Luôn tải đúng publish.html từ Cloudflare Pages ASSETS
      const publishAssetUrl = new URL(request.url);
      publishAssetUrl.pathname = '/publish.html';
      publishAssetUrl.search = '';
      let publishResponse = await env.ASSETS.fetch(new Request(publishAssetUrl.toString(), request));
      if (!publishResponse.ok) {
        publishAssetUrl.pathname = '/publish';
        publishResponse = await env.ASSETS.fetch(new Request(publishAssetUrl.toString(), request));
      }
      if (!publishResponse.ok) {
        publishResponse = await env.ASSETS.fetch(request);
      }

      const publishContentType = publishResponse.headers.get('content-type') || '';
      if (!publishResponse.ok || !publishContentType.includes('text/html')) {
        return publishResponse;
      }

      if (!publishQuizId) {
        const publishHeaders = new Headers(publishResponse.headers);
        publishHeaders.set('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
        return new Response(publishResponse.body, {
          status: publishResponse.status,
          statusText: publishResponse.statusText,
          headers: publishHeaders
        });
      }

      if (!isBot) {
        return withEdgeHtmlCacheHeaders(
          applyHtmlRewriterWithFallback(publishResponse, null, null, absoluteHomeOgImage, url.href)
        );
      }

      const quizData = await fetchQuizMetaForBot(publishQuizId, origin, edgeCache, ctx, hosts);
      if (quizData && (quizData.title || (quizData.data && quizData.data.title))) {
        const quizTitle = quizData.title || (quizData.data && quizData.data.title) || `Đề thi #${publishQuizId}`;
        const pageTitle = `Cấu hình xuất bản: ${quizTitle} - HocNhanhTN`;
        return applyHtmlRewriterWithFallback(publishResponse, pageTitle, pageTitle, absoluteHomeOgImage, url.href);
      }

      return applyHtmlRewriterWithFallback(publishResponse, null, null, absoluteHomeOgImage, url.href);
    }

    const quizId = url.searchParams.get('id') || url.searchParams.get('quiz_id');

    let targetQuizId = quizId;
    let isLeaderboard = false;
    if (!targetQuizId) {
      const match = url.pathname.match(/^\/(quiz|thi|xep-hang)\/([^\/?#]+)/i);
      if (match) {
        targetQuizId = decodeURIComponent(match[2]);
        if (match[1].toLowerCase() === 'xep-hang') {
          isLeaderboard = true;
        }
      }
    }
    if (targetQuizId) {
      targetQuizId = targetQuizId.replace(/\.html$/i, '').trim();
    }

    // Tải tệp HTML gốc từ bộ nhớ đệm Cloudflare Pages
    let response = await env.ASSETS.fetch(request);
    let contentType = response.headers.get('content-type') || '';

    // Nếu yêu cầu đường dẫn con (/thi/ROC-362, /thi/ROC-362/slug, /xep-hang/...) mà Pages không khớp file vật lý, tải fallback /index.html
    if (!response.ok || !contentType.includes('text/html')) {
      const indexAssetUrl = new URL(request.url);
      indexAssetUrl.pathname = '/index.html';
      indexAssetUrl.search = '';
      const fallbackResponse = await env.ASSETS.fetch(new Request(indexAssetUrl.toString(), request));
      if (fallbackResponse.ok) {
        response = fallbackResponse;
        contentType = response.headers.get('content-type') || '';
      }
    }

    if (!response.ok || !contentType.includes('text/html')) {
      return response;
    }

    // Nếu không có mã đề thi (trang chủ / landing page tĩnh), trả về HTML trực tiếp với cache Edge để tối ưu TTFB
    if (!targetQuizId) {
      const homeHeaders = new Headers(response.headers);
      homeHeaders.set('Cache-Control', 'public, max-age=300, s-maxage=3600, stale-while-revalidate=86400');
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: homeHeaders
      });
    }

    const fallbackTitle = isLeaderboard
      ? `Bảng xếp hạng #${targetQuizId} - HocNhanhTN`
      : `Phòng thi trực tuyến #${targetQuizId} - HocNhanhTN`;

    // Người dùng thật nhận HTML tức thì từ Cloudflare Edge (<50ms), không gọi trùng Koyeb
    if (!isBot) {
      return withEdgeHtmlCacheHeaders(
        applyHtmlRewriterWithFallback(response, fallbackTitle, fallbackTitle, absoluteExamOgImage, url.href)
      );
    }

    // Khi là bot mạng xã hội / search: Edge Worker dùng Edge cache hoặc truy vấn Koyeb lấy meta OG
    const quizData = await fetchQuizMetaForBot(targetQuizId, origin, edgeCache, ctx, hosts);
    if (quizData && quizData.status === 'success' && quizData.title) {
      const rawTitle = quizData.title.trim();
      const pageTitle = isLeaderboard
        ? `Bảng xếp hạng: ${rawTitle} (#${targetQuizId}) - HocNhanhTN`
        : `${rawTitle} - HocNhanhTN`;
      const ogTitle = isLeaderboard ? `Bảng xếp hạng: ${rawTitle}` : rawTitle;
      const qCount = Array.isArray(quizData.data) ? quizData.data.length : 0;
      const timeLimit = quizData.time_limit || 0;

      let desc = isLeaderboard
        ? `Xem bảng vinh danh và kết quả bài thi ${rawTitle} (#${targetQuizId}) tại HocNhanhTN.`
        : `Đề thi: ${rawTitle}`;
      if (!isLeaderboard) {
        if (qCount > 0) desc += ` • ${qCount} câu hỏi`;
        if (timeLimit > 0) desc += ` • ${timeLimit} phút làm bài`;
        desc += `. Hệ thống học nhanh trắc nghiệm chuẩn GDPT 2018 trên HocNhanhTN.`;
      }

      return new HTMLRewriter()
        .on('title', { element(el) { el.setInnerContent(pageTitle); } })
        .on('meta[property="og:title"]', { element(el) { el.setAttribute('content', ogTitle); } })
        .on('meta[name="twitter:title"]', { element(el) { el.setAttribute('content', ogTitle); } })
        .on('meta[name="description"]', { element(el) { el.setAttribute('content', desc); } })
        .on('meta[property="og:description"]', { element(el) { el.setAttribute('content', desc); } })
        .on('meta[name="twitter:description"]', { element(el) { el.setAttribute('content', desc); } })
        .on('meta[property="og:image"]', { element(el) { el.setAttribute('content', absoluteExamOgImage); } })
        .on('meta[property="og:image:secure_url"]', { element(el) { el.setAttribute('content', absoluteExamOgImage); } })
        .on('meta[name="twitter:image"]', { element(el) { el.setAttribute('content', absoluteExamOgImage); } })
        .on('meta[property="og:url"]', { element(el) { el.setAttribute('content', url.href); } })
        .transform(response);
    }

    return applyHtmlRewriterWithFallback(response, fallbackTitle, fallbackTitle, absoluteExamOgImage, url.href);
}

export default {
  async fetch(request, env, ctx) {
    const response = await handleWorkerFetch(request, env, ctx);
    return withSecurityHeaders(response);
  }
};

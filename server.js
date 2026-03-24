/**
 * Aether Proxy Backend — server.js
 * ═══════════════════════════════════════════════════════════
 * Node.js + Express bare-server style HTTP/HTTPS proxy.
 * Deploy on Railway / Render / Fly.io.
 *
 * Routes:
 *   GET  /health             — health check
 *   GET  /session/:id/:url   — proxy a URL through a session
 *   POST /session/:id/:url   — proxy POST requests
 *
 * Environment variables:
 *   PORT            — server port (default 3001)
 *   ALLOWED_ORIGINS — comma-separated CORS origins (default *)
 *   SESSION_SECRET  — secret for session signing
 *   REDIS_URL       — optional Redis for session storage
 * ═══════════════════════════════════════════════════════════
 */

const express     = require('express');
const fetch       = require('node-fetch');
const { v4: uuid } = require('uuid');
const cors        = require('cors');
const helmet      = require('helmet');
const NodeCache   = require('node-cache');
const { Rewriter } = require('./rewriter');
const { SessionStore } = require('./session');
const { validateProxyTarget } = require('./security');

const app  = express();
const PORT = process.env.PORT || 3001;

// In-memory session store (swap for Redis in production)
const sessions = new SessionStore(process.env.REDIS_URL);

// Static asset cache (TTL: 10 minutes)
const assetCache = new NodeCache({ stdTTL: 600 });

/* ── Middleware ── */
app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false }));
app.use(cors({
  origin: process.env.ALLOWED_ORIGINS?.split(',') || '*',
  credentials: true,
}));
app.use(express.json({ limit: '10mb' }));

/* ── Health check ── */
app.get('/health', (req, res) => res.json({ status: 'ok', time: Date.now() }));

/* ── Create session ── */
app.post('/session', async (req, res) => {
  const id = uuid();
  await sessions.create(id);
  res.json({ sessionId: id });
});

/* ── Main proxy route ── */
app.all('/session/:sessionId/:encodedUrl(*)', async (req, res) => {
  const { sessionId, encodedUrl } = req.params;

  // Decode obfuscated URL
  let targetUrl;
  try {
    targetUrl = decodeTargetUrl(encodedUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid encoded URL' });
  }

  // Security validation
  const validation = validateProxyTarget(targetUrl);
  if (!validation.valid) {
    return res.status(403).json({ error: validation.reason });
  }

  // Get or create session
  let session = await sessions.get(sessionId);
  if (!session) {
    session = await sessions.create(sessionId);
  }

  // Check asset cache
  const cacheKey = `${sessionId}:${targetUrl}`;
  const cached = assetCache.get(cacheKey);
  if (cached && req.method === 'GET') {
    res.set(cached.headers);
    return res.send(cached.body);
  }

  try {
    // Build headers for the upstream request
    const headers = buildRequestHeaders(req, session, targetUrl);

    // Fetch from target
    const response = await fetch(targetUrl, {
      method: req.method,
      headers,
      body: ['POST', 'PUT', 'PATCH'].includes(req.method) ? req.body : undefined,
      redirect: 'follow',
      timeout: 15000,
    });

    // Process response headers
    const responseHeaders = rewriteResponseHeaders(response.headers, req, sessionId);

    // Update session cookies
    const setCookies = response.headers.raw()['set-cookie'] || [];
    if (setCookies.length) {
      await sessions.setCookies(sessionId, targetUrl, setCookies);
    }

    const contentType = response.headers.get('content-type') || '';

    // Stream or rewrite based on content type
    if (shouldRewrite(contentType)) {
      const body = await response.text();
      const rewriter = new Rewriter(targetUrl, sessionId, req);
      const rewritten = rewriter.rewrite(body, contentType);

      res.set(responseHeaders);
      res.status(response.status).send(rewritten);
    } else {
      // Stream binary/media content
      res.set(responseHeaders);
      res.status(response.status);

      // Cache static assets
      if (isStaticAsset(targetUrl, contentType) && req.method === 'GET') {
        const buffer = await response.buffer();
        assetCache.set(cacheKey, { headers: responseHeaders, body: buffer });
        res.send(buffer);
      } else {
        response.body.pipe(res);
      }
    }
  } catch (err) {
    console.error(`[Aether] Proxy error for ${targetUrl}:`, err.message);
    res.status(502).json({
      error: 'Failed to fetch target',
      message: err.message,
      url: targetUrl,
    });
  }
});

/* ── Helpers ── */

function decodeTargetUrl(encoded) {
  // Reverse of frontend: base64 with char substitution
  const base64 = encoded.replace(/_/g, '=').replace(/-/g, '+').replace(/\./g, '/');
  return Buffer.from(base64, 'base64').toString('utf-8');
}

function buildRequestHeaders(req, session, targetUrl) {
  const parsed = new URL(targetUrl);
  const cookies = session.getCookies?.(parsed.hostname) || '';

  return {
    'User-Agent':      req.headers['user-agent'] || 'Mozilla/5.0 (compatible; Aether/1.0)',
    'Accept':          req.headers['accept'] || '*/*',
    'Accept-Language': req.headers['accept-language'] || 'en-US,en;q=0.9',
    'Accept-Encoding': 'gzip, deflate, br',
    'Cookie':          cookies,
    'Host':            parsed.hostname,
    // Strip proxy-related headers
    // 'Referer': intentionally omitted to avoid leaking proxy
  };
}

function rewriteResponseHeaders(headers, req, sessionId) {
  const result = {};
  const keepHeaders = ['content-type', 'content-length', 'cache-control', 'etag', 'last-modified'];

  for (const header of keepHeaders) {
    const val = headers.get(header);
    if (val) result[header] = val;
  }

  // Remove security headers that prevent embedding
  result['x-frame-options']                    = undefined;
  result['content-security-policy']            = undefined;
  result['x-content-security-policy']          = undefined;
  result['x-webkit-csp']                       = undefined;
  result['strict-transport-security']          = undefined;

  // Add CORS
  result['access-control-allow-origin']        = '*';
  result['access-control-allow-credentials']   = 'true';
  result['x-aether-session']                   = sessionId;

  return result;
}

function shouldRewrite(contentType) {
  return (
    contentType.includes('text/html') ||
    contentType.includes('text/css') ||
    contentType.includes('application/javascript') ||
    contentType.includes('text/javascript')
  );
}

function isStaticAsset(url, contentType) {
  return (
    contentType.includes('image/') ||
    contentType.includes('font/') ||
    contentType.includes('application/font') ||
    /\.(png|jpg|jpeg|gif|webp|svg|woff|woff2|ttf|eot|ico)$/i.test(url)
  );
}

/* ── Start ── */
app.listen(PORT, () => {
  console.log(`[Aether] Proxy server running on port ${PORT}`);
  console.log(`[Aether] Session isolation: enabled`);
  console.log(`[Aether] Redis: ${process.env.REDIS_URL ? 'enabled' : 'in-memory'}`);
});

module.exports = app;

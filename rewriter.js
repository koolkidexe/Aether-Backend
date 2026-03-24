/**
 * Aether Rewriter — rewriter.js
 * ═══════════════════════════════════════════════════════════
 * Rewrites HTML, CSS, and JavaScript content so all URLs
 * are routed back through the Aether proxy session.
 *
 * Key rewrites:
 *   - HTML: href, src, action, srcset, data-*, meta redirects
 *   - CSS:  url() paths
 *   - JS:   fetch(), XMLHttpRequest, WebSocket, window.location
 *   - Injects client-side runtime script into every HTML page
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

class Rewriter {
  /**
   * @param {string} baseUrl     — The original target URL of the page
   * @param {string} sessionId   — The Aether session ID
   * @param {object} req         — Express request (for host/protocol)
   */
  constructor(baseUrl, sessionId, req) {
    this.baseUrl   = baseUrl;
    this.sessionId = sessionId;
    this.origin    = `${req.protocol}://${req.get('host')}`;
    this.prefix    = `${this.origin}/session/${sessionId}/`;
  }

  /**
   * Main entry point — dispatches by content type
   */
  rewrite(content, contentType) {
    if (contentType.includes('text/html')) {
      return this.rewriteHtml(content);
    } else if (contentType.includes('text/css')) {
      return this.rewriteCss(content);
    } else if (contentType.includes('javascript')) {
      return this.rewriteJs(content);
    }
    return content;
  }

  /* ────────────────────────── HTML ────────────────────────── */

  rewriteHtml(html) {
    // Inject runtime script before </head>
    const injected = this.injectRuntimeScript(html);

    return injected
      // Remove CSP meta tags
      .replace(/<meta[^>]+http-equiv=["']?content-security-policy["']?[^>]*>/gi, '')
      // Rewrite <a href>
      .replace(/(<a\s[^>]*\s*href=["'])([^"'#][^"']*)(["'])/gi, (_, pre, url, post) =>
        pre + this.resolveUrl(url) + post)
      // Rewrite <link href>
      .replace(/(<link\s[^>]*\s*href=["'])([^"'#][^"']*)(["'])/gi, (_, pre, url, post) =>
        pre + this.resolveUrl(url) + post)
      // Rewrite <script src>
      .replace(/(<script\s[^>]*\s*src=["'])([^"'#][^"']*)(["'])/gi, (_, pre, url, post) =>
        pre + this.resolveUrl(url) + post)
      // Rewrite <img src> and <source src>
      .replace(/(<(?:img|source|video|audio|embed|track)\s[^>]*\s*src=["'])([^"'#][^"']*)(["'])/gi,
        (_, pre, url, post) => pre + this.resolveUrl(url) + post)
      // Rewrite srcset
      .replace(/srcset=["']([^"']+)["']/gi, (_, srcset) =>
        'srcset="' + this.rewriteSrcset(srcset) + '"')
      // Rewrite <form action>
      .replace(/(<form\s[^>]*\s*action=["'])([^"'#][^"']*)(["'])/gi, (_, pre, url, post) =>
        pre + this.resolveUrl(url) + post)
      // Rewrite meta refresh
      .replace(/(<meta[^>]+http-equiv=["']?refresh["']?[^>]*content=["'][^;]*;\s*url=)([^"']+)(["'])/gi,
        (_, pre, url, post) => pre + this.resolveUrl(url.trim()) + post)
      // Rewrite inline style url()
      .replace(/(<[^>]+\s*style=["'][^"']*)url\(['"]?([^'")]+)['"]?\)/gi,
        (_, pre, url) => pre + `url(${this.resolveUrl(url)})`)
      // Rewrite background attribute
      .replace(/(<[^>]+\s*background=["'])([^"']+)(["'])/gi, (_, pre, url, post) =>
        pre + this.resolveUrl(url) + post);
  }

  /**
   * Inject the Aether client-side runtime script into the page.
   * Falls back to appending at end if </head> not found.
   */
  injectRuntimeScript(html) {
    const scriptTag = `<script>
/* Aether Runtime — injected by proxy */
(function(){
  var __AETHER_BASE__ = ${JSON.stringify(this.baseUrl)};
  var __AETHER_SESSION__ = ${JSON.stringify(this.sessionId)};
  var __AETHER_ORIGIN__ = ${JSON.stringify(this.origin)};
  var __AETHER_PREFIX__ = ${JSON.stringify(this.prefix)};

  /* ── URL resolver ── */
  function resolve(url) {
    if (!url || url.startsWith('data:') || url.startsWith('blob:') || url.startsWith('#')) return url;
    if (url.startsWith(__AETHER_PREFIX__)) return url;
    try {
      var abs = new URL(url, __AETHER_BASE__).href;
      return __AETHER_PREFIX__ + btoa(abs).replace(/=/g,'_').replace(/\\+/g,'-').replace(/\\//g,'.');
    } catch(e) { return url; }
  }

  /* ── Override fetch() ── */
  var _fetch = window.fetch;
  window.fetch = function(input, init) {
    if (typeof input === 'string') input = resolve(input);
    else if (input && input.url) input = new Request(resolve(input.url), input);
    return _fetch.call(this, input, init);
  };

  /* ── Override XMLHttpRequest ── */
  var _open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function(method, url) {
    arguments[1] = resolve(url);
    return _open.apply(this, arguments);
  };

  /* ── Override WebSocket ── */
  var _WS = window.WebSocket;
  window.WebSocket = function(url, protocols) {
    url = resolve(url);
    return protocols ? new _WS(url, protocols) : new _WS(url);
  };
  window.WebSocket.prototype = _WS.prototype;
  window.WebSocket.CONNECTING = _WS.CONNECTING;
  window.WebSocket.OPEN       = _WS.OPEN;
  window.WebSocket.CLOSING    = _WS.CLOSING;
  window.WebSocket.CLOSED     = _WS.CLOSED;

  /* ── Override window.location navigation ── */
  var _assign   = Location.prototype.assign;
  var _replace  = Location.prototype.replace;
  Location.prototype.assign  = function(url) { return _assign.call(this, resolve(url)); };
  Location.prototype.replace = function(url) { return _replace.call(this, resolve(url)); };

  /* ── Override history.pushState / replaceState ── */
  var _push    = history.pushState;
  var _replace2 = history.replaceState;
  history.pushState = function(state, title, url) {
    if (url) url = resolve(url);
    return _push.call(this, state, title, url);
  };
  history.replaceState = function(state, title, url) {
    if (url) url = resolve(url);
    return _replace2.call(this, state, title, url);
  };

  /* ── Intercept dynamic <a> clicks ── */
  document.addEventListener('click', function(e) {
    var a = e.target.closest('a[href]');
    if (!a) return;
    var href = a.getAttribute('href');
    if (!href || href.startsWith('#') || href.startsWith('javascript:')) return;
    e.preventDefault();
    window.location.href = resolve(href);
  }, true);

  /* ── Intercept <form> submit ── */
  document.addEventListener('submit', function(e) {
    var form = e.target;
    if (!form || !form.action) return;
    if (!form.action.startsWith(__AETHER_PREFIX__)) {
      e.preventDefault();
      form.action = resolve(form.action);
      form.submit();
    }
  }, true);
})();
</script>`;

    if (html.includes('</head>')) {
      return html.replace('</head>', scriptTag + '</head>');
    }
    return scriptTag + html;
  }

  /* ────────────────────────── CSS ────────────────────────── */

  rewriteCss(css) {
    // Rewrite url() in CSS
    return css.replace(/url\(['"]?([^'")]+)['"]?\)/gi, (_, url) => {
      if (url.startsWith('data:') || url.startsWith('blob:')) return `url(${url})`;
      return `url(${this.resolveUrl(url)})`;
    });
  }

  /* ────────────────────────── JS ────────────────────────── */

  /**
   * Lightweight JS rewriting — wraps string literals that look like
   * absolute URLs. Full AST rewriting would require a parser like acorn.
   */
  rewriteJs(js) {
    // Rewrite absolute URL string literals  (simple heuristic)
    return js.replace(
      /(['"`])(https?:\/\/[^'"`\s]+)(['"`])/g,
      (_, q1, url, q2) => `${q1}${this.resolveUrl(url)}${q2}`
    );
  }

  /* ────────────────────────── Helpers ────────────────────────── */

  resolveUrl(url) {
    if (!url) return url;
    url = url.trim();
    // Skip data URIs, blobs, fragments, js:, already-proxied URLs
    if (
      url.startsWith('data:') ||
      url.startsWith('blob:') ||
      url.startsWith('#') ||
      url.startsWith('javascript:') ||
      url.startsWith(this.prefix)
    ) return url;

    try {
      const absolute = new URL(url, this.baseUrl).href;
      const encoded  = Buffer.from(absolute).toString('base64')
        .replace(/=/g, '_').replace(/\+/g, '-').replace(/\//g, '.');
      return this.prefix + encoded;
    } catch {
      return url;
    }
  }

  rewriteSrcset(srcset) {
    return srcset.split(',').map(part => {
      const [url, descriptor] = part.trim().split(/\s+/);
      if (!url) return part;
      return descriptor
        ? `${this.resolveUrl(url)} ${descriptor}`
        : this.resolveUrl(url);
    }).join(', ');
  }
}

module.exports = { Rewriter };

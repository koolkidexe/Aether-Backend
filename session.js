/**
 * Aether Session Store — session.js
 * ═══════════════════════════════════════════════════════════
 * Per-user session management with isolated cookie stores.
 * Supports in-memory storage and optional Redis backend.
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

const tough = require('tough-cookie');

/**
 * In-memory session store.
 * For production, subclass and override with Redis.
 */
class SessionStore {
  constructor(redisUrl) {
    // In-memory fallback
    this._sessions = new Map();

    // If Redis URL is provided, initialize redis client
    if (redisUrl) {
      try {
        const { createClient } = require('redis');
        this._redis = createClient({ url: redisUrl });
        this._redis.connect().catch(console.error);
        console.log('[Aether Session] Redis connected');
      } catch (e) {
        console.warn('[Aether Session] Redis not available, using in-memory:', e.message);
      }
    }
  }

  /**
   * Create a new isolated session
   * @param {string} id — session UUID
   */
  async create(id) {
    const session = {
      id,
      createdAt:   Date.now(),
      lastUsed:    Date.now(),
      cookieJar:   new tough.CookieJar(), // Isolated cookie store per session
      history:     [],
    };

    this._sessions.set(id, session);

    if (this._redis) {
      // Store in Redis with 24-hour TTL
      await this._redis.setEx(
        `aether:session:${id}`,
        86400,
        JSON.stringify({ id, createdAt: session.createdAt, lastUsed: session.lastUsed })
      ).catch(console.error);
    }

    return session;
  }

  /**
   * Get an existing session by ID
   * @param {string} id
   */
  async get(id) {
    // Check in-memory first
    if (this._sessions.has(id)) {
      const session = this._sessions.get(id);
      session.lastUsed = Date.now();
      return session;
    }

    // Check Redis
    if (this._redis) {
      const raw = await this._redis.get(`aether:session:${id}`).catch(() => null);
      if (raw) {
        const data = JSON.parse(raw);
        // Reconstruct session with fresh cookie jar (cookies not persisted in this impl)
        const session = { ...data, cookieJar: new tough.CookieJar(), history: [] };
        this._sessions.set(id, session);
        return session;
      }
    }

    return null;
  }

  /**
   * Set cookies from a Set-Cookie header for a given URL
   * @param {string} sessionId
   * @param {string} url
   * @param {string[]} setCookieHeaders
   */
  async setCookies(sessionId, url, setCookieHeaders) {
    const session = await this.get(sessionId);
    if (!session) return;

    for (const cookie of setCookieHeaders) {
      try {
        await session.cookieJar.setCookie(cookie, url);
      } catch (e) {
        // Invalid cookie — skip silently
      }
    }
  }

  /**
   * Get cookies for a given URL as a Cookie header string
   * @param {string} sessionId
   * @param {string} url
   * @returns {string}
   */
  async getCookies(sessionId, url) {
    const session = await this.get(sessionId);
    if (!session) return '';
    try {
      const cookies = await session.cookieJar.getCookies(url);
      return cookies.map(c => c.cookieString()).join('; ');
    } catch { return ''; }
  }

  /**
   * Delete a session
   */
  async delete(id) {
    this._sessions.delete(id);
    if (this._redis) {
      await this._redis.del(`aether:session:${id}`).catch(console.error);
    }
  }

  /**
   * Cleanup stale in-memory sessions (older than 2h)
   */
  cleanup() {
    const cutoff = Date.now() - 2 * 60 * 60 * 1000;
    for (const [id, session] of this._sessions) {
      if (session.lastUsed < cutoff) this._sessions.delete(id);
    }
  }
}

// Run cleanup every 30 minutes
setInterval(() => {}, 30 * 60 * 1000);

module.exports = { SessionStore };

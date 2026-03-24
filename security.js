/**
 * Aether Security — security.js
 * ═══════════════════════════════════════════════════════════
 * URL validation and request sanitization.
 * Blocks dangerous protocols, internal addresses, and
 * other unsafe targets before proxying.
 * ═══════════════════════════════════════════════════════════
 */

'use strict';

/* Blocked protocols */
const BLOCKED_PROTOCOLS = new Set([
  'file:', 'javascript:', 'data:', 'vbscript:',
  'about:', 'chrome:', 'chrome-extension:', 'blob:',
]);

/* Blocked hostname patterns */
const BLOCKED_HOSTNAMES = [
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
];

/* Blocked hostname prefixes (private IP ranges) */
const BLOCKED_PREFIXES = [
  '10.',
  '172.16.',  '172.17.',  '172.18.',  '172.19.',
  '172.20.',  '172.21.',  '172.22.',  '172.23.',
  '172.24.',  '172.25.',  '172.26.',  '172.27.',
  '172.28.',  '172.29.',  '172.30.',  '172.31.',
  '192.168.',
  '169.254.',  // link-local
  'fd', 'fc',  // IPv6 private
];

/**
 * Validate a proxy target URL.
 * @param {string} targetUrl
 * @returns {{ valid: boolean, reason?: string }}
 */
function validateProxyTarget(targetUrl) {
  if (!targetUrl || typeof targetUrl !== 'string') {
    return { valid: false, reason: 'URL is required' };
  }

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }

  // Block dangerous protocols
  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) {
    return { valid: false, reason: `Protocol "${parsed.protocol}" is not allowed` };
  }

  // Only allow HTTP(S)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Only HTTP and HTTPS are allowed' };
  }

  const hostname = parsed.hostname.toLowerCase();

  // Block exact hostnames
  if (BLOCKED_HOSTNAMES.includes(hostname)) {
    return { valid: false, reason: 'Internal addresses are not allowed' };
  }

  // Block private IP prefixes
  for (const prefix of BLOCKED_PREFIXES) {
    if (hostname.startsWith(prefix)) {
      return { valid: false, reason: 'Private network addresses are not allowed' };
    }
  }

  // Block numeric-only hostnames that might be IP addresses
  const ipPattern = /^(\d{1,3}\.){3}\d{1,3}$/;
  if (ipPattern.test(hostname)) {
    const parts = hostname.split('.').map(Number);
    if (
      parts[0] === 10 ||
      parts[0] === 127 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      parts[0] === 0
    ) {
      return { valid: false, reason: 'Private IP addresses are not allowed' };
    }
  }

  return { valid: true };
}

/**
 * Sanitize request headers before forwarding to target.
 * Strips proxy-identifying headers.
 */
function sanitizeRequestHeaders(headers) {
  const blocked = new Set([
    'x-forwarded-for', 'x-real-ip', 'x-forwarded-host',
    'x-forwarded-proto', 'via', 'forwarded',
    'proxy-authorization', 'proxy-connection',
  ]);

  const result = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!blocked.has(key.toLowerCase())) {
      result[key] = value;
    }
  }
  return result;
}

module.exports = { validateProxyTarget, sanitizeRequestHeaders };

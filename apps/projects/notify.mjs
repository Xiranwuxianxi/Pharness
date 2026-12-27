import { createHmac } from 'node:crypto';

const PLATFORMS = new Set(['a', 'b', 'c']);

function hmacBase64(key, message) {
  return createHmac('sha256', key).update(message, 'utf8').digest('base64');
}

function validateWebhook(webhook) {
  if (typeof webhook !== 'string') throw new Error('bad_webhook');
  const trimmed = webhook.trim();
  // Reject embedded control chars (new URL would silently strip \t\n\r).
  for (let i = 0; i < trimmed.length; i++) {
    if (trimmed.charCodeAt(i) < 0x20) throw new Error('bad_webhook');
  }
  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('bad_webhook');
  }
  if (parsed.protocol !== 'https:') throw new Error('bad_webhook');
  // Strip any #fragment: it never reaches the server.
  const hashAt = trimmed.indexOf('#');
  return hashAt === -1 ? trimmed : trimmed.slice(0, hashAt);
}

function validateText(text) {
  if (typeof text !== 'string') throw new Error('bad_text');
  const t = text.trim();
  if (t.length === 0 || t.length > 2000) throw new Error('bad_text');
  return t;
}

function validateTitle(title) {
  if (title === undefined) return undefined;
  if (typeof title !== 'string') throw new Error('bad_title');
  const t = title.trim();
  if (t.length === 0 || t.length > 100) throw new Error('bad_title');
  return t;
}

export function buildHookRequest({ platform, secret, webhook, text, title, now } = {}) {
  if (typeof platform !== 'string' || !PLATFORMS.has(platform)) {
    throw new Error('bad_platform');
  }
  const url0 = validateWebhook(webhook);
  const content = validateText(text);
  const ttl = validateTitle(title);
  if (platform === 'b' && ttl !== undefined) throw new Error('bad_title');

  if ((platform === 'a' || platform === 'b') && (typeof secret !== 'string' || secret.length === 0)) {
    throw new Error('missing_secret');
  }

  let ms = now;
  if (ms === undefined) ms = Date.now();
  else if (!Number.isSafeInteger(ms)) throw new Error('bad_now');
  const timestamp = String(Math.floor(ms / 1000));

  if (platform === 'a') {
    const sign = hmacBase64(secret, timestamp + '\n' + secret);
    const url =
      url0 + (url0.includes('?') ? '&' : '?') + 'timestamp=' + timestamp + '&sign=' + encodeURIComponent(sign);
    const body =
      ttl === undefined
        ? { msgtype: 'text', text: { content } }
        : { msgtype: 'markdown', markdown: { title: ttl, text: content } };
    return { url, body };
  }

  if (platform === 'b') {
    const sign = hmacBase64(timestamp + '\n' + secret, '');
    return { url: url0, body: { timestamp, sign, msg_type: 'text', content: { text: content } } };
  }

  // platform c
  const body =
    ttl === undefined
      ? { msgtype: 'text', text: { content } }
      : { msgtype: 'markdown', markdown: { content } };
  return { url: url0, body };
}

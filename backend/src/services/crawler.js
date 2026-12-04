import Parser from 'rss-parser';
import { setTimeout as delay } from 'node:timers/promises';
import { insertArticles } from '../models/article.js';
import { articleUrl, itemText, normalizeArticle } from './feedArticle.js';
import { miitBulletinUrl, parseMiitBulletin } from './miitBulletin.js';
import { createLogger, elapsedMs, errorDetails } from '../utils/logger.js';

export { normalizeArticle } from './feedArticle.js';

const logger = createLogger('rss');

const REQUEST_TIMEOUT_MS = 15_000;
const FETCH_BUDGET_MS = 25_000;
const MAX_FEED_BYTES = 5 * 1024 * 1024;
const MAX_ATTEMPTS = 3;
const MAX_RETRY_DELAY_MS = 5_000;
const BATCH_CONCURRENCY = 3;
const DEFAULT_RATE_LIMIT_DELAY_MS = 60_000;
const MAX_FEED_VALIDATORS = 256;
const feedValidators = new Map();

class FeedParser extends Parser {
  parseItemAtom(entry) {
    // rss-parser converts Atom dates before returning items. One malformed date
    // would otherwise reject the entire feed.
    const item = { ...entry };
    for (const field of ['published', 'updated']) {
      const value = itemText(item[field]?.[0]);
      item[field] = Number.isFinite(Date.parse(value)) ? [value] : [];
    }
    return super.parseItemAtom(item);
  }
}

const parser = new FeedParser({
  defaultRSS: 2,
  customFields: {
    item: [
      ['media:content', 'mediaContent', { keepArray: true }],
      ['media:thumbnail', 'mediaThumbnails', { keepArray: true }]
    ]
  }
});
const headers = {
  'User-Agent': 'NewsBroadcastingBot/1.0',
  Accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*;q=0.5',
  'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
};

class FeedError extends Error {
  constructor(type, message, { cause, retryable = false, retryAfterMs = 0, cooldownMs = 0 } = {}) {
    super(message, { cause });
    this.type = type;
    this.retryable = retryable;
    this.retryAfterMs = retryAfterMs;
    this.cooldownMs = cooldownMs;
  }
}

export function classifyError(err) {
  return {
    type: err instanceof FeedError ? err.type : 'unknown',
    message: err instanceof Error ? err.message : String(err),
    cooldownMs: err instanceof FeedError ? err.cooldownMs : 0
  };
}

function retryAfterMs(header) {
  if (!header) return 0;
  const timestamp = /^\d+$/.test(header) ? Date.now() + Number(header) * 1_000 : Date.parse(header);
  return Number.isFinite(timestamp) ? Math.max(0, timestamp - Date.now()) : 0;
}

async function readFeedBody(response) {
  if (!response.body) throw new FeedError('parse', 'RSS 返回空响应');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_FEED_BYTES) throw new FeedError('format', 'RSS 响应超过 5 MB');
    chunks.push(chunk);
  }

  const bytes = Buffer.concat(chunks, size);
  const prefix = bytes.subarray(0, 256).toString('latin1');
  const xmlEncoding = prefix.match(/^\s*<\?xml\b[^>]*\bencoding\s*=\s*["']([^"']+)/i)?.[1];
  const httpEncoding = response.headers.get('content-type')?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1];
  const bomEncoding = prefix.startsWith('\xFF\xFE') ? 'utf-16le' : prefix.startsWith('\xFE\xFF') ? 'utf-16be' : null;
  try {
    return new TextDecoder(bomEncoding || xmlEncoding || httpEncoding || 'utf-8').decode(bytes);
  } catch (cause) {
    throw new FeedError('format', 'RSS 使用了无法识别的字符编码', { cause });
  }
}

async function fetchFeed(url, validators, timeoutMs) {
  let document;
  let response;
  try {
    const requestHeaders = { ...headers, ...validators };
    response = await fetch(url, { headers: requestHeaders, signal: AbortSignal.timeout(timeoutMs) });
    if (response.status === 304 && validators) return null;
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const { status } = response;
      const retryAfter = retryAfterMs(response.headers.get('retry-after'));
      const cooldownMs = status === 429 ? retryAfter || DEFAULT_RATE_LIMIT_DELAY_MS
        : status === 503 ? retryAfter : 0;
      throw new FeedError('http', `RSS 请求失败（HTTP ${status}）`, {
        retryable: status === 408 || status === 429 || status >= 500,
        retryAfterMs: cooldownMs || retryAfter,
        cooldownMs
      });
    }
    document = await readFeedBody(response);
  } catch (err) {
    if (err instanceof FeedError) throw err;
    if (err.name === 'TimeoutError') {
      throw new FeedError('network', 'RSS 请求超时', { cause: err, retryable: true });
    }
    if (err.cause?.message === 'redirect count exceeded') {
      throw new FeedError('http', 'RSS 重定向次数过多', { cause: err });
    }
    const code = err.cause?.code;
    const permanent = ['ENOTFOUND', 'ERR_TLS_CERT_ALTNAME_INVALID', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'];
    const detail = code || err.message;
    throw new FeedError('network', `RSS 连接失败（${detail}）`, { cause: err, retryable: !permanent.includes(code) });
  }

  try {
    const validators = {};
    const etag = response.headers.get('etag');
    const modified = response.headers.get('last-modified');
    if (etag) validators['If-None-Match'] = etag;
    if (modified) validators['If-Modified-Since'] = modified;
    if (url === miitBulletinUrl) {
      const items = parseMiitBulletin(document);
      if (!items.length) throw new Error('Missing MIIT bulletin items');
      return { items, baseUrl: url, validators };
    }
    const feed = await parser.parseString(document);
    if (!Array.isArray(feed.items)) throw new Error('Missing feed items');
    return { items: feed.items, baseUrl: response.url || url, validators };
  } catch (cause) {
    throw new FeedError('parse', url === miitBulletinUrl ? '无法解析工信部发布列表' : '无法解析 RSS 或 Atom 内容', { cause });
  }
}

async function fetchWithRetry(url, sourceId, validators) {
  const deadline = performance.now() + FETCH_BUDGET_MS;
  let lastError;
  for (let attempt = 1; ; attempt += 1) {
    const remaining = Math.floor(deadline - performance.now());
    if (remaining < 1) throw lastError;
    try {
      return await fetchFeed(url, validators, Math.min(REQUEST_TIMEOUT_MS, remaining));
    } catch (err) {
      if (!err.retryable || attempt >= MAX_ATTEMPTS || err.retryAfterMs > MAX_RETRY_DELAY_MS) throw err;
      const backoff = 500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250);
      const waitMs = Math.max(backoff, err.retryAfterMs);
      if (performance.now() + waitMs >= deadline) throw err;
      lastError = err;
      logger.warn('feed.retry', { sourceId, attempt, waitMs, errorType: err.type, ...errorDetails(err) });
      await delay(waitMs);
    }
  }
}

export async function crawlSource(source, { force = false } = {}) {
  const url = articleUrl(source.rssUrl);
  if (!url) throw new FeedError('format', 'RSS 地址必须是有效的 HTTP 或 HTTPS URL');
  const startedAt = performance.now();
  const cacheKey = JSON.stringify([source.id, url]);
  const feed = await fetchWithRetry(url, source.id, force ? undefined : feedValidators.get(cacheKey));
  if (!feed) {
    logger.info('feed.not_modified', { sourceId: source.id, durationMs: elapsedMs(startedAt) });
    return [];
  }
  const { items, baseUrl, validators } = feed;
  const fetchMs = elapsedMs(startedAt);
  const articles = items
    .map((item) => normalizeArticle(item, source.id, baseUrl))
    .filter((article) => article.title && article.originalUrl);
  if (items.length && articles.length === 0) {
    throw new FeedError('format', 'RSS 返回的条目没有有效标题和链接');
  }

  const storageStartedAt = performance.now();
  const inserted = insertArticles(articles);
  feedValidators.delete(cacheKey);
  if (Object.keys(validators).length) {
    feedValidators.set(cacheKey, validators);
    if (feedValidators.size > MAX_FEED_VALIDATORS) feedValidators.delete(feedValidators.keys().next().value);
  }
  logger.info('feed.completed', {
    sourceId: source.id,
    received: items.length,
    invalid: items.length - articles.length,
    duplicates: articles.length - inserted.length,
    inserted: inserted.length,
    fetchMs,
    storageMs: elapsedMs(storageStartedAt),
    durationMs: elapsedMs(startedAt)
  });
  return inserted;
}

export async function crawlAllSources(sources, crawl = crawlSource) {
  const results = new Array(sources.length);
  let cursor = 0;

  async function worker() {
    while (cursor < sources.length) {
      const index = cursor++;
      const source = sources[index];
      try {
        const articles = await crawl(source);
        results[index] = { source: source.name, count: articles.length, articles };
      } catch (err) {
        const { type, message } = classifyError(err);
        logger[type === 'unknown' ? 'error' : 'warn']('feed.failed', { sourceId: source.id, errorType: type, ...errorDetails(err) });
        results[index] = { source: source.name, count: 0, error: message, errorType: type };
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(BATCH_CONCURRENCY, sources.length) }, worker));
  return results;
}

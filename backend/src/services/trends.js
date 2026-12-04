import { trendBoards } from '../../../shared/trendBoards.js';
import { createLogger, errorDetails } from '../utils/logger.js';

const logger = createLogger('trends');
const CACHE_MS = 5 * 60_000;
const REFRESH_COOLDOWN_MS = 60_000;
const MAX_STALE_MS = 24 * 60 * 60_000;
const MAX_ITEMS = 30;

function cleanText(value) {
  return typeof value === 'string' ? value.trim().slice(0, 240) : '';
}

function normalizeItems(rows) {
  const seen = new Set();
  const items = [];
  for (const row of rows) {
    const title = cleanText(row.title);
    if (!title || !row.url || seen.has(title)) continue;

    seen.add(title);
    items.push({
      rank: items.length + 1, title, url: row.url, heat: cleanText(row.heat),
      description: typeof row.description === 'string' ? row.description.trim().slice(0, 500) : ''
    });
    if (items.length === MAX_ITEMS) break;
  }
  if (!items.length) throw new Error('No trend items');
  return items;
}

async function fetchResponse(fetcher, url, accept) {
  const response = await fetcher(url, {
    headers: { Accept: accept },
    redirect: 'error',
    signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
  return response;
}

function weiboLink(title) {
  return `https://s.weibo.com/weibo?q=${encodeURIComponent(`#${title}#`)}`;
}

function decodeHtmlText(value) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", '#39': "'" };
  return value.replace(/&(amp|lt|gt|quot|apos|#39);/g, (_, entity) => entities[entity]);
}

async function loadTunbang(fetcher, path, getLink) {
  const providerUrl = `https://tunbang.com/hot/${path}`;
  const response = await fetchResponse(fetcher, providerUrl, 'text/html');
  const html = await response.text();
  const list = html.match(/<ol\b[^>]*\bid="list"[^>]*>([\s\S]*?)<\/ol>/i)?.[1] ?? '';
  const items = normalizeItems(Array.from(list.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi), ([, row]) => {
    const link = row.match(/<a\b([^>]*\bclass="row-title"[^>]*)>([^<]*)<\/a>/i);
    const title = decodeHtmlText(link?.[2] ?? '');
    const href = decodeHtmlText(link?.[1].match(/\bhref="([^"]+)"/i)?.[1] ?? '');
    const heat = row.match(/<span\b[^>]*\bclass="hot"[^>]*>([^<]*)<\/span>/i)?.[1];
    return { title, url: getLink(title.trim(), href), heat };
  }));
  return { items, provider: '豚榜', providerUrl };
}

async function loadWeibo(fetcher) {
  try {
    const response = await fetchResponse(fetcher, 'https://weibo.com/ajax/side/hotSearch', 'application/json');
    const payload = await response.json();
    const items = normalizeItems((payload.data?.realtime ?? []).filter(row => !row.is_ad).map(row => {
      const title = cleanText(row.word);
      const heat = row.raw_hot ?? row.num;
      return { title, url: weiboLink(title), heat: heat == null ? '' : String(heat) };
    }));
    return { items, provider: '微博' };
  } catch {
    // The public board can return a visitor page depending on the deployment network.
    return loadTunbang(fetcher, 'weibo', weiboLink);
  }
}

function loadBilibili(fetcher) {
  return loadTunbang(fetcher, 'bilibili/', (title, href) => {
    const id = href.match(/^https:\/\/(?:b23\.tv\/|www\.bilibili\.com\/video\/)(BV[\da-z]+)(?:[/?#]|$)/i)?.[1];
    return id ? `https://www.bilibili.com/video/${id}/` : `https://search.bilibili.com/all?keyword=${encodeURIComponent(title)}`;
  });
}

function loadDouyin(fetcher) {
  return loadTunbang(fetcher, 'douyin', (title, href) => {
    const id = href.match(/^https:\/\/www\.douyin\.com\/hot\/(\d+)(?:[/?#]|$)/)?.[1];
    return id ? `https://www.douyin.com/hot/${id}` : `https://www.douyin.com/search/${encodeURIComponent(title)}`;
  });
}

async function loadDoubanChart(fetcher) {
  const response = await fetchResponse(fetcher, 'https://movie.douban.com/chart', 'text/html');
  const html = await response.text();
  const rows = Array.from(html.matchAll(/<tr\b[^>]*\bclass="item"[^>]*>([\s\S]*?)<\/tr>/gi), ([, row]) => {
    const anchor = row.match(/<a\b[^>]*\bclass="nbg"[^>]*>/i)?.[0] ?? '';
    const id = anchor.match(/\bhref="https:\/\/movie\.douban\.com\/subject\/(\d+)\/"/i)?.[1];
    const title = anchor.match(/\btitle="([^"]+)"/i)?.[1] ?? '';
    const score = row.match(/<span\b[^>]*\bclass="rating_nums"[^>]*>([\d.]+)<\/span>/i)?.[1];
    return { title: decodeHtmlText(title), url: id && `https://movie.douban.com/subject/${id}/`, heat: score ? `评分 ${score}` : '' };
  });
  return { items: normalizeItems(rows), provider: '豆瓣' };
}

async function loadJuejin(fetcher) {
  const response = await fetchResponse(fetcher, 'https://api.juejin.cn/content_api/v1/content/article_rank?category_id=1&type=hot', 'application/json');
  const payload = await response.json();
  const rows = (payload.data ?? []).map(({ content, content_counter: counters }) => {
    const id = typeof content?.content_id === 'string' && /^\d+$/.test(content.content_id) ? content.content_id : null;
    return { title: content?.title, url: id && `https://juejin.cn/post/${id}`, description: content?.brief,
      heat: counters?.hot_rank == null ? '' : String(counters.hot_rank) };
  });
  return { items: normalizeItems(rows), provider: '稀土掘金' };
}

async function loadZhihu(fetcher) {
  const response = await fetchResponse(fetcher, 'https://api.zhihu.com/topstory/hot-lists/total?limit=30', 'application/json');
  const payload = await response.json();
  const items = normalizeItems((payload.data ?? []).map(row => {
    // IDs can exceed Number.MAX_SAFE_INTEGER, so preserve the digits from the URL.
    const id = String(row.target?.url ?? '').match(/\/questions?\/(\d+)(?:[/?#]|$)/)?.[1];
    return { title: row.target?.title, url: id && `https://www.zhihu.com/question/${id}`, heat: row.detail_text, description: row.target?.excerpt };
  }));
  return { items, provider: '知乎' };
}

async function loadBaidu(fetcher) {
  const response = await fetchResponse(fetcher, 'https://top.baidu.com/board?tab=realtime', 'text/html');
  const html = await response.text();
  const state = html.match(/<!--s-data:([\s\S]*?)-->/)?.[1];
  const cards = state ? JSON.parse(state).data?.cards ?? [] : [];
  const rows = cards.flatMap(card => Array.isArray(card.content) ? card.content : []);
  const items = normalizeItems(rows.filter(row => !row.isTop).map(row => {
    const title = cleanText(row.query || row.word);
    return { title, url: `https://www.baidu.com/s?wd=${encodeURIComponent(title)}`, heat: row.hotScore, description: row.desc };
  }));
  return { items, provider: '百度' };
}

function withFallback(load, path, getLink, metadata = {}) {
  return async fetcher => {
    try {
      return await load(fetcher);
    } catch {
      return { ...await loadTunbang(fetcher, path, getLink), ...metadata };
    }
  };
}

function platformLink(pattern) {
  return (_title, href) => href.match(pattern)?.[0];
}

const loaders = {
  weibo: loadWeibo,
  zhihu: withFallback(loadZhihu, 'zhihu', platformLink(/^https:\/\/www\.zhihu\.com\/question\/\d+(?=[/?#]|$)/)),
  baidu: withFallback(loadBaidu, 'baidu', title => `https://www.baidu.com/s?wd=${encodeURIComponent(title)}`),
  bilibili: loadBilibili,
  douyin: loadDouyin,
  douban: withFallback(loadDoubanChart, 'douban-movie/', platformLink(/^https:\/\/movie\.douban\.com\/subject\/\d+(?=[/?#]|$)/),
    { name: '豆瓣电影热度榜', url: 'https://tunbang.com/hot/douban-movie/' }),
  juejin: withFallback(loadJuejin, 'juejin', platformLink(/^https:\/\/juejin\.cn\/post\/\d+(?=[/?#]|$)/))
};

const sources = trendBoards.map(board => ({ ...board, load: loaders[board.id] }));

export function createTrendsService({ fetcher = globalThis.fetch, now = Date.now } = {}) {
  const states = new Map(sources.map(({ id }) => [id, {}]));

  function getBoard({ id, name, url, load }, refresh) {
    const state = states.get(id);
    if (state.pending) return state.pending;

    const time = now();
    const metadata = { id, name, url };
    const canReuse = state.lastAttempt !== undefined && time - state.lastAttempt < REFRESH_COOLDOWN_MS;
    const isFresh = state.updatedAt !== undefined && time - state.updatedAt < CACHE_MS;
    const snapshot = () => {
      if (!state.data || now() - state.updatedAt >= MAX_STALE_MS) {
        return { ...metadata, items: [], status: 'unavailable', updatedAt: null };
      }
      return { ...metadata, ...state.data, status: state.failed ? 'stale' : 'ready',
        updatedAt: new Date(state.updatedAt).toISOString() };
    };

    if (canReuse || (!refresh && isFresh && !state.failed)) return snapshot();

    state.pending = load(fetcher)
      .then(data => {
        state.data = data;
        state.updatedAt = now();
        state.failed = false;
      })
      .catch(error => {
        state.failed = true;
        logger.warn('board_fetch_failed', { board: id, ...errorDetails(error), reason: error.message });
      })
      .finally(() => {
        state.lastAttempt = now();
        state.pending = null;
      })
      .then(snapshot);
    return state.pending;
  }

  return async ({ refresh = false } = {}) => ({
    boards: await Promise.all(sources.map(source => getBoard(source, refresh)))
  });
}

export const getTrends = createTrendsService();

const COMMENT_LIMIT = 10;

function commentText(value) {
  return typeof value === 'string'
    ? decodeHtmlText(value.replace(/<br\s*\/?>|<\/p>/gi, '\n').replace(/<[^>]*>/g, '')).trim()
    : '';
}

async function commentJson(fetcher, url) {
  return (await fetchResponse(fetcher, url, 'application/json')).json();
}

const commentSources = {
  zhihu: {
    link: /^https:\/\/www\.zhihu\.com\/question\/(\d{1,24})\/?$/,
    async load(fetcher, id) {
      const data = await commentJson(fetcher,
        'https://www.zhihu.com/api/v4/comment_v5/questions/' + id + '/root_comment?order_by=ts&limit=' + COMMENT_LIMIT);
      if (!Array.isArray(data.data)) throw new Error('Invalid Zhihu comment response');
      return data.data.map(row => ({
        author: row.author?.name, content: commentText(row.content), time: Number(row.created_time) * 1000
      }));
    }
  },
  bilibili: {
    link: /^https:\/\/www\.bilibili\.com\/video\/(BV[A-Za-z0-9]{10})\/?$/,
    async load(fetcher, id) {
      const video = await commentJson(fetcher, 'https://api.bilibili.com/x/web-interface/view?bvid=' + id);
      const aid = video.data?.aid;
      if (video.code !== 0 || !Number.isSafeInteger(aid)) throw new Error('Bilibili video unavailable');
      const data = await commentJson(fetcher,
        'https://api.bilibili.com/x/v2/reply?type=1&sort=0&pn=1&ps=' + COMMENT_LIMIT + '&oid=' + aid);
      if (data.code !== 0 || !data.data || !('replies' in data.data)) throw new Error('Invalid Bilibili comment response');
      return (data.data.replies ?? []).map(row => ({
        author: row.member?.uname, content: row.content?.message?.trim(), time: Number(row.ctime) * 1000
      }));
    }
  },
  douban: {
    link: /^https:\/\/movie\.douban\.com\/subject\/(\d{1,24})\/?$/,
    async load(fetcher, id) {
      const url = 'https://movie.douban.com/subject/' + id + '/comments?status=P&sort=time&limit=' + COMMENT_LIMIT;
      const html = await (await fetchResponse(fetcher, url, 'text/html')).text();
      if (!/\bid=["']comments["']/.test(html)) throw new Error('Invalid Douban comment page');
      return Array.from(html.matchAll(/<[^>]+\bclass="comment-item[^"]*"[^>]*>([\s\S]*?)(?=<[^>]+\bclass="comment-item[^"]*"|$)/g), ([, row]) => {
        const author = row.match(/class="comment-info"[^>]*>\s*<a[^>]*>([\s\S]*?)<\/a>/)?.[1];
        const content = row.match(/class="short"[^>]*>([\s\S]*?)<\/span>/)?.[1];
        const time = row.match(/class="comment-time[^"]*"[^>]*\btitle="(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})"/)?.[1];
        return { author: commentText(author), content: commentText(content), time: Date.parse(time?.replace(' ', 'T') + '+08:00') };
      });
    }
  }
};

export async function getTrendComments(board, url, fetcher = globalThis.fetch) {
  const source = Object.hasOwn(commentSources, board) ? commentSources[board] : null;
  const id = typeof url === 'string' && url.length <= 2048 ? source?.link.exec(url)?.[1] : null;
  if (!id) return { status: 'unsupported', comments: [] };

  try {
    const comments = (await source.load(fetcher, id))
      .filter(row => row.content && Number.isFinite(row.time) && Math.abs(row.time) <= 8.64e15)
      .sort((a, b) => b.time - a.time)
      .slice(0, COMMENT_LIMIT)
      .map(row => ({ author: cleanText(row.author) || '平台用户', content: row.content, createdAt: new Date(row.time).toISOString() }));
    return { status: 'ready', comments };
  } catch (error) {
    logger.warn('comments_fetch_failed', { board, ...errorDetails(error) });
    return { status: 'unavailable', comments: [] };
  }
}

export const CCTV_COLUMN = 'https://tv.cctv.com/lm/xwlb/';

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ldquo: '“', rdquo: '”', mdash: '—' };

function plainText(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return Object.hasOwn(entities, entity) ? entities[entity] : match;
    const code = Number(entity.replace(/^#x/i, '0x').replace(/^#/, ''));
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }).replace(/\s+/g, ' ').trim();
}

const BRIEFS = new Set(['国内联播快讯', '国际联播快讯']);

function readListing(list, date) {
  const day = date.replaceAll('-', '/');
  const episodeDate = date.replaceAll('-', '');
  const stories = [];
  const seen = new Set();
  let episodeUrl;
  for (const [, href, label] of list.matchAll(/<a\b[^>]*\bhref=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const title = plainText(label.replace(/<i\b[^>]*>[\s\S]*?<\/i>/gi, ''));
    if (!URL.canParse(href, CCTV_COLUMN)) continue;
    const url = new URL(href, CCTV_COLUMN);
    if (url.origin !== 'https://tv.cctv.com' || !url.pathname.startsWith(`/${day}/`) ||
        !/^VIDE[a-z\d]+\.shtml$/i.test(url.pathname.split('/').at(-1))) continue;
    const originalUrl = `${url.origin}${url.pathname}`;
    if (/^《新闻联播》\s*(\d{8})/.exec(title)?.[1] === episodeDate) {
      episodeUrl ??= originalUrl;
    } else if (title.startsWith('[视频]') && !seen.has(originalUrl)) {
      const headline = title.slice('[视频]'.length).trim();
      if (!headline) continue;
      stories.push({ title: headline, originalUrl });
      seen.add(originalUrl);
      if (headline === '国际联播快讯') break;
    }
  }
  return { stories, episodeUrl };
}

async function fetchPage(url, fetchPageResponse, { allowNotFound = false } = {}) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetchPageResponse(url, { cache: 'no-store', signal: AbortSignal.timeout(15_000) });
      if (allowNotFound && response.status === 404) return '';
      if (!response.ok) throw new Error(`央视网请求失败（HTTP ${response.status}）`);
      return await response.text();
    } catch (err) {
      const connectTimeout = err.cause?.code === 'UND_ERR_CONNECT_TIMEOUT';
      if (!connectTimeout && err.name !== 'TimeoutError') throw err;
      if (attempt === 2) {
        const message = connectTimeout ? '连接央视网超时' : '等待央视网响应超时';
        throw new Error(`${message}（已自动重试一次）`, { cause: err });
      }
    }
  }
}

function readBriefHeadlines(html) {
  const body = html.match(/<div\b[^>]*\bid=["']content_area["'][^>]*>([\s\S]*?)<\/div>/i)?.[1] ?? '';
  const headlines = [];
  for (const [, paragraph] of body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)) {
    // CCTV may put the bold headline and the body in one paragraph, separated by <br>.
    const firstLine = paragraph.split(/<br\b[^>]*>/i, 1)[0];
    const bold = [...firstLine.matchAll(/<(strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi)]
      .map(([, , markup]) => plainText(markup)).join('');
    if (bold && bold === plainText(firstLine) && !/^央视网消息/.test(bold)) headlines.push(bold);
  }
  return headlines;
}

export async function collectCctvNews(date, fetchPageResponse = fetch) {
  const column = await fetchPage(CCTV_COLUMN, fetchPageResponse);
  const list = column.match(/<ul\b[^>]*\bid=["']content["'][^>]*>([\s\S]*?)<\/ul>/i)?.[1] ?? '';
  let { stories, episodeUrl } = readListing(list, date);
  if (stories.at(-1)?.title !== '国际联播快讯') {
    // CCTV's calendar loads each day's list as an HTML fragment.
    const dailyUrl = `${CCTV_COLUMN}day/${date.replaceAll('-', '')}.shtml`;
    const dailyList = await fetchPage(dailyUrl, fetchPageResponse, { allowNotFound: true });
    ({ stories, episodeUrl } = readListing(dailyList, date));
  }
  const lastStory = stories.at(-1);
  if (lastStory?.title !== '国际联播快讯') {
    return { status: 'pending', message: `央视网暂未找到 ${date} 的国际联播快讯` };
  }

  const briefs = new Map(await Promise.all(stories.filter(({ title }) => BRIEFS.has(title))
    .map(async ({ originalUrl }) => [originalUrl, readBriefHeadlines(await fetchPage(originalUrl, fetchPageResponse))])));
  const missing = stories.find(({ originalUrl }) => briefs.get(originalUrl)?.length === 0);
  if (missing) return { status: 'pending', message: `央视网暂未提供 ${date} 的${missing.title}小标题` };

  const punctuate = (title, ending) => /[；。！？!?]$/.test(title) ? title : title + ending;
  const lines = stories.flatMap(({ title, originalUrl }, index) => {
    const subheadlines = briefs.get(originalUrl);
    if (!subheadlines) return [`${index + 1}. ${punctuate(title, '；')}`];
    return [`${index + 1}. ${title}：`, ...subheadlines.map((headline, subIndex) =>
      `（${subIndex + 1}）${punctuate(headline, index === stories.length - 1 && subIndex === subheadlines.length - 1 ? '。' : '；')}`)];
  });
  const text = ['本期节目主要内容：', ...lines].join('\n');
  return { status: 'ready', originalUrl: episodeUrl ?? lastStory.originalUrl, text, headlines: stories.map(({ title }) => title) };
}

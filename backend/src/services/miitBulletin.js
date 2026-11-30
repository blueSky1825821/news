export const miitBulletinUrl = 'https://www.miit.gov.cn/RRSdy/index.html';

const articlePath = /^\/(?:zwgk\/zcwj\/wjfb|gxsj\/tjfx)\/(?:[^/]+\/)*art\/(\d{4})\/art_[\w-]+\.html$/;
const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function text(html) {
  return html.replace(/<[^>]*>/g, '').replace(/&(amp|lt|gt|quot|apos|nbsp|#\d+|#x[\da-f]+);/gi, (match, entity) => {
    if (entity[0] !== '#') return entities[entity.toLowerCase()];
    const code = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }).trim();
}

export function parseMiitBulletin(html) {
  const items = new Map();
  const listItems = html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li\s*>/gi);
  for (const [, row] of listItems) {
    const anchor = /<a\b([^>]*)>([\s\S]*?)<\/a\s*>/i.exec(row);
    const href = anchor?.[1].match(/\bhref\s*=\s*(["'])(.*?)\1/i)?.[2];
    if (!href) continue;
    let link;
    try {
      link = new URL(href, miitBulletinUrl);
    } catch {
      continue;
    }
    if (link.origin !== new URL(miitBulletinUrl).origin) continue;
    const path = articlePath.exec(link.pathname);
    if (!path) continue;
    const fullTitle = anchor[1].match(/(?:^|\s)title\s*=\s*(["'])(.*?)\1/i)?.[2];
    const title = text(fullTitle || anchor[2]);
    if (!title) continue;
    const date = /\b(\d{2}-\d{2})\b/.exec(text(row.slice(anchor.index + anchor[0].length)))?.[1];
    const pubDate = date ? path[1] + '-' + date + 'T00:00:00+08:00' : undefined;
    const articleUrl = link.origin + link.pathname;
    items.set(articleUrl, { title, link: articleUrl, pubDate });
  }
  return [...items.values()];
}

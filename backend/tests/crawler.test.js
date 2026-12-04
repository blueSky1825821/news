import { jest } from '@jest/globals';
import { getDb, closeDb } from '../src/db.js';
import { insertSource, getAllSources } from '../src/models/source.js';
import { insertArticles, listArticles } from '../src/models/article.js';
import { getHealth } from '../src/models/sourceHealth.js';
import { crawlSource, crawlAllSources, normalizeArticle } from '../src/services/crawler.js';
import { crawlActiveRssSources, triggerManualCrawl, triggerManualCrawlForSource } from '../src/services/crawlService.js';

const rss = `<?xml version="1.0"?>
<rss version="2.0"><channel><title>Feed</title>
  <item><title>Item 1</title><link>http://example.com/1</link>
    <pubDate>Wed, 18 Nov 2026 12:00:00 GMT</pubDate></item>
  <item><title> </title><link>http://example.com/empty</link></item>
  <item><title>Item 2</title><link>http://example.com/2</link></item>
  <item><title>Invalid link</title><link>javascript:void(0)</link></item>
</channel></rss>`;

function addSource(name = 'Source', url = 'https://example.org/feed') {
  return insertSource({ name, rssUrl: url, category: 'general' });
}

describe('Crawler', () => {
  beforeEach(() => {
    process.env.DB_PATH = ':memory:';
    getDb();
    jest.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (url === 'http://fail.com/rss') return new Response(null, { status: 404 });
      return new Response(rss);
    });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    closeDb();
    delete process.env.DB_PATH;
  });

  it('normalizes text, relative links and publication dates', () => {
    expect(normalizeArticle({
      title: { _: ' 相对链接 ' }, contentSnippet: ' 摘要 ', link: '/news/1',
      isoDate: 'invalid', pubDate: 'Wed, 18 Nov 2026 12:00:00 GMT'
    }, 1, 'https://example.org/feed')).toMatchObject({
      title: '相对链接',
      summary: '摘要',
      originalUrl: 'https://example.org/news/1',
      sourceId: 1,
      publishedAt: '2026-11-18T12:00:00.000Z'
    });
  });

  it('skips invalid items and does not count duplicate articles as new', async () => {
    addSource();
    const [source] = getAllSources();
    expect(await crawlSource(source)).toHaveLength(2);
    expect(listArticles().items).toHaveLength(2);
    expect(await crawlSource(source)).toEqual([]);
  });

  it('revalidates saved feeds and lets a manual single-source crawl bypass validators', async () => {
    const id = addSource('Conditional', 'https://example.org/conditional');
    const [source] = getAllSources();
    const modified = 'Wed, 18 Nov 2026 12:00:00 GMT';
    fetch.mockResolvedValueOnce(new Response(rss, { headers: { ETag: '"v1"', 'Last-Modified': modified } }));
    expect(await crawlSource(source)).toHaveLength(2);

    fetch.mockResolvedValueOnce(new Response(null, { status: 304 }));
    await expect(crawlSource(source)).resolves.toEqual([]);
    expect(fetch.mock.calls[1][1].headers).toMatchObject({
      'If-None-Match': '"v1"', 'If-Modified-Since': modified
    });

    await expect(triggerManualCrawlForSource(id)).resolves.toMatchObject({ count: 0 });
    expect(fetch.mock.calls[2][1].headers).not.toHaveProperty('If-None-Match');
  });

  it('preserves RSS images carried outside the article body without duplicating inline images', async () => {
    addSource();
    fetch.mockResolvedValueOnce(new Response(`
      <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/"><channel><title>Feed</title>
        <item><title>Media RSS</title><link>https://example.org/news/1</link>
          <description><![CDATA[<p>正文</p>]]></description>
          <media:content medium="video" url="https://example.org/video.mp4" />
          <media:thumbnail url="/photo.jpg?width=640&amp;height=480" />
        </item>
        <item><title>Inline</title><link>https://example.org/news/2</link>
          <description><![CDATA[<img data-src="/inline.jpg">]]></description>
          <enclosure type="image/jpeg" url="https://example.org/duplicate.jpg" />
        </item>
        <item><title>Enclosure</title><link>https://example.org/news/3</link>
          <enclosure type="image/png" url="https://example.org/enclosed.png" />
        </item>
      </channel></rss>`));

    const [media, inline, enclosure] = await crawlSource(getAllSources()[0]);
    expect(media.content).toBe('<p><img src="https://example.org/photo.jpg?width=640&amp;height=480" alt=""></p><p>正文</p>');
    expect(inline.content).toBe('<img data-src="/inline.jpg">');
    expect(enclosure.content).toContain('https://example.org/enclosed.png');
  });

  it('rolls back the whole batch if a later insert fails', () => {
    const sourceId = addSource();
    const article = { sourceId, title: 'Valid article', originalUrl: 'https://example.org/valid' };

    expect(() => insertArticles([
      article,
      { ...article, sourceId: -1, originalUrl: 'https://example.org/invalid' }
    ])).toThrow(/FOREIGN KEY/);
    expect(listArticles().items).toEqual([]);
    expect(insertArticles([article])).toHaveLength(1);
  });

  it('isolates a 404 and leaves it unretried', async () => {
    addSource();
    addSource('Bad', 'http://fail.com/rss');
    const results = await crawlAllSources(getAllSources());
    expect(results).toHaveLength(2);
    expect(results[0].count).toBe(2);
    expect(results[1]).toMatchObject({ error: expect.stringContaining('404'), errorType: 'http' });
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('retries temporary HTTP errors but skips retries on invalid XML', async () => {
    addSource();
    const [source] = getAllSources();
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    expect(await crawlSource(source)).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(2);

    fetch.mockResolvedValueOnce(new Response('<html>不是 RSS</html>'));
    await expect(crawlSource(source)).rejects.toMatchObject({ type: 'parse' });
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('does not retry immediately when the publisher requests a longer wait', async () => {
    addSource();
    fetch.mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '60' } }));
    await expect(crawlSource(getAllSources()[0])).rejects.toMatchObject({ type: 'http' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('keeps Atom entries when a publication date is malformed', async () => {
    addSource();
    fetch.mockResolvedValueOnce(new Response(`
      <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom feed</title>
        <entry><title>Fallback date</title><link href="https://example.org/first"/>
          <published>invalid</published><updated>2026-11-18T12:00:00Z</updated></entry>
        <entry><title>No date</title><link href="https://example.org/second"/>
          <updated>invalid</updated></entry>
      </feed>`));
    await expect(crawlSource(getAllSources()[0])).resolves.toMatchObject([
      { title: 'Fallback date', publishedAt: '2026-11-18T12:00:00.000Z' },
      { title: 'No date', publishedAt: null }
    ]);
  });

  it.each([429, 503])('persists HTTP %s cooldown without incrementing failures', async (status) => {
    const id = addSource();
    fetch.mockResolvedValueOnce(new Response(null, { status, headers: { 'Retry-After': '60' } }));
    await expect(triggerManualCrawlForSource(id)).rejects.toThrow(`HTTP ${status}`);
    expect(getHealth(id)).toMatchObject({ consecutiveFailures: 0, retryAfterAt: expect.any(Number) });

    await expect(crawlActiveRssSources('scheduled')).resolves.toEqual([]);

    const [result] = await triggerManualCrawl();
    expect(result.error).toContain('暂停抓取');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(getAllSources()[0].isActive).toBe(1);

    getDb().prepare('UPDATE source_health SET retryAfterAt = ? WHERE sourceId = ?').run(Date.now() - 1, id);
    await expect(triggerManualCrawlForSource(id)).resolves.toMatchObject({ count: 2 });
    expect(getHealth(id)).toMatchObject({ consecutiveFailures: 0, lastError: null, retryAfterAt: null });
  });

  it('shares an overlapping batch and single-source request', async () => {
    const id = addSource();
    const [first, second, single] = await Promise.all([
      triggerManualCrawl(), triggerManualCrawl(), triggerManualCrawlForSource(id)
    ]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual(second);
    expect(single).toEqual(first[0]);
  });
});

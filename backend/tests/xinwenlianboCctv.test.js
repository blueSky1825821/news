import { jest } from '@jest/globals';
import { CCTV_COLUMN, collectCctvNews } from '../src/services/xinwenlianbo/cctv.js';

const date = '2026-12-01';
const clip = (id, title, day = '01') =>
  `<li><a href="/2026/12/${day}/VIDE${id}.shtml"><i>完整版</i>${title}</a></li>`;
const listing = (includeEpisode = false) => `<ul id="content">
  ${includeEpisode ? clip('full', '《新闻联播》 20261201 21:00') : ''}
  ${clip('story', '[视频]第一条新闻')}
  ${clip('story', '[视频]第一条新闻')}
  ${clip('domestic', '[视频]国内联播快讯')}
  ${clip('next', '[视频]另一条新闻')}
  ${clip('international', '[视频]国际联播快讯', '02')}
  ${clip('world', '[视频]国际联播快讯')}
  ${clip('after', '[视频]节目结束后的其他视频')}
</ul>`;
const brief = body => `<p><strong>正文之外</strong></p><div id="content_area">
  <p><strong>央视网消息</strong>（新闻联播）：</p>${body}</div>`;
const url = id => `https://tv.cctv.com/2026/12/01/VIDE${id}.shtml`;

it.each([false, true])('collects in broadcast order with full episode listed: %s', async includeEpisode => {
  const fetchPage = jest.fn()
    .mockResolvedValueOnce(new Response(listing(includeEpisode)));
  if (includeEpisode) fetchPage.mockResolvedValueOnce(new Response('<p>简介暂未发布</p>'));
  fetchPage
    .mockResolvedValueOnce(new Response(brief('<p><strong>国内 &amp; 要闻</strong></p><p>正文含有<strong>加粗文字</strong>。</p>')))
    .mockResolvedValueOnce(new Response(brief('<p><b>国际要闻</b><br />正文</p><p><strong>最后一条</strong></p>')));

  await expect(collectCctvNews(date, fetchPage)).resolves.toEqual({
    status: 'ready',
    originalUrl: url(includeEpisode ? 'full' : 'world'),
    headlines: ['第一条新闻', '国内联播快讯', '另一条新闻', '国际联播快讯'],
    text: [
      '本期节目主要内容：', '1. 第一条新闻；', '2. 国内联播快讯：', '（1）国内 & 要闻；',
      '3. 另一条新闻；', '4. 国际联播快讯：', '（1）国际要闻；', '（2）最后一条。'
    ].join('\n')
  });
  expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([
    CCTV_COLUMN, ...(includeEpisode ? [url('full')] : []), url('domestic'), url('world')
  ]);
});

it('collects the full episode introduction before the closing clip is listed', async () => {
  const fetchPage = jest.fn()
    .mockResolvedValueOnce(new Response(`<ul id="content">${clip('full', '《新闻联播》 20261201 21:00')}</ul>`))
    .mockResolvedValueOnce(new Response(`<body><p>本期节目主要内容：<br>
      1.第一条新闻；<br>2.国内联播快讯：<br>（1）国内 &amp; 要闻；<br>
      （2）另一条要闻。 （《新闻联播》 20261201 21:00）</p></body>`));

  await expect(collectCctvNews(date, fetchPage)).resolves.toEqual({
    status: 'ready',
    originalUrl: url('full'),
    headlines: ['第一条新闻', '国内联播快讯'],
    text: '本期节目主要内容：\n1. 第一条新闻；\n2. 国内联播快讯：\n（1）国内 & 要闻；\n（2）另一条要闻。'
  });
  expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([CCTV_COLUMN, url('full')]);
});

it('loads a historical calendar fragment when the column shows a newer date', async () => {
  const historicalDate = '2026-11-30';
  const dailyUrl = `${CCTV_COLUMN}day/20261130.shtml`;
  const worldUrl = 'https://tv.cctv.com/2026/11/30/VIDEworld.shtml';
  const fetchPage = jest.fn()
    .mockResolvedValueOnce(new Response(listing(true)))
    .mockResolvedValueOnce(new Response(`
      <li><a href="/2026/11/30/VIDEstory.shtml">[视频]历史新闻</a></li>
      <li><a href="${worldUrl}">[视频]国际联播快讯</a></li>
    `))
    .mockResolvedValueOnce(new Response(brief('<p><strong>国际要闻</strong></p>')));

  await expect(collectCctvNews(historicalDate, fetchPage)).resolves.toMatchObject({
    status: 'ready',
    text: '本期节目主要内容：\n1. 历史新闻；\n2. 国际联播快讯：\n（1）国际要闻。'
  });
  expect(fetchPage.mock.calls.map(([url]) => url)).toEqual([CCTV_COLUMN, dailyUrl, worldUrl]);
});

it('waits for the closing segment and all brief headlines', async () => {
  const fetchPage = jest.fn()
    .mockResolvedValueOnce(new Response(`<ul id="content">${clip('story', '[视频]第一条新闻')}</ul>`))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(listing()))
    .mockResolvedValueOnce(new Response(brief('<p><strong>国内要闻</strong></p>')))
    .mockResolvedValueOnce(new Response(brief('')))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));

  await expect(collectCctvNews(date, fetchPage)).resolves.toMatchObject({ status: 'pending', message: expect.stringContaining('国际联播快讯') });
  await expect(collectCctvNews(date, fetchPage)).resolves.toMatchObject({ status: 'pending', message: expect.stringContaining('小标题') });
  await expect(collectCctvNews(date, fetchPage)).rejects.toThrow('HTTP 503');
});

it('retries a connection timeout once and reports a repeated timeout', async () => {
  const timeout = new TypeError('fetch failed', { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } });
  const fetchPage = jest.fn()
    .mockRejectedValueOnce(timeout)
    .mockResolvedValueOnce(new Response('<ul id="content"></ul>'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockRejectedValue(timeout);

  await expect(collectCctvNews(date, fetchPage)).resolves.toMatchObject({ status: 'pending' });
  await expect(collectCctvNews(date, fetchPage)).rejects.toThrow('连接央视网超时');
  expect(fetchPage).toHaveBeenCalledTimes(5);
});

import { getDb } from './db.js';
import { miitBulletinUrl } from './services/miitBulletin.js';

const defaultSources = [
  ['人民日报-时政', 'http://www.people.com.cn/rss/politics.xml', 'politics'],
  ['人民日报-社会', 'http://www.people.com.cn/rss/society.xml', 'society'],
  ['人民日报-国际', 'http://www.people.com.cn/rss/world.xml', 'world'],
  ['新浪新闻-要闻', 'https://rss.sina.com.cn/news/china/focus15.xml', 'general'],
  ['CCTV新闻联播', 'https://tv.cctv.com/lm/xwlb/', 'xinwenlianbo', 'xinwenlianbo', 0]
];

const additionalRssSources = [
  ['中国新闻网-国际', 'https://www.chinanews.com.cn/rss/world.xml', 'general'],
  ['中国新闻网-财经', 'https://www.chinanews.com.cn/rss/finance.xml', 'business'],
  ['IT之家', 'https://www.ithome.com/rss/', 'tech'],
  ['少数派', 'https://sspai.com/feed', 'tech'],
  ['爱范儿', 'https://www.ifanr.com/feed', 'tech']
];

const popularRssSources = [
  ['中国新闻网-时政', 'https://www.chinanews.com.cn/rss/china.xml', 'politics'],
  ['中国新闻网-社会', 'https://www.chinanews.com.cn/rss/society.xml', 'general'],
  ['中国新闻网-体育', 'https://www.chinanews.com.cn/rss/sports.xml', 'sports'],
  ['中国新闻网-滚动新闻', 'https://www.chinanews.com.cn/rss/scroll-news.xml', 'general'],
  ['香港电台-本地新闻', 'https://rthk.hk/rthk/news/rss/c_expressnews_clocal.xml', 'general'],
  ['公视新闻', 'https://news.pts.org.tw/xml/newsfeed.xml', 'general'],
  ['BBC 中文', 'https://feeds.bbci.co.uk/zhongwen/simp/rss.xml', 'general'],
  ['纽约时报中文网', 'https://cn.nytimes.com/rss/', 'general'],
  ['法国国际广播电台-中文', 'https://www.rfi.fr/cn/rss', 'general'],
  ['德国之声-中文', 'https://rss.dw.com/rdf/rss-chi-all', 'general']
];

const topicalRssSources = [
  ['中国新闻网-文娱', 'https://www.chinanews.com.cn/rss/culture.xml', 'culture'],
  ['中国新闻网-教育', 'https://www.chinanews.com.cn/rss/edu.xml', 'education'],
  ['中国新闻网-健康', 'https://www.chinanews.com.cn/rss/jk.xml', 'health'],
  ['中国新闻网-生活', 'https://www.chinanews.com.cn/rss/life.xml', 'life'],
  ['NASA 喷气推进实验室（英文）', 'https://www.jpl.nasa.gov/feeds/news/', 'science']
];

const investmentSources = [
  ['国家统计局-最新发布', 'https://www.stats.gov.cn/sj/zxfb/rss.xml', 'business'],
  ['工信部-政策与行业数据', miitBulletinUrl, 'business'],
  ['美联储-货币政策', 'https://www.federalreserve.gov/feeds/press_monetary.xml', 'business'],
  ['欧洲央行-新闻发布', 'https://www.ecb.europa.eu/rss/press.html', 'business'],
  ['美国SEC-新闻发布', 'https://www.sec.gov/news/pressreleases.rss', 'business']
];

const regionalAndInternationalRssSources = [
  ['中国新闻网-大湾区', 'https://www.chinanews.com.cn/rss/dwq.xml', 'general'],
  ['中国新闻网-东西问', 'https://www.chinanews.com.cn/rss/dxw.xml', 'culture'],
  ['中国新闻网-法治', 'https://www.chinanews.com.cn/rss/fz.xml', 'general'],
  ['香港电台-财经新闻', 'https://rthk.hk/rthk/news/rss/c_expressnews_cfinance.xml', 'business'],
  ['香港电台-体育新闻', 'https://rthk.hk/rthk/news/rss/c_expressnews_csport.xml', 'sports'],
  ['联合国新闻-中文', 'https://news.un.org/feed/subscribe/zh/news/all/rss.xml', 'general'],
  ['美国国家海洋和大气管理局（英文）', 'https://www.noaa.gov/rss.xml', 'science']
];

function seedSourceBatch(key, sources) {
  const db = getDb();
  db.exec('BEGIN IMMEDIATE');
  try {
    // Apply each batch once so health-based deactivations and deletions survive restarts.
    const { changes } = db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, '1')
      ON CONFLICT(key) DO NOTHING
    `).run(key);

    if (changes > 0) {
      const insert = db.prepare(`
        INSERT INTO sources (name, rssUrl, category, type, fetchIntervalMinutes)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(rssUrl) DO NOTHING
      `);
      for (const [name, rssUrl, category, type = 'rss', interval = 30] of sources) {
        insert.run(name, rssUrl, category, type, interval);
      }
    }
    db.exec('COMMIT');
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

export function seedSources() {
  seedSourceBatch('seed.defaultSources.v1', defaultSources);
  seedSourceBatch('seed.additionalRssSources.v1', additionalRssSources);
  seedSourceBatch('seed.additionalRssSources.v2', popularRssSources);
  seedSourceBatch('seed.additionalRssSources.v3', topicalRssSources);
  seedSourceBatch('seed.additionalRssSources.v4', investmentSources);
  seedSourceBatch('seed.additionalRssSources.v5', regionalAndInternationalRssSources);
}

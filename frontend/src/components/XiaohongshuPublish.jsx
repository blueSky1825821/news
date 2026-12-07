import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { api } from '../services/api.js';

export default function XiaohongshuPublish() {
  const { id } = useParams();
  const [accounts, setAccounts] = useState([]);
  const [publications, setPublications] = useState([]);
  const [accountId, setAccountId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [images, setImages] = useState([]);
  const [previews, setPreviews] = useState([]);
  const [login, setLogin] = useState(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const refresh = () => api.xiaohongshu('/accounts').then(setAccounts);

  useEffect(() => {
    const urls = images.map(image => URL.createObjectURL(image));
    setPreviews(urls);
    return () => urls.forEach(url => URL.revokeObjectURL(url));
  }, [images]);

  useEffect(() => {
    api.getArticle(id).then(article => {
      setTitle(article.title);
      setBody([article.summary, article.originalUrl && `来源：${article.originalUrl}`].filter(Boolean).join('\n\n'));
    }).catch(error => setMessage(error.message));
    refresh().catch(error => setMessage(error.message));
    api.xiaohongshu('/publications').then(setPublications).catch(error => setMessage(error.message));
  }, [id]);

  useEffect(() => {
    if (!['starting', 'scan'].includes(login?.status)) return;
    const timer = setTimeout(async () => {
      try {
        const result = await api.xiaohongshu('/login');
        setLogin(result);
        if (result.status === 'bound') await refresh();
        if (result.status === 'failed') setMessage(result.message || '扫码登录失败或超时，请重新绑定');
      } catch (error) {
        setLogin(null);
        setMessage(error.message);
      }
    }, 1500);
    return () => clearTimeout(timer);
  }, [login]);

  async function run(action) {
    setMessage('');
    setBusy(true);
    try { await action(); }
    catch (error) { setMessage(error.message); }
    finally { setBusy(false); }
  }

  const binding = ['starting', 'scan'].includes(login?.status);
  return (
    <section className="news-message mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-semibold">发布到小红书</h1>
      <button className="news-listen" disabled={busy || binding} onClick={() => run(async () => {
        setLogin(await api.xiaohongshu('/login', { method: 'POST' }));
      })}>扫码绑定或重新登录</button>
      {login?.status === 'starting' && <p>正在加载二维码…</p>}
      {login?.image && <img src={login.image} alt="请使用小红书 App 扫码登录" />}
      <form className="space-y-3" onSubmit={event => {
        event.preventDefault();
        const draft = new FormData(event.currentTarget);
        run(async () => {
          const result = await api.xiaohongshu(`/accounts/${accountId}/publications`, { method: 'POST', body: draft });
          setMessage(result.status === 'submitted' ? '已提交，请在小红书查看审核结果' : '提交结果待核对，请先查看小红书作品记录');
          setPublications(await api.xiaohongshu('/publications'));
        });
      }}>
        <label className="block">发布账号
          <select className="ml-2" required value={accountId} onChange={event => setAccountId(event.target.value)}>
            <option value="">选择账号</option>
            {accounts.map(account => <option key={account.id} value={account.id}>{account.name}（{account.creatorId}）</option>)}
          </select>
        </label>
        {accountId && <button className="news-listen" type="button" disabled={busy} onClick={() => run(async () => {
          await api.xiaohongshu(`/accounts/${accountId}`, { method: 'DELETE' });
          setAccountId('');
          await refresh();
        })}>解绑所选账号</button>}
        <label className="block">标题<input className="block w-full border p-2" required name="title" value={title} onChange={event => setTitle(event.target.value)} /></label>
        <label className="block">正文<textarea className="block w-full border p-2" required rows={8} name="body" value={body} onChange={event => setBody(event.target.value)} /></label>
        <label className="block">配图<input className="block" required name="images" type="file" multiple accept="image/jpeg,image/png,image/webp"
          onChange={event => setImages(Array.from(event.target.files))} /></label>
        {previews.length > 0 && <ul className="flex flex-wrap gap-2">
          {previews.map((url, index) => <li key={url}><img className="h-24 w-24 rounded object-cover" src={url} alt={images[index]?.name || '配图预览'} /></li>)}
        </ul>}
        <button className="news-listen" disabled={busy || !accountId} type="submit">{busy ? '处理中…' : '提交到所选小红书账号'}</button>
      </form>
      {message && <p role="status">{message}</p>}
      {publications.length > 0 && <section>
        <h2 className="font-semibold">最近提交</h2>
        <ul>{publications.map(item => <li key={item.id}>
          {item.title} · {item.creatorId} · {({ preparing: '准备中', submitted: '已提交', pending_review: '待核对', failed: '提交前失败' })[item.status]}
        </li>)}</ul>
      </section>}
    </section>
  );
}

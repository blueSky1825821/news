import { Router } from 'express';
import { createHash } from 'node:crypto';
import multer from 'multer';
import { getDb } from '../db.js';
import { authMiddleware } from '../middleware/auth.js';
import { createXiaohongshuStore } from '../models/xiaohongshu.js';
import { launchWechatBrowser } from '../services/wechatBrowser.js';
import { openXiaohongshuLogin } from '../services/xiaohongshuLogin.js';
import { prepareXiaohongshuNote, readXiaohongshuCreatorId, submitXiaohongshuNote } from '../services/xiaohongshuPublisher.js';

const router = Router();
const logins = new Map();
const activeAccounts = new Set();
const home = 'https://creator.xiaohongshu.com/new/home';
const upload = multer({ limits: { files: 9, fileSize: 5 * 1024 * 1024, fields: 2, fieldSize: 16_384 } });
const store = () => createXiaohongshuStore(getDb());
const handle = fn => (req, res, next) => Promise.resolve().then(() => fn(req, res)).catch(next);

router.use(authMiddleware);
router.get('/accounts', handle((req, res) => res.sendJson(0, 'success', store().listAccounts(req.userId))));
router.get('/publications', handle((req, res) => res.sendJson(0, 'success', store().listPublications(req.userId))));
router.delete('/accounts/:id', handle((req, res) => {
  const id = Number(req.params.id);
  if (activeAccounts.has(id)) return res.status(409).sendJson(409, '账号正在提交笔记');
  store().unbind(req.userId, id);
  res.sendJson(0, 'success');
}));

router.post('/login', handle(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const existing = logins.get(req.userId);
  if (existing?.status === 'starting' || existing?.status === 'scan') {
    return res.sendJson(0, 'success', existing);
  }
  const login = { status: 'starting' };
  logins.set(req.userId, login);
  res.sendJson(0, 'success', login);
  let browser;
  let stage = 'launch_browser';
  try {
    browser = await launchWechatBrowser();
    const page = await browser.newPage();
    stage = 'load_qr';
    const qr = await openXiaohongshuLogin(page, details => console.warn('xiaohongshu.login.qr_attempt_failed', details));
    login.status = 'scan';
    login.image = `data:image/png;base64,${qr.toString('base64')}`;
    stage = 'wait_for_scan';
    await page.waitForURL(`${home}**`, { timeout: 120_000 });
    stage = 'read_account';
    const creatorId = await readXiaohongshuCreatorId(page);
    const name = await page.locator('div.account-name').innerText({ timeout: 10_000 });
    const state = await page.context().storageState();
    const account = store().bind(req.userId, creatorId, name);
    store().saveSession(account.id, state);
    login.status = 'bound';
  } catch (error) {
    console.warn('xiaohongshu.login.failed', { stage, errorName: error.name });
    login.status = 'failed';
    login.message = error.code === 'XHS_PLATFORM_461' ? error.message : stage === 'load_qr' ? '小红书二维码加载失败，请重试' : stage === 'wait_for_scan' ? '扫码超时，请重新扫码' : '小红书账号绑定失败，请重试';
  } finally {
    delete login.image;
    await browser?.close().catch(() => {});
    const timer = setTimeout(() => {
      if (logins.get(req.userId) === login) logins.delete(req.userId);
    }, 60_000);
    timer.unref();
  }
}));

router.get('/login', handle((req, res) => {
  res.set('Cache-Control', 'no-store');
  const login = logins.get(req.userId) ?? { status: 'idle' };
  res.sendJson(0, 'success', login);
}));

router.post('/accounts/:id/publications', upload.array('images', 9), handle(async (req, res) => {
  const id = Number(req.params.id);
  const session = store().getSession(req.userId, id);
  if (!session) return res.status(404).sendJson(404, '请先绑定小红书账号');
  const title = String(req.body.title ?? '').trim();
  const body = String(req.body.body ?? '').trim();
  const files = req.files ?? [];
  if (!title || !body || !files.length || files.some(file => !['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype))) {
    return res.status(400).sendJson(400, '请填写标题、正文，并上传 JPG、PNG 或 WebP 图片');
  }
  if (activeAccounts.has(id)) return res.status(409).sendJson(409, '账号正在提交笔记');
  const draft = JSON.stringify({ title, body, images: files.map(file => createHash('sha256').update(file.buffer).digest('hex')) });
  const draftKey = createHash('sha256').update(draft).digest('hex');
  const publication = store().reserve(req.userId, id, draftKey, draft);
  if (!publication) return res.status(409).sendJson(409, '相同稿件已提交或待核对');
  activeAccounts.add(id);
  let browser;
  let pending = false;
  try {
    browser = await launchWechatBrowser();
    const context = await browser.newContext({ storageState: session.state });
    const accountPage = await context.newPage();
    await accountPage.goto(home, { waitUntil: 'domcontentloaded' });
    if (await readXiaohongshuCreatorId(accountPage) !== session.creatorId) throw new Error('账号身份不一致');
    const page = await context.newPage();
    await prepareXiaohongshuNote(page, {
      title, body, images: files.map(file => ({ name: file.originalname, mimeType: file.mimetype, buffer: file.buffer })),
    });
    const status = await submitXiaohongshuNote(page, {
      expectedCreatorId: session.creatorId,
      accountPage,
      recordPendingReview: () => (pending = store().transition(req.userId, publication.id, 'preparing', 'pending_review')),
    });
    if (status === 'submitted') store().transition(req.userId, publication.id, 'pending_review', 'submitted');
    res.sendJson(0, 'success', { id: publication.id, status });
  } catch {
    if (pending) return res.sendJson(0, 'success', { id: publication.id, status: 'pending_review' });
    store().transition(req.userId, publication.id, 'preparing', 'failed');
    res.status(502).sendJson(502, '提交前失败，请检查小红书登录状态和图文内容');
  } finally {
    await browser?.close().catch(() => {});
    activeAccounts.delete(id);
  }
}));

export default router;

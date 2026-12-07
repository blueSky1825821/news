const creatorOrigin = 'https://creator.xiaohongshu.com';
const publishUrl = `${creatorOrigin}/publish/publish?target=image`;

export async function readXiaohongshuCreatorId(page) {
  if (new URL(page.url()).origin !== creatorOrigin) throw new Error('小红书创作平台未登录');
  const label = await page.getByText(/^小红书账号\s*[:：]\s*\S+/).innerText({ timeout: 10_000 });
  const creatorId = label.match(/^小红书账号\s*[:：]\s*(\S+)\s*$/u)?.[1];
  if (!creatorId) throw new Error('无法识别小红书账号');
  return creatorId;
}

export async function prepareXiaohongshuNote(page, { title, body, images }) {
  if (!title.trim() || !body.trim() || !images.length) throw new Error('请填写标题和正文，并上传图片');
  await page.goto(publishUrl, { waitUntil: 'domcontentloaded' });
  await page.locator('input.upload-input[type="file"]').setInputFiles(images);
  await page.getByText('清空并重新上传', { exact: true }).waitFor({ state: 'visible' });
  await page.getByPlaceholder('填写标题', { exact: true }).fill(title);
  await page.locator('div[role="textbox"].tiptap').fill(body);
  await page.getByRole('button', { name: '发布', exact: true }).waitFor({ state: 'visible' });
}

export async function submitXiaohongshuNote(page, { expectedCreatorId, accountPage, recordPendingReview }) {
  if (page.context() !== accountPage.context() ||
      !expectedCreatorId || await readXiaohongshuCreatorId(accountPage) !== expectedCreatorId) {
    throw new Error('当前小红书账号与目标账号不一致');
  }
  const url = new URL(page.url());
  if (url.origin !== creatorOrigin || url.pathname !== '/publish/publish') {
    throw new Error('小红书发布页面已变更');
  }
  // Persist the lock before any action that might result in a public post.
  if (!await recordPendingReview()) throw new Error('无法锁定小红书投稿');
  try {
    await page.getByRole('button', { name: '发布', exact: true }).click();
    await page.waitForURL(result => result.origin === creatorOrigin && result.pathname === '/publish/success', {
      timeout: 15_000,
    });
    return 'submitted';
  } catch {
    return 'pending_review';
  }
}

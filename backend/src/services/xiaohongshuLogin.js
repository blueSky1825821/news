const origin = 'https://creator.xiaohongshu.com';

export async function openXiaohongshuLogin(page, onRetry = () => {}) {
  let rejectionResponse;
  const observeResponse = response => {
    const url = new URL(response.url());
    if (response.status() === 461 && url.origin === 'https://edith.xiaohongshu.com' &&
        url.pathname === '/api/sns/web/v1/login/qrcode/create') {
      rejectionResponse = response;
    }
  };
  page.on('response', observeResponse);
  try {
    return await loadLoginImage(page, onRetry, () => rejectionResponse);
  } finally {
    page.off('response', observeResponse);
  }
}

async function loadLoginImage(page, onRetry, getRejectionResponse) {
  for (let attempt = 1; ; attempt++) {
    let stage = 'open_page';
    try {
      await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded', timeout: 15_000 });
      if (new URL(page.url()).origin !== origin) throw new Error('Unexpected login origin');
      stage = 'open_qr_panel';
      await page.locator('img.css-wemwzq').click({ timeout: 10_000 });
      await page.getByText('APP扫一扫登录', { exact: true }).waitFor({ timeout: 10_000 });
      stage = 'load_qr_image';
      const image = page.locator('img.css-1lhmg90');
      await image.evaluate(img => img.decode(), undefined, { timeout: 10_000 });
      return await image.screenshot({ timeout: 10_000 });
    } catch (error) {
      const rejection = getRejectionResponse();
      if (rejection) {
        const result = await rejection.json().catch(() => null);
        const networkAtRisk = result?.code === 300012;
        onRetry({ attempt, stage, errorName: 'PlatformResponse461', platformCode: networkAtRisk ? 300012 : undefined });
        const message = networkAtRisk
          ? '小红书判定当前服务器网络存在风险（300012），请在可信网络下使用小红书创作服务平台。'
          : '小红书拒绝了服务器的扫码请求（HTTP 461）';
        throw Object.assign(new Error(message), { code: 'XHS_PLATFORM_461' });
      }
      onRetry({ attempt, stage, errorName: error.name });
      if (attempt === 3) throw new Error(`小红书二维码加载失败（${stage}）`);
    }
  }
}

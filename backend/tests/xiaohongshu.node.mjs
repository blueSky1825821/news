import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { initSchema } from '../src/db.js';
import { createXiaohongshuStore } from '../src/models/xiaohongshu.js';
import { submitXiaohongshuNote } from '../src/services/xiaohongshuPublisher.js';
import { openXiaohongshuLogin } from '../src/services/xiaohongshuLogin.js';

test('a rejection from QR creation stops retries and removes the response listener', async () => {
  let listener;
  let attempts = 0;
  const page = {
    on: (_, callback) => { listener = callback; },
    off: (_, callback) => { assert.equal(listener, callback); listener = undefined; },
    goto: async () => { attempts++; },
    url: () => 'https://creator.xiaohongshu.com/',
    locator: () => ({
      click: async () => listener({
        status: () => 461,
        url: () => 'https://edith.xiaohongshu.com/api/sns/web/v1/login/qrcode/create',
        json: async () => ({ code: 300012 }),
      }),
      evaluate: async () => { throw new Error('No QR image'); },
    }),
    getByText: () => ({ waitFor: async () => {} }),
  };
  await assert.rejects(openXiaohongshuLogin(page), { code: 'XHS_PLATFORM_461', message: /服务器网络存在风险/ });
  assert.equal(attempts, 1);
  assert.equal(listener, undefined);
});

test('publishing verifies the account and locks before clicking, then handles a missing receipt', async () => {
  const context = {};
  const events = [];
  const origin = 'https://creator.xiaohongshu.com';
  const accountPage = {
    context: () => context,
    url: () => origin,
    getByText: () => ({ innerText: async () => '小红书账号： creator-id' }),
  };
  const page = {
    context: () => context,
    url: () => `${origin}/publish/publish?target=image`,
    getByRole: () => ({ click: async () => events.push('click') }),
    waitForURL: async predicate => {
      assert.equal(predicate(new URL('https://example.com/publish/success')), false);
      throw new Error('Timed out');
    },
  };
  const options = {
    accountPage,
    recordPendingReview: async () => { events.push('lock'); return true; },
  };
  await assert.rejects(submitXiaohongshuNote(page, { ...options, expectedCreatorId: 'another-id' }), /账号不一致/);
  assert.deepEqual(events, []);
  assert.equal(await submitXiaohongshuNote(page, { ...options, expectedCreatorId: 'creator-id' }), 'pending_review');
  assert.deepEqual(events, ['lock', 'click']);
});

test('accounts are isolated and uncertain submissions retain their lock', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initSchema(db);
    db.exec("INSERT INTO users (id, email, passwordHash) VALUES (1, 'one@example.com', 'hash'), (2, 'two@example.com', 'hash')");
    const store = createXiaohongshuStore(db);
    const account = store.bind(1, 'creator-id', '测试账号');
    store.saveSession(account.id, { cookies: [], origins: [] });
    assert.equal(store.getSession(2, account.id), undefined);
    assert.equal(store.getSession(1, account.id).creatorId, 'creator-id');
    assert.deepEqual(store.listAccounts(2), []);
    assert.equal(store.reserve(2, account.id, 'draft', '{}'), null);
    const publication = store.reserve(1, account.id, 'draft', '{}');
    assert.equal(publication.status, 'preparing');
    assert.equal(store.transition(1, publication.id, 'preparing', 'pending_review'), true);
    assert.equal(store.transition(2, publication.id, 'pending_review', 'failed'), false);
    assert.equal(store.reserve(1, account.id, 'draft', '{}'), null);
    assert.equal(store.listPublications(1)[0].status, 'pending_review');
    assert.deepEqual(store.listPublications(2), []);
    store.unbind(1, account.id);
    assert.equal(store.getSession(1, account.id), undefined);
  } finally {
    db.close();
  }
});

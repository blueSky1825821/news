export function createXiaohongshuStore(db) {
  const accountFields = 'id, creatorId, name';
  const allowedTransitions = {
    preparing: new Set(['pending_review', 'failed']),
    pending_review: new Set(['submitted', 'failed']),
  };

  return {
    bind(userId, creatorId, name) {
      return db.prepare(`
        INSERT INTO xiaohongshu_accounts (userId, creatorId, name) VALUES (?, ?, ?)
        ON CONFLICT(userId, creatorId) DO UPDATE SET name = excluded.name
        RETURNING ${accountFields}
      `).get(userId, creatorId, name);
    },
    listAccounts(userId) {
      return db.prepare(`
        SELECT ${accountFields} FROM xiaohongshu_accounts WHERE userId = ? ORDER BY id
      `).all(userId);
    },
    listPublications(userId) {
      return db.prepare(`
        SELECT id, creatorId, json_extract(draft, '$.title') AS title, status, createdAt
        FROM xiaohongshu_publications WHERE userId = ? ORDER BY id DESC LIMIT 30
      `).all(userId);
    },
    saveSession(accountId, state) {
      db.prepare('INSERT OR REPLACE INTO xiaohongshu_sessions VALUES (?, ?)').run(accountId, JSON.stringify(state));
    },
    getSession(userId, accountId) {
      const row = db.prepare(`
        SELECT creatorId, state FROM xiaohongshu_accounts JOIN xiaohongshu_sessions
        ON accountId = id WHERE userId = ? AND id = ?
      `).get(userId, accountId);
      return row && { creatorId: row.creatorId, state: JSON.parse(row.state) };
    },
    unbind(userId, accountId) {
      db.prepare('DELETE FROM xiaohongshu_accounts WHERE userId = ? AND id = ?').run(userId, accountId);
    },
    reserve(userId, accountId, draftKey, draft) {
      return db.prepare(`
        INSERT INTO xiaohongshu_publications (userId, creatorId, draftKey, draft, status)
        SELECT userId, creatorId, ?, ?, 'preparing' FROM xiaohongshu_accounts
        WHERE userId = ? AND id = ?
        ON CONFLICT DO NOTHING
        RETURNING id, status
      `).get(draftKey, draft, userId, accountId) ?? null;
    },
    transition(userId, publicationId, from, to) {
      if (!Object.hasOwn(allowedTransitions, from) || !allowedTransitions[from].has(to)) return false;
      const result = db.prepare(`
        UPDATE xiaohongshu_publications SET status = ? WHERE userId = ? AND id = ? AND status = ?
      `).run(to, userId, publicationId, from);
      return result.changes === 1;
    },
  };
}

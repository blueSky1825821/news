export default function MobileNewsPagination({ sentinel, hasMore, failed, loading, retry }) {
  if (!hasMore) return null;
  return (
    <div ref={sentinel} className="min-h-8 py-3 text-center text-sm">
      {failed ? (
        <button type="button" className="news-listen" onClick={retry}>加载下一页失败，重试</button>
      ) : loading && <p role="status">正在加载下一页…</p>}
    </div>
  );
}

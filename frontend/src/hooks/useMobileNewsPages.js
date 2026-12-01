import { useEffect, useRef, useState, useSyncExternalStore } from 'react';

const phoneQuery = '(max-width: 700px)';
const empty = [];

function subscribe(callback) {
  const query = window.matchMedia(phoneQuery);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

export default function useMobileNewsPages(baseArticles, pagination, loadPage) {
  const isPhone = useSyncExternalStore(subscribe, () => window.matchMedia(phoneQuery).matches);
  const [batch, setBatch] = useState(null);
  const [failure, setFailure] = useState(null);
  const [pending, setPending] = useState(null);
  const sentinel = useRef(null);
  const current = pagination && batch?.base === baseArticles ? batch : null;
  const page = current?.page ?? pagination?.page;
  const totalPages = current?.totalPages ?? pagination?.totalPages;
  const failed = failure === baseArticles;
  const hasMore = isPhone && page < totalPages;

  useEffect(() => {
    if (!hasMore || failed || !sentinel.current) return;
    const controller = new AbortController();
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      observer.disconnect();
      setPending({ base: baseArticles, signal: controller.signal });
      loadPage(page + 1, controller.signal).then((data) => {
        if (controller.signal.aborted) return;
        const seen = new Set([...baseArticles, ...(current?.items ?? empty)].map(({ id }) => id));
        const next = (data.items ?? empty).filter(({ id }) => {
          if (seen.has(id)) return false;
          seen.add(id);
          return true;
        });
        setBatch({
          base: baseArticles,
          items: [...(current?.items ?? empty), ...next],
          page: page + 1,
          totalPages: data.pagination?.totalPages ?? totalPages
        });
      }).catch(() => {
        if (!controller.signal.aborted) setFailure(baseArticles);
      }).finally(() => {
        if (!controller.signal.aborted) setPending(null);
      });
    });
    observer.observe(sentinel.current);
    return () => {
      observer.disconnect();
      controller.abort();
    };
  }, [baseArticles, current, failed, hasMore, loadPage, page, totalPages]);

  return {
    isPhone,
    items: isPhone ? current?.items ?? empty : empty,
    sentinel,
    hasMore,
    failed,
    loading: pending?.base === baseArticles && !pending.signal.aborted,
    retry: () => setFailure(null)
  };
}

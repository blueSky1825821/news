import React from 'react';

import { Link } from 'react-router-dom';

export default function AutoPlayBar({ currentIndex, total, title, isPlaying, isLoadingArticle, isLoadingPage, hasMore, mode, notice, onChangeMode, onPause, onResume, onNext, onStop }) {
  if (total === 0) return null;

  return (
    <section aria-label="语音播放器" className="news-player sticky bottom-0 z-50 border-t px-4 pt-3 shadow-lg">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 flex-1 basis-full sm:basis-64" role="status">
          {title && <p className="news-player-title text-sm font-medium">{title}</p>}
          <p className="news-player-progress text-sm">
            第 {currentIndex + 1} 条{hasMore ? '' : ` / 共 ${total} 条`}
            {isLoadingPage ? <span className="ml-2">正在加载后续新闻…</span>
              : isLoadingArticle && <span className="ml-2">正在加载全文…</span>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {mode && (
            <select className="news-action" aria-label="切换播报内容" value={mode} disabled={isLoadingPage}
              onChange={(event) => onChangeMode(event.target.value)}>
              <option value="title">仅标题</option>
              <option value="summary">标题和摘要</option>
              <option value="full">全文</option>
            </select>
          )}
          {mode && <Link to="/settings?tab=tts" className="news-listen">音色与语速</Link>}
          {isPlaying ? (
            <button
              onClick={onPause}
              className="rounded-md bg-amber-500 px-3 py-1.5 text-sm font-medium text-white hover:bg-amber-600"
            >
              暂停
            </button>
          ) : (
            <button
              onClick={onResume}
              className="rounded-md bg-green-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-green-700"
            >
              继续
            </button>
          )}
          <button
            onClick={onNext}
            disabled={isLoadingPage || (!hasMore && currentIndex + 1 >= total)}
            className="rounded-md bg-blue-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
          >
            下一条
          </button>
          <button
            onClick={onStop}
            className="rounded-md bg-red-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-red-700"
          >
            停止
          </button>
        </div>
      </div>
      {notice && <p className="mx-auto mt-1 max-w-5xl text-sm" role="status">{notice}</p>}
    </section>
  );
}

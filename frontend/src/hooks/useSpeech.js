import { useCallback, useEffect, useRef, useState } from 'react';

import { NEWS_RATE, resolveSpeechVoices, speechSegments, speechText } from '../services/speech.js';

function formatSpeechText({ title, summary, content, sourceName, publishedAt, mode }) {
  if (mode === 'title') return title || '';

  let body = '';
  if (mode === 'full' && content) {
    body = speechText(content);
  } else {
    body = summary ? speechText(summary) : speechText(content);
  }

  const metaParts = [];
  if (sourceName) metaParts.push(sourceName);
  if (publishedAt) {
    try {
      const d = new Date(publishedAt);
      if (!Number.isNaN(d.getTime())) {
        metaParts.push(d.toLocaleString('zh-CN', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
      }
    } catch {
      // ignore
    }
  }

  const meta = metaParts.length > 0 ? metaParts.join('，') + '\n' : '';
  return `${meta}${title || ''}\n${body}`;
}

export function useSpeech(options = {}) {
  const { rate = NEWS_RATE, pitch = 1.0, voiceURI = '', englishVoiceURI = '' } = options;

  const [isSupported, setIsSupported] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [total, setTotal] = useState(0);
  const [voices, setVoices] = useState([]);
  const [playbackError, setPlaybackError] = useState('');
  const [isLoadingArticle, setIsLoadingArticle] = useState(false);
  const [isLoadingPage, setIsLoadingPage] = useState(false);

  const playbackRef = useRef(null);
  const queueRef = useRef([]);
  const loadMoreRef = useRef(null);
  const currentIndexRef = useRef(0);
  const optionsRef = useRef({ rate, pitch, voiceURI, englishVoiceURI });

  useEffect(() => {
    optionsRef.current = { rate, pitch, voiceURI, englishVoiceURI };
  }, [rate, pitch, voiceURI, englishVoiceURI]);

  useEffect(() => {
    if (!('speechSynthesis' in window)) return;
    setIsSupported(true);

    const loadVoices = () => {
      const available = window.speechSynthesis.getVoices() || [];
      setVoices(available);
    };

    loadVoices();
    window.speechSynthesis.addEventListener('voiceschanged', loadVoices);
    return () => {
      window.speechSynthesis.removeEventListener('voiceschanged', loadVoices);
    };
  }, []);

  const cancelPlayback = useCallback(() => {
    const playback = playbackRef.current;
    playbackRef.current = null;
    playback?.controller?.abort();
    window.speechSynthesis?.cancel();
  }, []);

  const playNext = useCallback(() => {
    setIsLoadingArticle(false);
    setIsLoadingPage(false);
    const index = currentIndexRef.current;
    const item = queueRef.current[index];
    if (item === undefined) {
      if (loadMoreRef.current) {
        const controller = new AbortController();
        const playback = { controller, paused: false, startPending: null };
        playbackRef.current = playback;
        setIsLoadingPage(true);
        loadMoreRef.current(controller.signal).then(({ items, hasMore }) => {
          if (playbackRef.current !== playback) return;
          if (!hasMore) loadMoreRef.current = null;
          queueRef.current = queueRef.current.concat(items);
          if (items.length) setTotal(queueRef.current.length);
          const continuePlayback = () => {
            if (items.length) setCurrentIndex(index);
            playNext();
          };
          if (items.length && playback.paused) playback.startPending = continuePlayback;
          else continuePlayback();
        }).catch(() => {
          if (playbackRef.current !== playback) return;
          loadMoreRef.current = null;
          setPlaybackError('无法加载后续新闻，请重新开始连续播报。');
          playNext();
        });
        return;
      }
      playbackRef.current = null;
      setIsPlaying(false);
      setTotal(0);
      return;
    }

    const synth = window.speechSynthesis;
    const playback = { utterance: null, controller: null, paused: false, startPending: null };
    playbackRef.current = playback;

    function fail(message) {
      if (playbackRef.current !== playback) return;
      playbackRef.current = null;
      setIsPlaying(false);
      setTotal(0);
      setPlaybackError(message);
    }

    function advance() {
      if (playbackRef.current !== playback) return;
      if (playback.paused) {
        playback.startPending = advance;
        return;
      }

      currentIndexRef.current = index + 1;
      if (currentIndexRef.current < queueRef.current.length) {
        setCurrentIndex(currentIndexRef.current);
      }
      playNext();
    }

    function start(resolvedItem) {
      if (playbackRef.current !== playback) return;
      if (playback.paused) {
        playback.startPending = () => start(resolvedItem);
        return;
      }
      playback.startPending = null;

      const { rate, pitch, voiceURI, englishVoiceURI } = optionsRef.current;
      const available = resolveSpeechVoices(synth.getVoices(), voiceURI, englishVoiceURI);
      const text = typeof resolvedItem === 'string' ? resolvedItem : formatSpeechText(resolvedItem);
      const segments = speechSegments(text, available.english);
      let segmentIndex = 0;

      function speakSegment() {
        if (playbackRef.current !== playback) return;
        const segment = segments[segmentIndex++];
        if (!segment) {
          if (typeof resolvedItem !== 'string') resolvedItem.onEnd?.();
          advance();
          return;
        }

        const voice = segment.lang === 'en-US' ? available.english : available.chinese;
        const utterance = new SpeechSynthesisUtterance(segment.text);
        utterance.lang = voice?.lang || segment.lang;
        utterance.rate = rate;
        utterance.pitch = pitch;
        if (voice) utterance.voice = voice;
        utterance.onend = speakSegment;
        utterance.onerror = () => fail('语音播报失败，请重试或更换音色。');
        playback.utterance = utterance;
        synth.speak(utterance);
      }

      speakSegment();
    }

    if (item.load) {
      playback.controller = new AbortController();
      setIsLoadingArticle(true);
      item.load(playback.controller.signal).then(resolved => {
        if (playbackRef.current !== playback) return;
        setIsLoadingArticle(false);
        start(resolved);
      }, err => {
        if (playbackRef.current !== playback) return;
        setIsLoadingArticle(false);
        setPlaybackError(err.message || '无法加载全文，请重试。');
        advance();
      });
    } else {
      start(item);
    }
  }, []);

  const playQueue = useCallback((items, startIndex = 0, loadMore = null) => {
    if (!isSupported || !items?.[startIndex]) return;
    cancelPlayback();
    setPlaybackError('');
    queueRef.current = items;
    loadMoreRef.current = loadMore;
    currentIndexRef.current = startIndex;
    setCurrentIndex(startIndex);
    setTotal(items.length);
    setIsPlaying(true);
    window.speechSynthesis.resume();
    playNext();
  }, [cancelPlayback, isSupported, playNext]);

  const playSingle = useCallback((item) => {
    if (item) playQueue([item]);
  }, [playQueue]);

  const pause = useCallback(() => {
    if (!playbackRef.current) return;
    playbackRef.current.paused = true;
    window.speechSynthesis.pause();
    setIsPlaying(false);
  }, []);

  const resume = useCallback(() => {
    const playback = playbackRef.current;
    if (!playback) return;
    playback.paused = false;
    window.speechSynthesis.resume();
    setIsPlaying(true);
    playback.startPending?.();
  }, []);

  const stop = useCallback(() => {
    cancelPlayback();
    queueRef.current = [];
    loadMoreRef.current = null;
    setIsLoadingArticle(false);
    setIsLoadingPage(false);
    currentIndexRef.current = 0;
    setCurrentIndex(0);
    setTotal(0);
    setIsPlaying(false);
  }, [cancelPlayback]);

  const next = useCallback(() => {
    const index = currentIndexRef.current + 1;
    if (!playbackRef.current || currentIndexRef.current >= queueRef.current.length
      || (index >= queueRef.current.length && !loadMoreRef.current)) return;
    cancelPlayback();
    currentIndexRef.current = index;
    if (index < queueRef.current.length) setCurrentIndex(index);
    setIsPlaying(true);
    window.speechSynthesis.resume();
    playNext();
  }, [cancelPlayback, playNext]);

  useEffect(() => cancelPlayback, [cancelPlayback]);

  return {
    isSupported,
    isPlaying,
    currentIndex,
    total,
    voices,
    playbackError,
    isLoadingArticle,
    isLoadingPage,
    hasMore: !!loadMoreRef.current,
    playQueue,
    playSingle,
    pause,
    resume,
    stop,
    next
  };
}

export { formatSpeechText };

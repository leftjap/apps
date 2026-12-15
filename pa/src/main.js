import { buildSegmentsFromPauses, compareMetrics, sliceWaveBars } from './audio.js';
import { escapeHtml, renderScriptHtml } from './markup.js';
import { createApiClient, getSavedToken, PA_STORAGE_KEYS, saveToken } from './api.js';
import { createVoiceRecorder, decodeBlobToWavAndMetrics, MAX_RECORD_SEC } from './recorder.js';

function safeGet(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function safeSet(key, val) {
  try { localStorage.setItem(key, val); } catch { /* ignore */ }
}

const CATEGORY_META = {
  pronunciation: { name: '발음', sub: '자음·모음 또렷함' },
  intonation: { name: '억양', sub: '문장 높낮이 흐름' },
  stress: { name: '강세', sub: '강조 단어·음절' },
  pause: { name: '끊어읽기', sub: '쉬는 위치와 길이' },
  tone: { name: '톤', sub: '목소리 음색·안정감' },
  speed: { name: '속도', sub: '말하는 빠르기' },
  volume: { name: '성량', sub: '목소리 크기·강약' },
};

const state = {
  lang: 'en',
  aiEnabled: false,
  rubrics: {},
  scripts: [],
  activeScript: null,
  attempts: [],
  activeAttempt: null,
  coachAttempt: null,
  coachHighlightOn: true,
  pendingDraft: null,
  lastUploadedDraft: null,
  errorSaveDraft: null,
  pollTimer: 0,
  pollGen: 0,
  evalGen: 0,
  loadTimerId: 0,
  loadStartedAt: 0,
  segmentStopAt: null,
  programmaticSeek: false,
  playbackRate: 1.0,
  compareMode: safeGet('pa:compareMode', 'sequential') === 'dual' ? 'dual' : 'sequential',
  returnToResultAfterUnlock: false,
  stoppingRecord: false,
  recordDoneTimer: 0,
};

const $ = (id) => document.getElementById(id);
const recorder = createVoiceRecorder();

// Compare playback controller (sequential HTMLAudio or dual-channel Web Audio stereo panner)
const compareCtrl = {
  gen: 0,
  activeKey: null, // 'full' or 'seg-N'
  rafId: 0,
  gapTimer: 0,
  audioCtx: null,
  sources: [],
  bufferCache: new Map(), // cacheKey -> Promise<AudioBuffer> (LRU max 2)
  cleanups: [],
  onStopUi: null,
};

const api = createApiClient({
  onUnauthorized(msg) {
    stopPolling();
    stopLoadTimer();
    stopComparePlayback();
    const keepPending = Boolean(state.activeScript && state.pendingDraft);
    if (keepPending) {
      state.returnToResultAfterUnlock = true;
      pauseAllAudio();
      showView('lock');
      $('lock-error').textContent = `${msg} (재인증 후 방금 녹음한 분석을 이어서 진행합니다)`;
    } else {
      resetSession();
      showView('lock');
      $('lock-error').textContent = msg;
    }
  },
});

function formatTime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

function formatShortTime(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function formatDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function isSameLocalDay(isoA, isoB) {
  try {
    const a = new Date(isoA);
    const b = new Date(isoB);
    return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  } catch {
    return false;
  }
}

function showView(name) {
  if (name !== 'result') {
    disposeCompareAudio();
  }
  $('view-lock').hidden = name !== 'lock';
  $('view-list').hidden = name !== 'list';
  $('view-practice').hidden = name !== 'practice';
  $('view-result').hidden = name !== 'result';
  try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch { window.scrollTo(0, 0); }
}

function stopPolling() {
  state.pollGen += 1;
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = 0;
  }
}

function stopLoadTimer() {
  if (state.loadTimerId) {
    clearInterval(state.loadTimerId);
    state.loadTimerId = 0;
  }
}

function startLoadTimer() {
  stopLoadTimer();
  state.loadStartedAt = Date.now();
  const el = $('load-timer');
  if (el) el.textContent = '0:00';
  state.loadTimerId = setInterval(() => {
    const sec = Math.floor((Date.now() - state.loadStartedAt) / 1000);
    if (el) el.textContent = formatShortTime(sec);
  }, 500);
}

function pauseAllAudio(clearSrc = false) {
  stopComparePlayback();
  state.segmentStopAt = null;
  setModelPlaying(false);
  for (const el of document.querySelectorAll('audio')) {
    try {
      el.pause();
      if (clearSrc) {
        el.removeAttribute('src');
        el.load();
      }
    } catch {
      // ignore
    }
  }
}

function revokeDraft(draft) {
  if (draft?.playbackUrl) {
    try { URL.revokeObjectURL(draft.playbackUrl); } catch { /* ignore */ }
  }
}

function clearPendingDraft() {
  revokeDraft(state.pendingDraft);
  state.pendingDraft = null;
}

function clearLastUploadedDraft() {
  if (state.lastUploadedDraft?.attemptId) {
    compareCtrl.bufferCache.delete(`user:${state.lastUploadedDraft.attemptId}`);
  }
  revokeDraft(state.lastUploadedDraft);
  state.lastUploadedDraft = null;
}

function setPlaybackAudioSession() {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch {
    // ignore unsupported browsers
  }
}

function disposeCompareAudio() {
  stopComparePlayback();
  compareCtrl.bufferCache.clear();
  if (compareCtrl.audioCtx) {
    const c = compareCtrl.audioCtx;
    compareCtrl.audioCtx = null;
    c.close().catch(() => {});
  }
}

function setModelPlaying(isPlaying) {
  const card = document.querySelector('.model-card');
  if (card) card.dataset.playing = isPlaying ? 'true' : 'false';
}

function setRecordState(mode, label) {
  const btn = $('btn-record');
  if (!btn) return;
  if (state.recordDoneTimer) {
    clearTimeout(state.recordDoneTimer);
    state.recordDoneTimer = 0;
  }
  btn.dataset.state = mode;
  btn.classList.toggle('recording', mode === 'recording');
  if (label !== undefined) btn.textContent = label;
  const uploadInput = $('file-upload-input');
  if (uploadInput) uploadInput.disabled = mode === 'recording' || mode === 'converting';
  if (mode !== 'recording') {
    btn.style.setProperty('--rec-level', '0');
    $('level-fill').style.inlineSize = '0%';
  }
  if (mode === 'done') {
    state.recordDoneTimer = setTimeout(() => {
      state.recordDoneTimer = 0;
      if (!recorder.isRecording() && $('btn-record')?.dataset.state === 'done') {
        setRecordState('idle', '녹음 시작');
      }
    }, 1500);
  }
}

function resetRecordButtonUi() {
  const btn = $('btn-record');
  if (!btn) return;
  setRecordState('idle', '녹음 시작');
  btn.disabled = false;
}

function resetSession() {
  state.evalGen += 1;
  stopPolling();
  stopLoadTimer();
  disposeCompareAudio();
  recorder.cancel().catch(() => {});
  resetRecordButtonUi();
  pauseAllAudio(true);
  clearPendingDraft();
  clearLastUploadedDraft();
  state.errorSaveDraft = null;
  state.scripts = [];
  state.attempts = [];
  state.activeScript = null;
  state.activeAttempt = null;
  state.coachAttempt = null;
  state.coachHighlightOn = true;
  state.rubrics = {};
  state.returnToResultAfterUnlock = false;
  $('script-list').innerHTML = '';
  $('script-segments').innerHTML = '';
  $('history-list').innerHTML = '';
  $('result-done-root').innerHTML = '';
  $('coach-ribbon').hidden = true;
  $('view-practice').classList.remove('is-coach-off');
}

function setupDialogLightDismiss() {
  if ('closedBy' in HTMLDialogElement.prototype) return;
  const outside = (e, dialog) => {
    const r = dialog.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
    dialog.addEventListener('pointerup', (e) => {
      if (pressedOutside && outside(e, dialog)) dialog.close();
    });
  }
}

// ---------- SVG Wave Renderer ----------
function buildWaveSvgInner(values, width = 240, height = 48, barCount = 60) {
  const src = Array.isArray(values) && values.length ? values : new Array(barCount).fill(0.08);
  const n = Math.max(8, barCount);
  const gap = 1.6;
  const barW = Math.max(1.4, (width - gap * (n - 1)) / n);
  const rects = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.min(src.length - 1, Math.floor((i * src.length) / n));
    const v = Math.max(0, Math.min(1, Number(src[idx]) || 0));
    const h = Math.max(3, Math.round(v * (height - 4)));
    const x = Number((i * (barW + gap)).toFixed(2));
    const y = Number(((height - h) / 2).toFixed(2));
    const opacity = v < 0.14 ? '0.28' : '1';
    rects.push(`<rect x="${x}" y="${y}" width="${barW.toFixed(2)}" height="${h}" rx="1.2" opacity="${opacity}"/>`);
  }
  return rects.join('');
}

function describeSpeedDelta(cmp) {
  if (!cmp || !cmp.hasSpeech) return '음성 미감지';
  if (cmp.isPartial) return '일부 구간 녹음';
  if (cmp.durationRatioPct === null || cmp.durationRatioPct === undefined) return '비교 불가';
  const diff = cmp.durationRatioPct - 100;
  if (Math.abs(diff) <= 4) return '기준과 거의 동일';
  return diff > 0 ? `기준보다 ${diff}% 느림` : `기준보다 ${Math.abs(diff)}% 빠름`;
}

function getLevelFromSim(sim) {
  const n = Number(sim);
  if (!Number.isFinite(n)) return 'mid';
  if (n >= 85) return 'high';
  if (n >= 70) return 'mid';
  return 'low';
}

// ---------- Compare Playback Engine (Sequential + Dual-Channel Stereo) ----------
function stopComparePlayback() {
  compareCtrl.gen += 1;
  compareCtrl.activeKey = null;
  if (compareCtrl.rafId) {
    cancelAnimationFrame(compareCtrl.rafId);
    compareCtrl.rafId = 0;
  }
  if (compareCtrl.gapTimer) {
    clearTimeout(compareCtrl.gapTimer);
    compareCtrl.gapTimer = 0;
  }
  for (const src of compareCtrl.sources) {
    try { src.stop(); } catch { /* ignore */ }
    try { src.disconnect(); } catch { /* ignore */ }
  }
  compareCtrl.sources = [];
  for (const fn of compareCtrl.cleanups) {
    try { fn(); } catch { /* ignore */ }
  }
  compareCtrl.cleanups = [];
  state.segmentStopAt = null;
  const modelEl = $('model-audio');
  const userEl = $('user-audio-engine');
  try { modelEl?.pause(); } catch { /* ignore */ }
  try { userEl?.pause(); } catch { /* ignore */ }
  if (typeof compareCtrl.onStopUi === 'function') {
    const fn = compareCtrl.onStopUi;
    compareCtrl.onStopUi = null;
    try { fn(); } catch { /* ignore */ }
  }
}

async function getDecodedAudioBuffer(cacheKey, url, fallbackBlob = null) {
  if (!url && !fallbackBlob) throw new Error('재생할 음원이 없습니다.');
  if (compareCtrl.bufferCache.has(cacheKey)) {
    const hit = compareCtrl.bufferCache.get(cacheKey);
    compareCtrl.bufferCache.delete(cacheKey);
    compareCtrl.bufferCache.set(cacheKey, hit);
    return await hit;
  }
  if (!compareCtrl.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) throw new Error('이 브라우저는 동시 재생을 지원하지 않습니다.');
    compareCtrl.audioCtx = new Ctx();
  }
  const ctx = compareCtrl.audioCtx;
  const promise = (async () => {
    let arrBuf;
    if (fallbackBlob) {
      arrBuf = await fallbackBlob.arrayBuffer();
    } else {
      const res = await fetch(url);
      if (!res.ok) throw new Error('음원을 불러오지 못했습니다.');
      arrBuf = await res.arrayBuffer();
    }
    return await ctx.decodeAudioData(arrBuf);
  })();

  if (compareCtrl.bufferCache.size >= 2) {
    const oldest = compareCtrl.bufferCache.keys().next().value;
    if (oldest !== undefined) compareCtrl.bufferCache.delete(oldest);
  }
  compareCtrl.bufferCache.set(cacheKey, promise);
  try {
    return await promise;
  } catch (err) {
    if (compareCtrl.bufferCache.get(cacheKey) === promise) {
      compareCtrl.bufferCache.delete(cacheKey);
    }
    throw err;
  }
}

function seekAndPlayAudio(audioEl, startSec, onError) {
  const s = Math.max(0, Number(startSec) || 0);
  audioEl.defaultPlaybackRate = 1.0;
  audioEl.playbackRate = 1.0;
  const handleErr = (e) => {
    if (typeof onError === 'function') onError(e);
  };
  audioEl.addEventListener('error', handleErr, { once: true });
  compareCtrl.cleanups.push(() => audioEl.removeEventListener('error', handleErr));

  const startPlay = () => {
    const p = audioEl.play();
    if (p && typeof p.then === 'function') {
      p.catch((e) => handleErr(e));
    }
  };

  if (audioEl.readyState >= 1) {
    state.programmaticSeek = true;
    try { audioEl.currentTime = s; } catch { /* ignore */ }
    setTimeout(() => { state.programmaticSeek = false; }, 150);
    startPlay();
  } else {
    const onMeta = () => {
      state.programmaticSeek = true;
      try { audioEl.currentTime = s; } catch { /* ignore */ }
      setTimeout(() => { state.programmaticSeek = false; }, 150);
      audioEl.playbackRate = 1.0;
    };
    audioEl.addEventListener('loadedmetadata', onMeta, { once: true });
    compareCtrl.cleanups.push(() => audioEl.removeEventListener('loadedmetadata', onMeta));
    startPlay();
  }
}

async function startComparePlayback({
  key,
  mode,
  modelCacheKey,
  userCacheKey,
  modelUrl,
  userUrl,
  userBlob,
  modelStart,
  modelEnd,
  userStart,
  userEnd,
  containerEl,
  modelTrackEl,
  userTrackEl,
  modelHeadEl,
  userHeadEl,
  playBtnEl,
  playIdleHtml,
  statusEl,
  timeEl,
}) {
  // Toggle off if already playing same key
  if (compareCtrl.activeKey === key) {
    stopComparePlayback();
    return;
  }
  stopComparePlayback();
  setPlaybackAudioSession();
  const gen = ++compareCtrl.gen;
  compareCtrl.activeKey = key;

  const resetUi = (preserveStatus = false) => {
    containerEl?.classList.remove('is-playing', 'is-paused');
    modelTrackEl?.classList.remove('is-active');
    userTrackEl?.classList.remove('is-active');
    if (modelHeadEl) modelHeadEl.style.setProperty('--pos', '0%');
    if (userHeadEl) userHeadEl.style.setProperty('--pos', '0%');
    if (playBtnEl) {
      playBtnEl.setAttribute('aria-pressed', 'false');
      playBtnEl.innerHTML = playIdleHtml;
    }
    if (!preserveStatus && statusEl) statusEl.textContent = '';
  };
  compareCtrl.onStopUi = () => resetUi(false);

  containerEl?.classList.add('is-playing');
  if (playBtnEl) {
    playBtnEl.setAttribute('aria-pressed', 'true');
    playBtnEl.innerHTML = '<span aria-hidden="true">■</span> 멈춤';
  }

  const mStart = Math.max(0, Number(modelStart) || 0);
  const mEnd = Math.max(mStart + 0.3, Number(modelEnd) || mStart + 2);
  const uStart = Math.max(0, Number(userStart) || 0);
  const uEnd = Math.max(uStart + 0.3, Number(userEnd) || uStart + 2);
  const hasUser = Boolean((userUrl || userBlob) && uEnd > uStart + 0.08);

  if (mode === 'dual' && hasUser) {
    // Dual-channel simultaneous playback (Left = model, Right = user)
    try {
      if (!compareCtrl.audioCtx) {
        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (!Ctx) throw new Error('이 브라우저는 이어폰 동시 재생을 지원하지 않습니다.');
        compareCtrl.audioCtx = new Ctx();
      }
      if (compareCtrl.audioCtx.state !== 'running') {
        await compareCtrl.audioCtx.resume();
      }
      if (compareCtrl.audioCtx.state !== 'running') {
        throw new Error('오디오 출력이 일시 중단된 상태입니다.');
      }
      if (statusEl) statusEl.textContent = '이어폰 동시 재생 준비 중... (왼쪽: 기준 보이스 · 오른쪽: 내 녹음)';
      const [mBuf, uBuf] = await Promise.all([
        getDecodedAudioBuffer(modelCacheKey || `model:${modelUrl}`, modelUrl),
        getDecodedAudioBuffer(userCacheKey || `user:${userUrl}`, userUrl, userBlob),
      ]);
      if (gen !== compareCtrl.gen || !compareCtrl.audioCtx) return;

      const ctx = compareCtrl.audioCtx;
      if (ctx.state !== 'running') {
        await ctx.resume().catch(() => {});
        if (ctx.state !== 'running') throw new Error('오디오 출력이 중단되었습니다.');
      }
      const mDur = Math.max(0.2, Math.min(mEnd, mBuf.duration) - mStart);
      const uDur = Math.max(0.2, Math.min(uEnd, uBuf.duration) - uStart);
      const maxDur = Math.max(mDur, uDur);

      const mSrc = ctx.createBufferSource();
      mSrc.buffer = mBuf;
      const uSrc = ctx.createBufferSource();
      uSrc.buffer = uBuf;

      if (typeof ctx.createStereoPanner === 'function') {
        const mPan = ctx.createStereoPanner();
        mPan.pan.value = -0.85;
        const uPan = ctx.createStereoPanner();
        uPan.pan.value = 0.85;
        mSrc.connect(mPan).connect(ctx.destination);
        uSrc.connect(uPan).connect(ctx.destination);
      } else {
        mSrc.connect(ctx.destination);
        uSrc.connect(ctx.destination);
      }

      compareCtrl.sources = [mSrc, uSrc];
      const startAt = ctx.currentTime + 0.04;
      const wallStart = performance.now();
      mSrc.start(startAt, Math.min(mStart, Math.max(0, mBuf.duration - 0.1)), mDur);
      uSrc.start(startAt, Math.min(uStart, Math.max(0, uBuf.duration - 0.1)), uDur);

      modelTrackEl?.classList.add('is-active');
      userTrackEl?.classList.add('is-active');
      if (statusEl) statusEl.textContent = '동시 재생 중 · 왼쪽: 기준 보이스 / 오른쪽: 내 녹음';

      const tick = () => {
        if (gen !== compareCtrl.gen) return;
        const wallElapsed = (performance.now() - wallStart) / 1000;
        if (ctx.state !== 'running' || wallElapsed > maxDur + 3) {
          stopComparePlayback();
          return;
        }
        const elapsed = Math.max(0, ctx.currentTime - startAt);
        const mPct = Math.min(100, (elapsed / mDur) * 100);
        const uPct = Math.min(100, (elapsed / uDur) * 100);
        if (modelHeadEl) modelHeadEl.style.setProperty('--pos', `${mPct.toFixed(1)}%`);
        if (userHeadEl) userHeadEl.style.setProperty('--pos', `${uPct.toFixed(1)}%`);
        if (timeEl) timeEl.textContent = `${formatShortTime(elapsed)} / ${formatShortTime(maxDur)}`;
        if (elapsed >= maxDur + 0.08) {
          stopComparePlayback();
          return;
        }
        compareCtrl.rafId = requestAnimationFrame(tick);
      };
      compareCtrl.rafId = requestAnimationFrame(tick);
      return;
    } catch (err) {
      if (gen !== compareCtrl.gen) return;
      const msg = `${err?.message || '동시 재생을 시작하지 못했습니다.'} '연속 비교'로 전환해 다시 눌러 주세요.`;
      compareCtrl.onStopUi = () => resetUi(true);
      stopComparePlayback();
      if (statusEl) statusEl.textContent = msg;
      return;
    }
  }

  // Sequential comparison playback: Model -> 300ms gap -> User
  const modelEl = $('model-audio');
  const userEl = $('user-audio-engine');
  if (modelUrl && modelEl.src !== modelUrl) modelEl.src = modelUrl;
  const resolvedUserSrc = userUrl || '';
  const canPlaySeqUser = Boolean(hasUser && resolvedUserSrc);
  if (canPlaySeqUser && userEl.src !== resolvedUserSrc) userEl.src = resolvedUserSrc;

  const failSequential = (msg) => {
    if (gen !== compareCtrl.gen) return;
    compareCtrl.onStopUi = () => resetUi(true);
    stopComparePlayback();
    if (statusEl) statusEl.textContent = msg;
  };

  let userPhaseStarted = false;

  // Prime userAudio inside the click gesture for iOS Safari autoplay continuity
  if (canPlaySeqUser) {
    try {
      userEl.muted = true;
      const p = userEl.play();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (gen === compareCtrl.gen && !userPhaseStarted) {
            userEl.pause();
            userEl.muted = false;
          }
        }).catch(() => { if (!userPhaseStarted) userEl.muted = false; });
      } else if (!userPhaseStarted) {
        userEl.pause();
        userEl.muted = false;
      }
    } catch {
      userEl.muted = false;
    }
  }

  const mSpan = Math.max(0.2, mEnd - mStart);
  const uSpan = Math.max(0.2, uEnd - uStart);

  const playUserPhase = () => {
    if (gen !== compareCtrl.gen) return;
    userPhaseStarted = true;
    if (!canPlaySeqUser) {
      stopComparePlayback();
      return;
    }
    modelTrackEl?.classList.remove('is-active');
    userTrackEl?.classList.add('is-active');
    if (modelHeadEl) modelHeadEl.style.setProperty('--pos', '100%');
    if (statusEl) statusEl.textContent = '2/2 · 내 녹음 재생 중';
    userEl.muted = false;
    const phaseWallStart = performance.now();
    seekAndPlayAudio(userEl, uStart, () => failSequential('내 녹음 재생을 시작하지 못했습니다. 다시 눌러 주세요.'));

    const tickUser = () => {
      if (gen !== compareCtrl.gen) return;
      const wallElapsed = (performance.now() - phaseWallStart) / 1000;
      if (wallElapsed > uSpan + 8) {
        stopComparePlayback();
        return;
      }
      const cur = Number(userEl.currentTime || 0);
      const pct = Math.max(0, Math.min(100, ((cur - uStart) / uSpan) * 100));
      if (userHeadEl) userHeadEl.style.setProperty('--pos', `${pct.toFixed(1)}%`);
      if (timeEl) timeEl.textContent = `내 녹음 ${formatShortTime(Math.max(0, cur - uStart))} / ${formatShortTime(uSpan)}`;
      if (cur >= uEnd - 0.04 || userEl.ended) {
        userEl.pause();
        stopComparePlayback();
        return;
      }
      compareCtrl.rafId = requestAnimationFrame(tickUser);
    };
    compareCtrl.rafId = requestAnimationFrame(tickUser);
  };

  // Start model phase immediately inside click gesture
  modelTrackEl?.classList.add('is-active');
  userTrackEl?.classList.remove('is-active');
  if (statusEl) statusEl.textContent = canPlaySeqUser ? '1/2 · 기준 보이스 재생 중' : '기준 보이스 재생 중 (이 문장은 미녹음)';
  const modelWallStart = performance.now();
  seekAndPlayAudio(modelEl, mStart, () => failSequential('기준 보이스 재생을 시작하지 못했습니다. 다시 눌러 주세요.'));

  const tickModel = () => {
    if (gen !== compareCtrl.gen) return;
    const wallElapsed = (performance.now() - modelWallStart) / 1000;
    if (wallElapsed > mSpan + 8) {
      stopComparePlayback();
      return;
    }
    const cur = Number(modelEl.currentTime || 0);
    const pct = Math.max(0, Math.min(100, ((cur - mStart) / mSpan) * 100));
    if (modelHeadEl) modelHeadEl.style.setProperty('--pos', `${pct.toFixed(1)}%`);
    if (timeEl) timeEl.textContent = `기준 ${formatShortTime(Math.max(0, cur - mStart))} / ${formatShortTime(mSpan)}`;
    if (cur >= mEnd - 0.04 || modelEl.ended) {
      modelEl.pause();
      if (canPlaySeqUser) {
        if (statusEl) statusEl.textContent = '잠시 후 내 녹음이 이어집니다...';
        compareCtrl.gapTimer = setTimeout(playUserPhase, 300);
      } else {
        stopComparePlayback();
      }
      return;
    }
    compareCtrl.rafId = requestAnimationFrame(tickModel);
  };
  compareCtrl.rafId = requestAnimationFrame(tickModel);
}

// ---------- Script List ----------
function updateAiPill() {
  const pill = $('ai-status-pill');
  if (!pill) return;
  if (state.aiEnabled) {
    pill.textContent = 'AI 평가 활성';
    pill.className = 'pill pill-ok';
  } else {
    pill.textContent = '음향 비교 모드';
    pill.className = 'pill pill-warn';
  }
}

async function loadScripts() {
  const data = await api.getScripts();
  state.scripts = data.scripts || [];
  state.aiEnabled = Boolean(data.aiEnabled);
  state.rubrics = {};
  for (const r of data.rubrics || []) state.rubrics[r.lang] = r;
  updateAiPill();
  renderScriptList();
}

function renderScriptList() {
  const banner = $('list-banner');
  if (!state.aiEnabled) {
    banner.hidden = false;
    banner.textContent = '현재 AI API 키 연결 전입니다. 기준 보이스 듣기·녹음·속도/끊어읽기/성량 파형 비교는 바로 사용할 수 있습니다.';
  } else {
    banner.hidden = true;
  }

  // Show all registered scripts (language tabs are hidden for now)
  const list = state.scripts;
  const el = $('script-list');
  if (!list.length) {
    el.innerHTML = `<div class="card"><p class="muted">등록된 방송문이 아직 없습니다. 상단의 <strong>+ 방송문 추가</strong>로 기준 보이스와 대본을 올려보세요.</p></div>`;
    return;
  }
  el.innerHTML = list
    .map((s) => {
      const latest = s.latest_attempt;
      let badge = '<span class="pill pill-muted">미연습</span>';
      if (latest?.status === 'done' && latest.total_score !== null && Number.isFinite(Number(latest.total_score))) {
        badge = `<span class="pill pill-ok">최근 ${Number(latest.total_score)}점</span>`;
      } else if (latest?.status === 'acoustic_only') {
        badge = '<span class="pill pill-warn">음향 저장됨</span>';
      } else if (latest?.status === 'pending') {
        badge = '<span class="pill pill-warn">분석 중</span>';
      }
      return `
        <button type="button" class="script-item" data-id="${escapeHtml(s.id)}">
          <div class="script-item-top">
            <span class="script-item-title">${escapeHtml(s.title)}</span>
            ${badge}
          </div>
          <div class="script-item-meta">
            <span>${escapeHtml(s.category || '일반')}</span>
            <span>기준 ${formatTime(s.model_duration_sec)}</span>
            <span>연습 ${Number(s.attempt_count || 0)}회</span>
          </div>
        </button>
      `;
    })
    .join('');

  for (const btn of el.querySelectorAll('.script-item')) {
    btn.addEventListener('click', () => {
      const found = state.scripts.find((x) => x.id === btn.dataset.id);
      if (found) openPractice(found);
    });
  }
}

// ---------- Practice View (Script + Re-record Coaching Mode) ----------
function getScriptSegments(script) {
  if (Array.isArray(script?.segments) && script.segments.length) return script.segments;
  return String(script?.script_text || '')
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .map((text, index) => ({ index, text, start_sec: null, end_sec: null }));
}

function getIssuesBySegment(attempt) {
  const map = new Map();
  const issues = Array.isArray(attempt?.feedback?.phrase_issues) ? attempt.feedback.phrase_issues : [];
  for (const iss of issues) {
    const idx = Number(iss.segment_index);
    if (!Number.isInteger(idx) || idx < 0) continue;
    if (!map.has(idx)) map.set(idx, []);
    map.get(idx).push(iss);
  }
  return map;
}

function renderCoachRibbon() {
  const ribbon = $('coach-ribbon');
  const practiceView = $('view-practice');
  const att = state.coachAttempt;
  if (!att || att.script_id !== state.activeScript?.id || att.status !== 'done') {
    ribbon.hidden = true;
    practiceView.classList.remove('is-coach-off');
    return;
  }
  const issueMap = getIssuesBySegment(att);
  const focusCount = issueMap.size;
  ribbon.hidden = false;
  $('cr-score').innerHTML = `직전 <strong>${Number(att.total_score || 0)}</strong>점`;
  $('cr-focus').innerHTML = focusCount > 0 ? `집중 문장 <strong>${focusCount}</strong>` : '전 문장 양호';
  const toggleBtn = $('btn-cr-toggle');
  toggleBtn.hidden = focusCount === 0;
  toggleBtn.textContent = state.coachHighlightOn ? '표시 끄기' : '표시 켜기';
  toggleBtn.setAttribute('aria-pressed', String(!state.coachHighlightOn));
  practiceView.classList.toggle('is-coach-off', !state.coachHighlightOn);
}

function renderSegments(script) {
  const segs = getScriptSegments(script);
  const issueMap =
    state.coachAttempt && state.coachAttempt.script_id === script.id && state.coachAttempt.status === 'done'
      ? getIssuesBySegment(state.coachAttempt)
      : new Map();

  const el = $('script-segments');
  el.innerHTML = segs
    .map((s, i) => {
      const startAttr = Number.isFinite(Number(s.start_sec)) ? String(Number(s.start_sec)) : '';
      const endAttr = Number.isFinite(Number(s.end_sec)) ? String(Number(s.end_sec)) : '';
      const segIssues = issueMap.get(i) || [];
      const hasIssue = segIssues.length > 0;
      const firstIss = segIssues[0];
      const catName = firstIss ? (CATEGORY_META[firstIss.category]?.name || firstIss.category) : '';
      const tipText = firstIss ? (firstIss.tip || firstIss.issue || '') : '';
      const tipHtml = hasIssue && tipText
        ? `<span class="seg-coach-tip" id="tip-${i}">${escapeHtml(catName)} · ${escapeHtml(tipText)}</span>`
        : '';
      return `
        <div class="seg-item-wrap">
          <button type="button" class="seg-btn${hasIssue ? ' has-issue' : ''}" data-idx="${i}" data-start="${startAttr}" data-end="${endAttr}"${hasIssue ? ` aria-describedby="tip-${i}"` : ''}>
            <span class="seg-idx">${i + 1}</span>
            <span class="seg-text">${renderScriptHtml(s.text)}</span>
          </button>
          ${tipHtml}
        </div>
      `;
    })
    .join('');

  for (const btn of el.querySelectorAll('.seg-btn')) {
    btn.addEventListener('click', () => {
      const start = Number(btn.dataset.start);
      const end = Number(btn.dataset.end);
      const audio = $('model-audio');
      if (!btn.dataset.start || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        audio.play().catch(() => {});
        return;
      }
      for (const b of el.querySelectorAll('.seg-btn')) b.classList.remove('active');
      btn.classList.add('active');
      playAudioSlice(audio, start, end);
    });
  }
  renderCoachRibbon();
}

// iOS Safari requires play() synchronously inside the user click gesture.
function playAudioSlice(audioEl, startSec, endSec) {
  const start = Math.max(0, Number(startSec) || 0);
  const end = Math.max(start + 0.5, Number(endSec) || start + 2);
  state.segmentStopAt = { el: audioEl, endSec: end };

  const rate = audioEl === $('model-audio') ? state.playbackRate : 1.0;
  audioEl.defaultPlaybackRate = rate;
  audioEl.playbackRate = rate;

  if (audioEl.readyState >= 1) {
    state.programmaticSeek = true;
    try { audioEl.currentTime = start; } catch { /* ignore */ }
    setTimeout(() => { state.programmaticSeek = false; }, 150);
    audioEl.play().catch(() => {});
  } else {
    const seekOnMeta = () => {
      state.programmaticSeek = true;
      try { audioEl.currentTime = start; } catch { /* ignore */ }
      setTimeout(() => { state.programmaticSeek = false; }, 150);
      audioEl.playbackRate = rate;
    };
    audioEl.addEventListener('loadedmetadata', seekOnMeta, { once: true });
    audioEl.play().catch(() => {});
  }
}

async function openPractice(script, { keepCoach = false } = {}) {
  state.evalGen += 1;
  stopPolling();
  stopLoadTimer();
  disposeCompareAudio();
  const changedScript = state.activeScript?.id !== script.id;
  if (!keepCoach || changedScript) {
    state.coachAttempt = null;
    state.coachHighlightOn = true;
    clearLastUploadedDraft();
  }
  if (changedScript) {
    state.attempts = [];
    state.activeAttempt = null;
  }
  state.activeScript = script;
  state.playbackRate = 1.0;

  $('practice-title').textContent = script.title;
  const m = script.model_metrics || {};
  $('model-meta').textContent = `길이 ${formatTime(script.model_duration_sec)} · 끊어읽기 ${Number(m.pauseCount || 0)}회 (평균 ${Number(m.avgPauseSec || 0).toFixed(2)}초)`;
  $('btn-model-speed').textContent = '1.0x';

  const modelAudio = $('model-audio');
  modelAudio.pause();
  modelAudio.defaultPlaybackRate = 1.0;
  modelAudio.playbackRate = 1.0;
  if (script.model_audio_url) {
    modelAudio.src = script.model_audio_url;
  } else {
    modelAudio.removeAttribute('src');
    modelAudio.load();
  }

  renderSegments(script);
  renderHistory();
  $('rec-timer').textContent = '00:00';
  $('level-fill').style.inlineSize = '0%';

  showView('practice');
  try {
    await loadAttemptsForActiveScript();
  } catch (err) {
    $('history-list').innerHTML = `<p class="error-text">${escapeHtml(err.message || '연습 기록을 불러오지 못했습니다.')}</p>`;
  }
}

async function loadAttemptsForActiveScript() {
  if (!state.activeScript) return;
  const scriptId = state.activeScript.id;
  const data = await api.getAttempts(scriptId);
  if (state.activeScript?.id !== scriptId) return;
  state.attempts = data.attempts || [];
  state.aiEnabled = Boolean(data.aiEnabled);
  updateAiPill();
  renderHistory();
}

function renderHistory() {
  const el = $('history-list');
  $('history-count').textContent = `${state.attempts.length}건`;
  if (!state.attempts.length) {
    el.innerHTML = '<p class="muted small">아직 연습 기록이 없습니다. 아래 녹음 버튼을 눌러 시작해 보세요.</p>';
    return;
  }
  el.innerHTML = state.attempts
    .map((a) => {
      let badge = '<span class="pill pill-warn">음향 저장</span>';
      if (a.status === 'done' && a.total_score !== null && Number.isFinite(Number(a.total_score))) {
        badge = `<span class="pill pill-ok">${Number(a.total_score)}점</span>`;
      } else if (a.status === 'pending') {
        badge = '<span class="pill pill-warn">AI 분석 중</span>';
      } else if (a.status === 'error') {
        badge = '<span class="pill pill-muted">오류</span>';
      }
      return `
        <div class="history-row">
          <button type="button" class="history-main" data-id="${escapeHtml(a.id)}">
            <div><strong>${formatDate(a.created_at)}</strong> · ${formatTime(a.duration_sec)}</div>
            <div class="small muted">${badge}</div>
          </button>
          <button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-del="${escapeHtml(a.id)}">삭제</button>
        </div>
      `;
    })
    .join('');

  for (const btn of el.querySelectorAll('.history-main')) {
    btn.addEventListener('click', () => {
      const found = state.attempts.find((x) => x.id === btn.dataset.id);
      if (found) openResultViewForAttempt(found);
    });
  }
  for (const btn of el.querySelectorAll('[data-del]')) {
    btn.addEventListener('click', async () => {
      if (!confirm('이 연습 기록을 삭제할까요?')) return;
      try {
        await api.deleteAttempt(btn.dataset.del);
        compareCtrl.bufferCache.delete(`user:${btn.dataset.del}`);
        if (state.lastUploadedDraft?.attemptId === btn.dataset.del) {
          clearLastUploadedDraft();
        }
        if (state.activeAttempt?.id === btn.dataset.del) {
          stopPolling();
          state.activeAttempt = null;
        }
        if (state.coachAttempt?.id === btn.dataset.del) {
          state.coachAttempt = null;
          if (state.activeScript) renderSegments(state.activeScript);
        }
        await loadAttemptsForActiveScript();
      } catch (err) {
        alert(err.message || '기록 삭제에 실패했습니다.');
      }
    });
  }
}

// ---------- Dedicated Result / Loading View (V2) ----------
function setLoadingSteps(step) {
  const map = {
    upload: { upload: 'is-active', acoustic: 'is-pending', ai: 'is-pending' },
    acoustic: { upload: 'is-done', acoustic: 'is-active', ai: 'is-pending' },
    ai: { upload: 'is-done', acoustic: 'is-done', ai: 'is-active' },
    error: { upload: 'is-done', acoustic: 'is-done', ai: 'is-pending' },
  };
  const cfg = map[step] || map.upload;
  for (const li of document.querySelectorAll('#load-steps li')) {
    const s = li.dataset.step;
    const cls = cfg[s] || 'is-pending';
    li.className = cls;
    if (cls === 'is-active') li.setAttribute('aria-current', 'step');
    else li.removeAttribute('aria-current');
  }
}

function renderLoadingStageVisuals(script, userMetrics) {
  const mTrack = $('scan-track-model');
  const uTrack = $('scan-track-mine');
  const mSvg = $('scan-wave-model');
  const uSvg = $('scan-wave-mine');

  if (Array.isArray(script?.model_metrics?.rmsTimeline) && script.model_metrics.rmsTimeline.length) {
    mTrack.classList.remove('is-placeholder');
    mSvg.innerHTML = buildWaveSvgInner(script.model_metrics.rmsTimeline, 240, 48, 60);
  } else {
    mTrack.classList.add('is-placeholder');
    mSvg.innerHTML = '';
  }

  if (Array.isArray(userMetrics?.rmsTimeline) && userMetrics.rmsTimeline.length) {
    uTrack.classList.remove('is-placeholder');
    uSvg.innerHTML = buildWaveSvgInner(userMetrics.rmsTimeline, 240, 48, 60);
  } else {
    uTrack.classList.add('is-placeholder');
    uSvg.innerHTML = '';
  }

  const preview = $('acoustic-preview');
  const grid = $('ap-grid');
  if (!userMetrics) {
    preview.hidden = true;
    return;
  }
  const cmp = compareMetrics(script?.model_metrics, userMetrics);
  preview.hidden = false;
  if (!cmp.hasSpeech) {
    grid.innerHTML = `<div class="ap-item" style="--sim:0"><dt>음성 감지</dt><dd>소리가 거의 들리지 않습니다</dd></div>`;
    return;
  }
  const volSim = cmp.isPartial ? null : cmp.volumeSimilarityPct;
  const spdSim = cmp.isPartial ? null : cmp.speedSimilarityPct;
  const pauseSim = cmp.isPartial ? null : cmp.pauseSimilarityPct;
  const speedDesc = describeSpeedDelta(cmp);
  const volText = volSim !== null ? `기준과 ${volSim}%` : cmp.volumeStabilityLabel;
  const pauseText = pauseSim !== null
    ? `기준과 ${pauseSim}% · ${Number(userMetrics.pauseCount || 0)}회`
    : `${Number(userMetrics.pauseCount || 0)}회 끊어읽음`;

  grid.innerHTML = `
    <div class="ap-item" style="--sim:${spdSim ?? 0}"><dt>속도</dt><dd>${escapeHtml(speedDesc)}</dd></div>
    <div class="ap-item" style="--sim:${pauseSim ?? 0}"><dt>끊어읽기</dt><dd>${escapeHtml(pauseText)}</dd></div>
    <div class="ap-item" style="--sim:${volSim ?? 0}"><dt>성량</dt><dd>${escapeHtml(volText)}</dd></div>
  `;
}

function showLoadingError(message, { canRetryUpload = false, saveDraft = null, reevalAttemptId = null } = {}) {
  stopLoadTimer();
  state.errorSaveDraft = saveDraft?.wavBlob ? saveDraft : null;
  const stage = $('eval-loading-stage');
  stage.classList.add('has-error');
  stage.setAttribute('aria-busy', 'false');
  $('load-title').textContent = '분석을 완료하지 못했습니다';
  $('load-error-box').hidden = false;
  $('load-error-text').textContent = message;

  const retryBtn = $('btn-retry-upload');
  retryBtn.hidden = !(canRetryUpload || reevalAttemptId);
  retryBtn.dataset.mode = canRetryUpload ? 'upload' : 'reeval';
  retryBtn.dataset.attemptId = reevalAttemptId || '';

  const saveBtn = $('btn-save-failed-wav');
  saveBtn.hidden = !state.errorSaveDraft;
  $('btn-retry-coach').disabled = false;
  $('btn-retry-coach').textContent = '대본으로 돌아가 다시 녹음';
}

async function startAutoEvaluation(draft) {
  if (!state.activeScript || !draft) return;
  const gen = ++state.evalGen;
  const scriptId = state.activeScript.id;
  stopPolling();
  disposeCompareAudio();
  clearPendingDraft();
  state.pendingDraft = draft;
  state.activeAttempt = null;

  const view = $('view-result');
  view.dataset.state = 'loading';
  $('result-view-title').textContent = state.activeScript.title || '분석 결과';
  $('eval-loading-stage').classList.remove('has-error');
  $('eval-loading-stage').setAttribute('aria-busy', 'true');
  $('load-error-box').hidden = true;
  $('load-title').textContent = draft.truncated
    ? `앞 ${MAX_RECORD_SEC / 60}분 구간을 기준 보이스와 비교하고 있어요`
    : '전체 방송문을 기준 보이스와 비교하고 있어요';
  $('btn-retry-coach').disabled = true;
  $('btn-retry-coach').textContent = 'AI 분석이 끝나면 바로 다시 녹음할 수 있어요';

  renderLoadingStageVisuals(state.activeScript, draft.metrics);
  setLoadingSteps('upload');
  startLoadTimer();
  showView('result');

  if (draft.wavBytes.byteLength > 6 * 1024 * 1024) {
    showLoadingError(`녹음 파일이 6MB를 초과했습니다. ${MAX_RECORD_SEC / 60}분 이내로 녹음해 주세요.`, {
      canRetryUpload: false,
      saveDraft: draft,
    });
    return;
  }

  try {
    const fd = new FormData();
    fd.set('script_id', scriptId);
    fd.set('mode', 'pro');
    fd.set('client_metrics', JSON.stringify(draft.metrics));
    fd.set('audio', new File([draft.wavBlob], 'recording.wav', { type: 'audio/wav' }));

    const res = await api.evaluateAudio(fd);
    if (state.pendingDraft === draft) {
      state.pendingDraft = null;
    }
    // User navigated away or started another recording while uploading
    if (gen !== state.evalGen || state.activeScript?.id !== scriptId) {
      revokeDraft(draft);
      if (state.activeScript?.id === scriptId) {
        await loadAttemptsForActiveScript().catch(() => {});
      }
      return;
    }

    // Move draft to lastUploadedDraft bound strictly to this attempt ID
    clearLastUploadedDraft();
    state.lastUploadedDraft = { ...draft, attemptId: res.attempt.id };
    state.errorSaveDraft = null;
    state.activeAttempt = res.attempt;
    await loadAttemptsForActiveScript().catch(() => {});
    if (gen !== state.evalGen || state.activeScript?.id !== scriptId) return;

    if (res.attempt?.status === 'pending') {
      setLoadingSteps('ai');
      $('load-title').textContent = 'AI가 발음·억양·강세·톤을 정밀하게 듣고 있어요';
      startPollingAttempt(res.attempt.id);
    } else {
      openResultViewForAttempt(res.attempt);
    }
  } catch (err) {
    if (err?.status === 401) return; // handled by onUnauthorized preserving pendingDraft
    if (gen !== state.evalGen || state.activeScript?.id !== scriptId) {
      if (state.pendingDraft === draft) clearPendingDraft();
      else revokeDraft(draft);
      return;
    }
    showLoadingError(
      `${err?.message || '업로드 중 오류가 발생했습니다.'} 녹음은 안전하게 보관 중입니다.`,
      { canRetryUpload: true, saveDraft: draft },
    );
  }
}

function openResultViewForAttempt(attempt) {
  stopPolling();
  stopComparePlayback();
  state.activeAttempt = attempt;
  const script = state.activeScript;
  if (!script || !attempt) return;

  $('result-view-title').textContent = script.title || '분석 결과';

  if (attempt.status === 'pending') {
    const view = $('view-result');
    view.dataset.state = 'loading';
    $('eval-loading-stage').classList.remove('has-error');
    $('eval-loading-stage').setAttribute('aria-busy', 'true');
    $('load-error-box').hidden = true;
    $('load-title').textContent = 'AI가 발음·억양·강세·톤을 정밀하게 듣고 있어요';
    $('btn-retry-coach').disabled = true;
    $('btn-retry-coach').textContent = 'AI 분석이 끝나면 바로 다시 녹음할 수 있어요';
    renderLoadingStageVisuals(script, attempt.client_metrics);
    setLoadingSteps('ai');
    startLoadTimer();
    showView('result');
    startPollingAttempt(attempt.id);
    return;
  }

  if (attempt.status === 'error') {
    const view = $('view-result');
    view.dataset.state = 'loading';
    renderLoadingStageVisuals(script, attempt.client_metrics);
    setLoadingSteps('error');
    showView('result');
    const matchingDraft = state.lastUploadedDraft?.attemptId === attempt.id ? state.lastUploadedDraft : null;
    showLoadingError(attempt.error_message || 'AI 분석 중 오류가 발생했습니다.', {
      canRetryUpload: false,
      saveDraft: matchingDraft,
      reevalAttemptId: attempt.id,
    });
    return;
  }

  // status === 'done' or 'acoustic_only'
  stopLoadTimer();
  const view = $('view-result');
  view.dataset.state = 'done';
  renderCompletedResult(attempt, script);
  showView('result');
}

function startPollingAttempt(attemptId) {
  stopPolling();
  const gen = state.pollGen;
  let count = 0;
  const maxPolls = 60; // ~3 minutes

  const poll = async () => {
    if (gen !== state.pollGen) return;
    count += 1;
    try {
      const res = await api.getAttempt(attemptId);
      if (gen !== state.pollGen) return;
      const att = res.attempt;
      if (att.status !== 'pending') {
        await loadAttemptsForActiveScript().catch(() => {});
        if (gen !== state.pollGen) return;
        openResultViewForAttempt(att);
        return;
      }
      if (count >= maxPolls) {
        stopPolling();
        const matchingDraft = state.lastUploadedDraft?.attemptId === attemptId ? state.lastUploadedDraft : null;
        showLoadingError('AI 분석이 예상보다 오래 걸리고 있습니다. 잠시 후 기록에서 다시 확인하거나 재시도해 주세요.', {
          canRetryUpload: false,
          saveDraft: matchingDraft,
          reevalAttemptId: attemptId,
        });
        return;
      }
      state.pollTimer = setTimeout(poll, 3000);
    } catch (err) {
      if (gen !== state.pollGen) return;
      if (err && err.status >= 400 && err.status < 500) {
        stopPolling();
        showLoadingError(err.message || '결과 조회 중 오류가 발생했습니다.', { reevalAttemptId: attemptId });
        return;
      }
      if (count >= maxPolls) {
        stopPolling();
        showLoadingError('네트워크 연결이 불안정합니다. 잠시 후 기록에서 확인해 주세요.', { reevalAttemptId: attemptId });
        return;
      }
      state.pollTimer = setTimeout(poll, 4500);
    }
  };
  state.pollTimer = setTimeout(poll, 2500);
}

// ---------- Completed Analysis Renderer (V2 4-Section Layout) ----------
function findRelatedSegmentIdx(priorityText, issues, segments) {
  const lower = String(priorityText || '').toLowerCase();
  const validIdx = (raw) => {
    const idx = Number(raw);
    return Number.isInteger(idx) && idx >= 0 && idx < segments.length ? idx : null;
  };
  for (const iss of issues) {
    const idx = validIdx(iss.segment_index);
    if (idx === null) continue;
    const phrase = String(iss.phrase || '').toLowerCase();
    if (phrase.length >= 4 && lower.includes(phrase.slice(0, Math.min(phrase.length, 14)))) {
      return idx;
    }
    const catName = CATEGORY_META[iss.category]?.name || '';
    if (catName && lower.includes(catName)) {
      return idx;
    }
  }
  const m = lower.match(/문장\s*(\d+)/);
  if (m) {
    return validIdx(Number(m[1]) - 1);
  }
  return null;
}

function renderCompletedResult(attempt, script) {
  stopComparePlayback();
  const root = $('result-done-root');
  const isAcousticOnly = attempt.status === 'acoustic_only';
  const rubricMeta = state.rubrics[script.lang] || { target_score: 90 };
  const targetScore = Number(rubricMeta.target_score || 90);
  const fb = attempt.feedback || {};
  const rubricItems = Array.isArray(attempt.rubric) ? attempt.rubric : [];
  const priorities = Array.isArray(fb.top_priorities) ? fb.top_priorities.slice(0, 3) : [];
  const issues = Array.isArray(fb.phrase_issues) ? fb.phrase_issues : [];
  const omissions = Array.isArray(fb.script_omissions) ? fb.script_omissions : [];
  const alignments = Array.isArray(fb.sentence_alignments) ? fb.sentence_alignments : [];
  const segments = getScriptSegments(script);

  const cmp = compareMetrics(script.model_metrics, attempt.client_metrics);
  const isPartial = Boolean(fb.is_partial_recording || cmp.isPartial);
  const totalNum = isAcousticOnly ? null : Number(attempt.total_score || 0);
  const acousticSimVal = isPartial || !cmp.hasSpeech ? null : (cmp.volumeSimilarityPct ?? cmp.speedSimilarityPct ?? null);
  const scorePct = isAcousticOnly
    ? Number(acousticSimVal ?? 0)
    : Math.max(0, Math.min(100, totalNum));

  // Growth chips
  const doneAttempts = state.attempts.filter((a) => a.status === 'done' && a.total_score !== null);
  const curIdx = doneAttempts.findIndex((a) => a.id === attempt.id);
  const prev = curIdx >= 0 && doneAttempts[curIdx + 1] ? doneAttempts[curIdx + 1] : null;
  let deltaChip = '<li class="g-chip">첫 AI 채점</li>';
  if (isAcousticOnly) {
    deltaChip = '<li class="g-chip">음향 기본 비교</li>';
  } else if (prev) {
    const d = totalNum - Number(prev.total_score);
    if (d > 0) deltaChip = `<li class="g-chip is-up">직전 대비 +${d}점</li>`;
    else if (d < 0) deltaChip = `<li class="g-chip is-down">직전 대비 ${d}점</li>`;
    else deltaChip = '<li class="g-chip">직전과 동일</li>';
  }

  const todayCount = state.attempts.filter((a) => isSameLocalDay(a.created_at, attempt.created_at || new Date().toISOString())).length || 1;
  let goalChip = '';
  if (!isAcousticOnly) {
    const gap = totalNum - targetScore;
    const label = gap >= 0 ? `목표(${targetScore}점) 달성!` : `목표까지 ${Math.abs(gap)}점`;
    goalChip = `<li><button id="btn-edit-target" type="button" class="g-chip g-chip-btn is-goal">${escapeHtml(label)}</button></li>`;
  }

  const mDur = Number(script.model_metrics?.trimmedDurationSec || script.model_duration_sec || 0);
  const uDur = Number(attempt.client_metrics?.trimmedDurationSec || attempt.duration_sec || 0);
  const partialHtml = isPartial
    ? `<p class="partial-note">전체 중 일부 구간만 녹음되었습니다 (기준 ${mDur.toFixed(1)}초 중 ${uDur.toFixed(1)}초). 녹음된 문장 기준으로 분석했습니다.</p>`
    : '';

  const topFixesHtml = priorities.length
    ? `
      <h2 class="top-fixes-title">핵심 개선 TOP ${priorities.length}</h2>
      <ol class="top-fixes">
        ${priorities
          .map((p) => {
            const relIdx = findRelatedSegmentIdx(p, issues, segments);
            const jumpBtn = relIdx !== null
              ? `<button class="fix-go" type="button" data-jump-seg="${relIdx}">문장 ${relIdx + 1}</button>`
              : '';
            return `<li class="fix-card"><div><p>${escapeHtml(p)}</p></div>${jumpBtn}</li>`;
          })
          .join('')}
      </ol>
    `
    : '';

  // ② 7가지 모델 유사도 행 (공식 6항목 + 성량 음향 측정)
  const rubricByKey = new Map(rubricItems.map((r) => [r.key, r]));
  const sixKeys = ['pronunciation', 'intonation', 'stress', 'pause', 'tone', 'speed'];
  const simRows = [];

  for (const key of sixKeys) {
    const meta = CATEGORY_META[key];
    const item = rubricByKey.get(key);
    if (item) {
      const sim = Number.isFinite(Number(item.similarity_pct))
        ? Math.max(0, Math.min(100, Math.round(Number(item.similarity_pct))))
        : Math.round((Number(item.score) / Math.max(1, Number(item.max_score))) * 100);
      const lvl = getLevelFromSim(sim);
      let extraNote = item.summary || '';
      if (key === 'speed' && !isPartial && cmp.hasSpeech) {
        extraNote = `${describeSpeedDelta(cmp)} · ${extraNote}`;
      } else if (key === 'pause' && !isPartial && cmp.hasSpeech) {
        extraNote = `끊어읽기 ${Number(attempt.client_metrics?.pauseCount || 0)}회(기준 ${Number(script.model_metrics?.pauseCount || 0)}회) · ${extraNote}`;
      }
      simRows.push(`
        <li class="sim-row" data-level="${lvl}" style="--sim:${sim}">
          <span class="sim-name">${escapeHtml(meta.name)} <small>${escapeHtml(meta.sub)}</small></span>
          <span class="sim-score"><b class="sim-grade">${escapeHtml(item.grade)}</b>${Number(item.score)}/${Number(item.max_score)}점</span>
          <div class="sim-bar" role="meter" aria-label="${escapeHtml(meta.name)} 기준 보이스 유사도" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${sim}">
            <span class="sim-track"><i></i></span><span class="sim-pct">${sim}%</span>
          </div>
          <p class="sim-note">${escapeHtml(extraNote)}</p>
        </li>
      `);
    } else if (isAcousticOnly && (key === 'speed' || key === 'pause')) {
      const simVal = isPartial ? null : (key === 'speed' ? cmp.speedSimilarityPct : cmp.pauseSimilarityPct);
      const lvl = simVal !== null ? getLevelFromSim(simVal) : 'mid';
      const note = key === 'speed'
        ? `${describeSpeedDelta(cmp)} (기준 ${mDur.toFixed(1)}초 / 나 ${uDur.toFixed(1)}초)`
        : `끊어읽기 ${Number(attempt.client_metrics?.pauseCount || 0)}회 · 평균 ${Number(attempt.client_metrics?.avgPauseSec || 0).toFixed(2)}초 (기준 ${Number(script.model_metrics?.pauseCount || 0)}회)`;
      simRows.push(`
        <li class="sim-row is-acoustic" data-level="${lvl}" style="--sim:${simVal ?? 0}">
          <span class="sim-name">${escapeHtml(meta.name)} <small>${escapeHtml(meta.sub)}</small></span>
          <span class="sim-score"><b class="sim-grade">음향 측정</b></span>
          <div class="sim-bar" role="meter" aria-label="${escapeHtml(meta.name)} 유사도" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${simVal ?? 0}">
            <span class="sim-track"><i></i></span><span class="sim-pct">${simVal !== null ? `${simVal}%` : '-'}</span>
          </div>
          <p class="sim-note">${escapeHtml(note)}</p>
        </li>
      `);
    }
  }

  // 7번째 항목: 성량 (음향 파형 기반 — 부분 녹음일 때는 전체 비교 점수 대신 안정감만 표시)
  const volSim = isPartial ? null : cmp.volumeSimilarityPct;
  const volDisplayPct = volSim !== null ? volSim : 0;
  const volLevel = volSim !== null ? getLevelFromSim(volSim) : 'mid';
  const volNote = !cmp.hasSpeech
    ? '음성이 거의 감지되지 않았습니다.'
    : isPartial
      ? `일부 구간 녹음 · ${cmp.volumeStabilityLabel}`
      : `기준 보이스와 강약 흐름 ${volSim}% 유사 · ${cmp.volumeStabilityLabel}`;
  simRows.push(`
    <li class="sim-row is-acoustic" data-level="${volLevel}" style="--sim:${volDisplayPct}">
      <span class="sim-name">${CATEGORY_META.volume.name} <small>${CATEGORY_META.volume.sub}</small></span>
      <span class="sim-score"><b class="sim-grade">음향 측정</b></span>
      <div class="sim-bar" role="meter" aria-label="성량 기준 보이스 유사도" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${volDisplayPct}">
        <span class="sim-track"><i></i></span><span class="sim-pct">${volSim !== null ? `${volSim}%` : '-'}</span>
      </div>
      <p class="sim-note">${escapeHtml(volNote)}</p>
    </li>
  `);

  // ③ 전체 파형 비교 재생 SVG
  const modelTimeline = script.model_metrics?.rmsTimeline || [];
  const userTimeline = attempt.client_metrics?.rmsTimeline || [];
  const fullModelDur = Number(script.model_metrics?.durationSec || script.model_duration_sec || 0);
  const fullUserDur = Number(attempt.client_metrics?.durationSec || attempt.duration_sec || 0);
  const mTrimStart = Number(script.model_metrics?.trimStartSec || 0);
  const mTrimDur = Number(script.model_metrics?.trimmedDurationSec || fullModelDur || 0);
  const uTrimStart = Number(attempt.client_metrics?.trimStartSec || 0);
  const uTrimDur = Number(attempt.client_metrics?.trimmedDurationSec || fullUserDur || 0);

  // ④ 문장별 1:1 비교 카드 데이터 조합
  const alignByIdx = new Map(alignments.map((a) => [Number(a.segment_index), a]));
  const issuesByIdx = getIssuesBySegment(attempt);
  const segCardsData = segments.map((seg, idx) => {
    const align = alignByIdx.get(idx);
    const segIssues = issuesByIdx.get(idx) || [];
    const hasIssue = segIssues.length > 0 || align?.quality === 'improve';

    const hasModelTiming =
      seg.start_sec != null &&
      seg.end_sec != null &&
      Number.isFinite(Number(seg.start_sec)) &&
      Number.isFinite(Number(seg.end_sec)) &&
      Number(seg.end_sec) > Number(seg.start_sec) + 0.05;
    const mStart = hasModelTiming ? Number(seg.start_sec) : 0;
    const mEnd = hasModelTiming ? Number(seg.end_sec) : fullModelDur;

    let spoken = false;
    let uStart = null;
    let uEnd = null;

    if (align) {
      spoken = Boolean(align.spoken && Number(align.user_end_sec) > Number(align.user_start_sec) + 0.05);
      if (spoken) {
        uStart = Number(align.user_start_sec);
        uEnd = Number(align.user_end_sec);
      }
    } else if (segIssues.length) {
      const s0 = Number(segIssues[0].user_start_sec);
      const e0 = Number(segIssues[0].user_end_sec);
      if (Number.isFinite(s0) && Number.isFinite(e0) && e0 > s0 + 0.08) {
        spoken = true;
        uStart = s0;
        uEnd = e0;
      }
    }

    if (!align && !isPartial && uStart === null && hasModelTiming && mTrimDur > 0 && uTrimDur > 0) {
      // Trimmed proportional fallback for older attempts without sentence_alignments
      const ratio = uTrimDur / mTrimDur;
      const calcS = Math.max(0, uTrimStart + (mStart - mTrimStart) * ratio);
      const calcE = Math.min(fullUserDur || calcS + 1, uTrimStart + (mEnd - mTrimStart) * ratio);
      if (calcE > calcS + 0.1) {
        uStart = Number(calcS.toFixed(2));
        uEnd = Number(calcE.toFixed(2));
        spoken = true;
      }
    }

    const quality = !spoken ? 'missed' : hasIssue ? 'improve' : 'good';
    const mBars = hasModelTiming
      ? sliceWaveBars(modelTimeline, fullModelDur, mStart, mEnd, 32)
      : new Array(32).fill(0.08);
    const uBars = spoken && uStart !== null && uEnd !== null
      ? sliceWaveBars(userTimeline, fullUserDur, uStart, uEnd, 32)
      : new Array(32).fill(0.04);

    return {
      idx,
      seg,
      spoken,
      quality,
      hasIssue,
      segIssues,
      mStart,
      mEnd,
      uStart: uStart ?? 0,
      uEnd: uEnd ?? 0,
      mBars,
      uBars,
    };
  });

  const issueCardCount = segCardsData.filter((c) => c.hasIssue).length;
  const defaultFilter = issueCardCount > 0 ? 'issue' : 'all';

  const omissionsHtml = omissions.length
    ? `<div class="partial-note"><strong>대본과 다르게 읽거나 빠진 부분:</strong> ${omissions.map(escapeHtml).join(', ')}</div>`
    : '';

  const acousticRetryBanner = isAcousticOnly
    ? `<div style="padding:0 16px 16px"><button id="btn-reeval-inline" type="button" class="btn btn-primary btn-block">AI 정밀 채점 실행</button><p id="reeval-inline-msg" class="error-text"></p></div>`
    : '';

  root.innerHTML = `
    <!-- ① 총점 히어로 -->
    <section class="result-hero r-sec" style="--score-pct:${scorePct}" aria-label="총점">
      <div class="hero-head">
        <div class="score-gauge">
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle class="gauge-track" cx="60" cy="60" r="52" pathLength="100"/>
            <circle class="gauge-fill" cx="60" cy="60" r="52" pathLength="100"/>
          </svg>
          <p class="score-num">
            <strong>${isAcousticOnly ? (acousticSimVal !== null ? `${acousticSimVal}%` : '-') : totalNum}</strong>
            <span>${isAcousticOnly ? '음향 유사도' : '/ 100'}</span>
          </p>
        </div>
        <div class="hero-meta">
          <p class="hero-eyebrow">${isAcousticOnly ? '음향 비교 완료' : '공식 6항목 총점'}</p>
          <ul class="growth-chips">
            ${deltaChip}
            ${goalChip}
            <li class="g-chip">오늘 ${todayCount}회차</li>
          </ul>
        </div>
      </div>
      ${partialHtml}
      ${omissionsHtml}
      <p class="hero-summary">${escapeHtml(fb.overall_comment || (isAcousticOnly ? '녹음과 파형 비교가 저장되었습니다.' : '분석이 완료되었습니다.'))}</p>
      <p class="hero-disclaimer">AI 채점은 ±2점 오차가 있을 수 있으며 실제 시험의 공식 합불 판정을 대신하지 않습니다.</p>
      ${topFixesHtml}
      ${acousticRetryBanner}
    </section>

    <!-- ② 7가지 모델 유사도 & 세부 내역 -->
    <section class="r-sec" aria-labelledby="sim-title">
      <div class="r-sec-head">
        <h2 id="sim-title" class="r-sec-title">기준 보이스 유사도 (7요소)</h2>
        <span class="r-sec-note">공식 등급 · 음향 측정</span>
      </div>
      <ul class="sim-list">${simRows.join('')}</ul>
    </section>

    <!-- ③ 전체 목소리 파형 비교 & 비교 재생 -->
    <section id="full-wave-player" class="wave-player r-sec" aria-labelledby="wp-title">
      <div class="r-sec-head">
        <h2 id="wp-title" class="r-sec-title">전체 목소리 파형 비교</h2>
        <span id="wp-time" class="wp-time">${formatShortTime(fullUserDur)} / 기준 ${formatShortTime(fullModelDur)}</span>
      </div>
      <div class="wp-controls">
        <button id="btn-full-compare" class="wp-play" type="button" aria-pressed="false">
          <span aria-hidden="true">▶</span> 비교 재생
        </button>
        <div class="seg-toggle" role="radiogroup" aria-label="재생 방식">
          <button type="button" role="radio" data-cmode="sequential" aria-checked="${state.compareMode === 'sequential'}">연속 비교</button>
          <button type="button" role="radio" data-cmode="dual" aria-checked="${state.compareMode === 'dual'}">동시 재생(이어폰)</button>
        </div>
      </div>
      <p id="wp-status" class="wp-status-note">연속 비교는 기준 보이스 → 내 녹음 순서로, 동시 재생은 이어폰 좌/우로 들려줍니다.</p>
      <div id="full-track-model" class="wave-track is-model">
        <span class="wave-label">기준 보이스</span>
        <div class="wave-body">
          <svg viewBox="0 0 240 48" preserveAspectRatio="none">${buildWaveSvgInner(modelTimeline, 240, 48, 64)}</svg>
          <span id="full-head-model" class="wave-playhead" style="--pos:0%"></span>
        </div>
      </div>
      <div id="full-track-mine" class="wave-track is-mine">
        <span class="wave-label">내 녹음</span>
        <div class="wave-body">
          <svg viewBox="0 0 240 48" preserveAspectRatio="none">${buildWaveSvgInner(userTimeline, 240, 48, 64)}</svg>
          <span id="full-head-mine" class="wave-playhead" style="--pos:0%"></span>
        </div>
      </div>
    </section>

    <!-- ④ 문장별 1:1 파형 & 교정 -->
    <section class="seg-compare" aria-labelledby="sc-title">
      <div class="r-sec-head">
        <h2 id="sc-title" class="r-sec-title">문장별 1:1 비교</h2>
        <span class="r-sec-note">총 ${segments.length}문장</span>
      </div>
      <div class="filter-chips" role="group" aria-label="문장 필터">
        <button class="f-chip" type="button" data-seg-filter="issue" aria-pressed="${defaultFilter === 'issue'}">아쉬운 문장만 <b>${issueCardCount}</b></button>
        <button class="f-chip" type="button" data-seg-filter="all" aria-pressed="${defaultFilter === 'all'}">전체 문장 <b>${segments.length}</b></button>
      </div>
      <ol id="seg-compare-list" class="seg-compare-list" data-filter="${defaultFilter}">
        ${segCardsData
          .map((c) => {
            const stateBadge = c.quality === 'good'
              ? '<span class="seg-state-badge is-good">잘함</span>'
              : c.quality === 'improve'
                ? '<span class="seg-state-badge is-improve">교정 추천</span>'
                : '<span class="seg-state-badge is-missed">미녹음</span>';
            const catTags = Array.from(new Set(c.segIssues.map((x) => CATEGORY_META[x.category]?.name || x.category)))
              .map((t) => `<span class="seg-tag">${escapeHtml(t)}</span>`)
              .join('');
            const tipsHtml = c.segIssues.length
              ? c.segIssues
                  .map(
                    (iss) => `
                <p class="seg-tip">
                  <strong>${escapeHtml(CATEGORY_META[iss.category]?.name || iss.category)} · "${escapeHtml(iss.phrase)}"</strong>
                  ${escapeHtml(iss.issue)}${iss.tip ? ` — ${escapeHtml(iss.tip)}` : ''}
                </p>
              `,
                  )
                  .join('')
              : c.quality === 'good'
                ? '<p class="seg-tip"><strong>양호</strong>기준 보이스와 흐름이 잘 맞습니다.</p>'
                : '';
            const playLabel = c.spoken ? '<span aria-hidden="true">▶</span> 이 문장 비교 재생' : '<span aria-hidden="true">▶</span> 기준 보이스 듣기';
            return `
              <li id="seg-card-${c.idx}" class="seg-compare-card${c.hasIssue ? ' has-issue' : ''}"
                  data-m-start="${c.mStart}" data-m-end="${c.mEnd}"
                  data-u-start="${c.uStart}" data-u-end="${c.uEnd}" data-spoken="${c.spoken}">
                <div class="seg-meta">
                  <span class="seg-idx-label">문장 ${c.idx + 1}</span>
                  ${catTags}
                  ${stateBadge}
                </div>
                <p class="seg-text">${renderScriptHtml(c.seg.text)}</p>
                <div class="mini-wave" aria-hidden="true">
                  <div class="mini-track is-model">
                    <span class="mini-track-lbl">기준</span>
                    <div class="mini-track-svg-wrap">
                      <svg viewBox="0 0 180 26" preserveAspectRatio="none">${buildWaveSvgInner(c.mBars, 180, 26, 32)}</svg>
                      <span class="wave-playhead" style="--pos:0%"></span>
                    </div>
                  </div>
                  <div class="mini-track is-mine">
                    <span class="mini-track-lbl">내 녹음</span>
                    <div class="mini-track-svg-wrap">
                      <svg viewBox="0 0 180 26" preserveAspectRatio="none">${buildWaveSvgInner(c.uBars, 180, 26, 32)}</svg>
                      <span class="wave-playhead" style="--pos:0%"></span>
                    </div>
                  </div>
                </div>
                <div class="seg-play-row">
                  <button class="seg-play" type="button" data-seg-play="${c.idx}" aria-pressed="false">${playLabel}</button>
                </div>
                ${tipsHtml}
              </li>
            `;
          })
          .join('')}
      </ol>
    </section>
  `;

  // Update sticky bottom CTA
  const ctaBtn = $('btn-retry-coach');
  ctaBtn.disabled = false;
  ctaBtn.textContent = issueCardCount > 0
    ? `아쉬운 구절 ${issueCardCount}곳 표시하고 다시 녹음`
    : '한 번 더 녹음하기';

  // Wire target score edit
  const targetBtn = $('btn-edit-target');
  if (targetBtn) {
    targetBtn.addEventListener('click', async () => {
      const next = Number(prompt('개인 목표 점수를 입력하세요 (50~100):', String(targetScore)));
      if (!Number.isFinite(next) || next < 50 || next > 100) return;
      try {
        const res = await api.updateRubricTarget(script.lang, next);
        state.rubrics[script.lang] = res.rubric;
        renderCompletedResult(attempt, script);
      } catch (err) {
        alert(err.message || '목표 점수 변경에 실패했습니다.');
      }
    });
  }

  // Wire inline re-evaluate (if acoustic_only)
  const reevalBtn = $('btn-reeval-inline');
  if (reevalBtn) {
    reevalBtn.addEventListener('click', async () => {
      const gen = ++state.evalGen;
      reevalBtn.disabled = true;
      const msg = $('reeval-inline-msg');
      msg.textContent = '';
      try {
        await api.reEvaluateAttempt(attempt.id, 'pro');
        const latest = await api.getAttempt(attempt.id);
        if (gen !== state.evalGen || recorder.isRecording()) return;
        openResultViewForAttempt(latest.attempt);
      } catch (err) {
        if (gen !== state.evalGen) return;
        msg.textContent = err.message || 'AI 채점을 시작하지 못했습니다.';
        reevalBtn.disabled = false;
      }
    });
  }

  // Wire compare mode toggle
  for (const rb of root.querySelectorAll('[data-cmode]')) {
    rb.addEventListener('click', () => {
      const mode = rb.dataset.cmode === 'dual' ? 'dual' : 'sequential';
      state.compareMode = mode;
      safeSet('pa:compareMode', mode);
      stopComparePlayback();
      for (const b of root.querySelectorAll('[data-cmode]')) {
        b.setAttribute('aria-checked', String(b.dataset.cmode === mode));
      }
    });
  }

  // Wire full compare play button (strict attemptId match to avoid cross-attempt audio leak)
  const userBlobForAttempt =
    state.lastUploadedDraft && state.lastUploadedDraft.attemptId === attempt.id
      ? state.lastUploadedDraft.wavBlob
      : null;

  const fullBtn = $('btn-full-compare');
  if (fullBtn) {
    fullBtn.addEventListener('click', () => {
      startComparePlayback({
        key: 'full',
        mode: state.compareMode,
        modelCacheKey: `model:${script.id}`,
        userCacheKey: `user:${attempt.id}`,
        modelUrl: script.model_audio_url,
        userUrl: attempt.user_audio_url,
        userBlob: userBlobForAttempt,
        modelStart: 0,
        modelEnd: fullModelDur || 120,
        userStart: 0,
        userEnd: fullUserDur || 120,
        containerEl: $('full-wave-player'),
        modelTrackEl: $('full-track-model'),
        userTrackEl: $('full-track-mine'),
        modelHeadEl: $('full-head-model'),
        userHeadEl: $('full-head-mine'),
        playBtnEl: fullBtn,
        playIdleHtml: '<span aria-hidden="true">▶</span> 비교 재생',
        statusEl: $('wp-status'),
        timeEl: $('wp-time'),
      });
    });
  }

  // Wire sentence filter chips
  const segList = $('seg-compare-list');
  for (const chip of root.querySelectorAll('[data-seg-filter]')) {
    chip.addEventListener('click', () => {
      const f = chip.dataset.segFilter;
      segList.dataset.filter = f;
      for (const c of root.querySelectorAll('[data-seg-filter]')) {
        c.setAttribute('aria-pressed', String(c.dataset.segFilter === f));
      }
    });
  }

  // Wire TOP 3 jump buttons
  for (const jb of root.querySelectorAll('[data-jump-seg]')) {
    jb.addEventListener('click', () => {
      const idx = Number(jb.dataset.jumpSeg);
      const card = $(`seg-card-${idx}`);
      if (!card) return;
      if (segList.dataset.filter === 'issue' && !card.classList.contains('has-issue')) {
        segList.dataset.filter = 'all';
        for (const c of root.querySelectorAll('[data-seg-filter]')) {
          c.setAttribute('aria-pressed', String(c.dataset.segFilter === 'all'));
        }
      }
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
    });
  }

  // Wire per-sentence compare play buttons
  for (const sbtn of root.querySelectorAll('[data-seg-play]')) {
    const idx = Number(sbtn.dataset.segPlay);
    const card = $(`seg-card-${idx}`);
    const idleHtml = sbtn.innerHTML;
    sbtn.addEventListener('click', () => {
      if (!card) return;
      const mStart = Number(card.dataset.mStart || 0);
      const mEnd = Number(card.dataset.mEnd || fullModelDur);
      const spoken = card.dataset.spoken === 'true';
      const uStart = Number(card.dataset.uStart || 0);
      const uEnd = Number(card.dataset.uEnd || 0);
      startComparePlayback({
        key: `seg-${idx}`,
        mode: state.compareMode,
        modelCacheKey: `model:${script.id}`,
        userCacheKey: `user:${attempt.id}`,
        modelUrl: script.model_audio_url,
        userUrl: spoken ? attempt.user_audio_url : '',
        userBlob: spoken ? userBlobForAttempt : null,
        modelStart: mStart,
        modelEnd: mEnd,
        userStart: uStart,
        userEnd: uEnd,
        containerEl: card,
        modelTrackEl: card.querySelector('.mini-track.is-model'),
        userTrackEl: card.querySelector('.mini-track.is-mine'),
        modelHeadEl: card.querySelector('.mini-track.is-model .wave-playhead'),
        userHeadEl: card.querySelector('.mini-track.is-mine .wave-playhead'),
        playBtnEl: sbtn,
        playIdleHtml: idleHtml,
        statusEl: $('wp-status'),
        timeEl: null,
      });
    });
  }
}

// ---------- Recording & Upload Flow ----------
async function finishRecording() {
  if (state.stoppingRecord) return;
  state.stoppingRecord = true;
  const btn = $('btn-record');
  btn.disabled = true;
  setRecordState('converting', '분석 준비 중...');
  let draft = null;
  try {
    draft = await recorder.stop();
  } catch (err) {
    alert(err.message || '녹음 처리 중 오류가 발생했습니다.');
  } finally {
    state.stoppingRecord = false;
    btn.disabled = false;
    if (draft) {
      setRecordState('done', '녹음 완료');
    } else {
      setRecordState('idle', '녹음 시작');
    }
  }
  if (draft) {
    await startAutoEvaluation(draft);
  }
}

async function downloadWavBlob(wavBlob, fallbackUrl) {
  if (!wavBlob) return;
  const filename = `broadcast-recording-${Date.now()}.wav`;
  const file = new File([wavBlob], filename, { type: 'audio/wav' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: '녹음 파일 저장' });
      return;
    } catch (err) {
      if (err && err.name === 'AbortError') return;
    }
  }
  const url = fallbackUrl || URL.createObjectURL(wavBlob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  if (!fallbackUrl) setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function wireEvents() {
  // Single capture listener for segment slice stop on practice model audio
  document.addEventListener(
    'timeupdate',
    (ev) => {
      const t = ev.target;
      if (state.segmentStopAt && state.segmentStopAt.el === t && t.currentTime >= state.segmentStopAt.endSec) {
        t.pause();
        state.segmentStopAt = null;
      }
    },
    true,
  );

  // Model voice playback animation state
  const modelAudioEl = $('model-audio');
  modelAudioEl.addEventListener('play', () => setModelPlaying(true));
  modelAudioEl.addEventListener('pause', () => setModelPlaying(false));
  modelAudioEl.addEventListener('ended', () => setModelPlaying(false));
  modelAudioEl.addEventListener('emptied', () => setModelPlaying(false));

  document.addEventListener(
    'seeking',
    (ev) => {
      if (!state.programmaticSeek && state.segmentStopAt && state.segmentStopAt.el === ev.target) {
        state.segmentStopAt = null;
      }
    },
    true,
  );

  // Lock form
  $('lock-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const pin = $('pin-input').value.trim();
    const errEl = $('lock-error');
    const btn = $('pin-submit');
    errEl.textContent = '';
    btn.disabled = true;
    try {
      const res = await api.verifyPin(pin);
      saveToken(res.token, res.expiresAt);
      $('pin-input').value = '';
      if (state.returnToResultAfterUnlock && state.activeScript && state.pendingDraft) {
        state.returnToResultAfterUnlock = false;
        const draft = state.pendingDraft;
        state.pendingDraft = null;
        await startAutoEvaluation(draft);
      } else {
        showView('list');
        await loadScripts();
      }
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Back to list from practice
  $('btn-back').addEventListener('click', async () => {
    state.evalGen += 1;
    stopPolling();
    stopLoadTimer();
    disposeCompareAudio();
    if (recorder.isRecording()) await recorder.cancel();
    resetRecordButtonUi();
    pauseAllAudio(true);
    clearPendingDraft();
    clearLastUploadedDraft();
    state.activeScript = null;
    state.activeAttempt = null;
    state.coachAttempt = null;
    showView('list');
    try {
      await loadScripts();
    } catch (err) {
      alert(err.message || '목록을 새로고침하지 못했습니다.');
    }
  });

  // Model speed toggle
  $('btn-model-speed').addEventListener('click', () => {
    state.playbackRate = state.playbackRate === 1.0 ? 0.8 : 1.0;
    const audio = $('model-audio');
    audio.defaultPlaybackRate = state.playbackRate;
    audio.playbackRate = state.playbackRate;
    $('btn-model-speed').textContent = `${state.playbackRate.toFixed(1)}x`;
  });

  // Practice coach ribbon controls (re-fetch fresh signed URL when opening prior result)
  $('btn-cr-result').addEventListener('click', async () => {
    if (!state.coachAttempt || recorder.isRecording()) return;
    const gen = ++state.evalGen;
    const targetAttempt = state.coachAttempt;
    try {
      const res = await api.getAttempt(targetAttempt.id);
      if (gen !== state.evalGen || recorder.isRecording()) return;
      if (res?.attempt) {
        state.coachAttempt = res.attempt;
        openResultViewForAttempt(res.attempt);
        return;
      }
    } catch {
      if (gen !== state.evalGen || recorder.isRecording()) return;
      // fallback to cached attempt
    }
    openResultViewForAttempt(targetAttempt);
  });
  $('btn-cr-toggle').addEventListener('click', () => {
    state.coachHighlightOn = !state.coachHighlightOn;
    renderCoachRibbon();
  });

  // Result view navigation & actions
  const returnToPracticeWithCoach = (scrollToHistory = false) => {
    state.evalGen += 1;
    stopPolling();
    stopLoadTimer();
    disposeCompareAudio();
    if (state.activeAttempt?.status === 'done') {
      state.coachAttempt = state.activeAttempt;
      state.coachHighlightOn = true;
    }
    if (state.activeScript) {
      const modelAudio = $('model-audio');
      modelAudio.defaultPlaybackRate = state.playbackRate;
      modelAudio.playbackRate = state.playbackRate;
      renderSegments(state.activeScript);
      showView('practice');
      if (scrollToHistory) {
        $('history-card')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } else {
      showView('list');
    }
  };

  $('btn-result-back').addEventListener('click', () => returnToPracticeWithCoach(false));
  $('btn-result-history').addEventListener('click', () => returnToPracticeWithCoach(true));
  $('btn-retry-coach').addEventListener('click', () => returnToPracticeWithCoach(false));
  $('btn-result-list').addEventListener('click', async () => {
    state.evalGen += 1;
    stopPolling();
    stopLoadTimer();
    disposeCompareAudio();
    pauseAllAudio(true);
    clearPendingDraft();
    clearLastUploadedDraft();
    state.activeScript = null;
    state.activeAttempt = null;
    state.coachAttempt = null;
    showView('list');
    await loadScripts().catch(() => {});
  });

  // Stop compare playback cleanly when app enters background on iOS
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopComparePlayback();
  });

  // Loading error retry & emergency WAV save
  $('btn-retry-upload').addEventListener('click', async () => {
    const btn = $('btn-retry-upload');
    const mode = btn.dataset.mode;
    if (mode === 'upload') {
      if (!state.pendingDraft) return;
      const draft = state.pendingDraft;
      state.pendingDraft = null;
      await startAutoEvaluation(draft);
      return;
    }
    const attemptId = btn.dataset.attemptId || state.activeAttempt?.id;
    if (!attemptId) return;
    const gen = ++state.evalGen;
    btn.disabled = true;
    try {
      await api.reEvaluateAttempt(attemptId, 'pro');
      const latest = await api.getAttempt(attemptId);
      if (gen !== state.evalGen || recorder.isRecording()) return;
      openResultViewForAttempt(latest.attempt);
    } catch (err) {
      if (gen !== state.evalGen) return;
      $('load-error-text').textContent = err.message || '재시도에 실패했습니다.';
    } finally {
      btn.disabled = false;
    }
  });

  $('btn-save-failed-wav').addEventListener('click', async () => {
    const d = state.errorSaveDraft;
    if (d?.wavBlob) {
      await downloadWavBlob(d.wavBlob, d.playbackUrl);
    }
  });

  // Record button
  $('btn-record').addEventListener('click', async () => {
    const btn = $('btn-record');
    if (!recorder.isRecording()) {
      state.evalGen += 1;
      disposeCompareAudio();
      pauseAllAudio(false);
      btn.disabled = true;
      try {
        await recorder.start({
          onLevel(rms) {
            $('level-fill').style.inlineSize = `${Math.round(rms * 100)}%`;
            btn.style.setProperty('--rec-level', rms.toFixed(3));
          },
          onTick(sec) {
            $('rec-timer').textContent = formatTime(sec);
            if (sec >= MAX_RECORD_SEC && recorder.isRecording()) {
              finishRecording();
            }
          },
          onInterrupting() {
            btn.disabled = true;
            setRecordState('converting', '녹음 복구 중...');
          },
          onInterrupted({ draft, error }) {
            btn.disabled = false;
            if (draft) {
              setRecordState('done', '녹음 복구됨');
              startAutoEvaluation(draft);
            } else {
              setRecordState('idle', '녹음 시작');
              if (error) alert(error);
            }
          },
        });
        setRecordState('recording', '녹음 종료');
      } catch (err) {
        resetRecordButtonUi();
        alert(err.message || '마이크를 시작할 수 없습니다.');
      } finally {
        btn.disabled = false;
      }
    } else {
      await finishRecording();
    }
  });

  // Upload existing Voice Memo file -> immediately auto-evaluate (blocked while recording)
  $('file-upload-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file || recorder.isRecording() || state.stoppingRecord) return;
    disposeCompareAudio();
    pauseAllAudio(false);
    const btn = $('btn-record');
    btn.disabled = true;
    setRecordState('converting', '파일 분석 중...');
    let draft = null;
    try {
      draft = await decodeBlobToWavAndMetrics(file);
    } catch (err) {
      alert(err.message || '음성 파일을 읽을 수 없습니다.');
    } finally {
      btn.disabled = false;
      if (draft) setRecordState('done', '파일 준비 완료');
      else setRecordState('idle', '녹음 시작');
    }
    if (draft) {
      await startAutoEvaluation(draft);
    }
  });

  // Add script dialog
  const dialogAdd = $('dialog-add');
  $('btn-open-add').addEventListener('click', () => {
    $('add-lang').value = state.lang;
    $('add-error').textContent = '';
    dialogAdd.showModal();
  });
  $('btn-cancel-add').addEventListener('click', () => dialogAdd.close());
  $('form-add-script').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const errEl = $('add-error');
    const saveBtn = $('btn-save-add');
    errEl.textContent = '';
    const file = $('add-audio').files?.[0];
    if (!file) {
      errEl.textContent = '기준 보이스 음원 파일을 선택해 주세요.';
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = '변환 · 업로드 중...';
    let decoded = null;
    try {
      decoded = await decodeBlobToWavAndMetrics(file);
      if (decoded.wavBytes.byteLength > 6 * 1024 * 1024) {
        throw new Error('변환된 파일이 6MB를 초과합니다. 2분 30초 이하 음원을 올려주세요.');
      }
      const scriptText = $('add-script-text').value.trim();
      const lines = scriptText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const segments = buildSegmentsFromPauses(lines, decoded.metrics);
      const fd = new FormData();
      fd.set('title', $('add-title').value.trim());
      fd.set('lang', $('add-lang').value);
      fd.set('category', $('add-category').value.trim());
      fd.set('script_text', scriptText);
      fd.set('model_metrics', JSON.stringify(decoded.metrics));
      fd.set('segments', JSON.stringify(segments));
      fd.set('wav', new File([decoded.wavBlob], 'model.wav', { type: 'audio/wav' }));
      fd.set('audio', file.size <= 6 * 1024 * 1024 ? file : new File([decoded.wavBlob], 'model.wav', { type: 'audio/wav' }));

      await api.createScript(fd);
      $('form-add-script').reset();
      dialogAdd.close();
      await loadScripts();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      if (decoded?.playbackUrl) URL.revokeObjectURL(decoded.playbackUrl);
      saveBtn.disabled = false;
      saveBtn.textContent = '업로드 및 저장';
    }
  });

  // Edit script dialog
  const dialogEdit = $('dialog-edit');
  $('btn-edit-script').addEventListener('click', () => {
    if (!state.activeScript) return;
    $('edit-title').value = state.activeScript.title || '';
    $('edit-category').value = state.activeScript.category || '';
    $('edit-script-text').value = state.activeScript.script_text || '';
    $('edit-error').textContent = '';
    dialogEdit.showModal();
  });
  $('btn-cancel-edit').addEventListener('click', () => dialogEdit.close());
  $('form-edit-script').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    if (!state.activeScript) return;
    const errEl = $('edit-error');
    const btn = $('btn-save-edit');
    errEl.textContent = '';
    btn.disabled = true;
    try {
      const scriptText = $('edit-script-text').value.trim();
      const lines = scriptText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const segments = buildSegmentsFromPauses(lines, state.activeScript.model_metrics || { durationSec: state.activeScript.model_duration_sec });
      const res = await api.updateScript(state.activeScript.id, {
        title: $('edit-title').value.trim(),
        category: $('edit-category').value.trim(),
        script_text: scriptText,
        segments,
      });
      state.activeScript = { ...state.activeScript, ...res.script };
      $('practice-title').textContent = state.activeScript.title;
      renderSegments(state.activeScript);
      dialogEdit.close();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });

  // Delete script
  $('btn-delete-script').addEventListener('click', async () => {
    if (!state.activeScript) return;
    if (!confirm(`"${state.activeScript.title}" 방송문과 모든 연습 기록을 삭제할까요?`)) return;
    try {
      await api.deleteScript(state.activeScript.id);
      resetSession();
      showView('list');
      await loadScripts();
    } catch (err) {
      alert(err.message || '방송문 삭제에 실패했습니다.');
    }
  });
}

async function init() {
  setupDialogLightDismiss();
  wireEvents();
  if (getSavedToken()) {
    showView('list');
    try {
      await loadScripts();
    } catch (err) {
      if (err && err.status === 401) {
        showView('lock');
      } else {
        const banner = $('list-banner');
        banner.hidden = false;
        banner.textContent = err?.message || '목록을 불러오지 못했습니다. 새로고침해 주세요.';
      }
    }
  } else {
    showView('lock');
  }
}

init();

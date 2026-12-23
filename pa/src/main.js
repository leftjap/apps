import {
  alignSentenceBounds,
  alignShadowContours,
  buildMirrorLaneData,
  buildPitchSvgPath,
  buildSegmentsFromPauses,
  compareMetrics,
  computeLiveVoiceThreshold,
  computeSegmentRmsAndPeakFromSamples,
  computeSegmentVolumeSimilarity,
  envelopeFromRms50ms,
  estimateSingleFramePitchHz,
  extract10msEnvelope,
  extractPitchContour,
  PITCH_ST_MAX,
  PITCH_ST_MIN,
  sliceWaveBarsFromMetrics,
} from './audio.js';
import { escapeHtml, renderScriptHtml } from './markup.js';
import { createApiClient, getSavedToken, saveToken } from './api.js';
import { createVoiceRecorder, decodeBlobToWavAndMetrics, getAudioConstraints, MAX_RECORD_SEC } from './recorder.js';

const CATEGORY_META = {
  pronunciation: { name: '발음', sub: '자음·모음 또렷함' },
  intonation: { name: '억양', sub: '문장 높낮이 흐름' },
  stress: { name: '강세', sub: '강조 단어·음절' },
  pause: { name: '끊어읽기', sub: '쉬는 위치와 길이' },
  tone: { name: '톤', sub: '목소리 음색·안정감' },
  speed: { name: '속도', sub: '말하는 빠르기' },
  volume: { name: '성량', sub: '강약 흐름·끝까지 유지' },
};

const state = {
  lang: 'en',
  aiEnabled: false,
  rubrics: {},
  scripts: [],
  activeScript: null,
  attempts: [],
  activeAttempt: null,
  pendingDraft: null,
  lastUploadedDraft: null,
  errorSaveDraft: null,
  pollTimer: 0,
  pollGen: 0,
  evalGen: 0,
  attemptsFetchGen: 0,
  loadTimerId: 0,
  loadStartedAt: 0,
  scoreAnimRaf: 0,
  toastTimer: 0,
  recTapHintShown: false,
  segmentStopAt: null,
  programmaticSeek: false,
  returnToResultAfterUnlock: false,
  stoppingRecord: false,
  recordDoneTimer: 0,
  autoNextSentence: (() => {
    try { return localStorage.getItem('pa:auto-next') !== 'false'; } catch { return true; }
  })(),
};

const $ = (id) => document.getElementById(id);
const recorder = createVoiceRecorder();

// Dual-channel (Web Audio L/R stereo panner) + solo track playback controller
const playCtrl = {
  gen: 0,
  activeKey: null,
  rafId: 0,
  autoNextTimer: 0,
  audioCtx: null,
  sources: [],
  bufferCache: new Map(), // cacheKey -> Promise<AudioBuffer> (LRU max 2)
  envCache: new Map(), // cacheKey -> 10ms envelope (LRU max 2)
  cleanups: [],
  onStopUi: null,
};

const api = createApiClient({
  onUnauthorized(msg) {
    stopPolling();
    stopLoadTimer();
    disposeCompareAudio();
    closeShadowSheet();
    shadowCtrl.modelContourCache.clear();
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

function formatSecLabel(sec) {
  const n = Math.max(0, Number(sec) || 0);
  return `${n.toFixed(1)}초`;
}

function formatRelativeOrDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    const diffMin = Math.floor((Date.now() - d.getTime()) / 60_000);
    if (diffMin >= 0 && diffMin < 3) return '방금 전';
    if (diffMin >= 3 && diffMin < 60) return `${diffMin}분 전`;
    return formatDate(iso);
  } catch {
    return '';
  }
}

function formatDayGroupLabel(iso) {
  if (!iso) return '기타';
  try {
    const d = new Date(iso);
    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dayStart = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const diffDays = Math.round((todayStart - dayStart) / 86_400_000);
    if (diffDays === 0) return '오늘';
    if (diffDays === 1) return '어제';
    return `${d.getMonth() + 1}월 ${d.getDate()}일`;
  } catch {
    return '기타';
  }
}

function showToast(msg) {
  const el = $('pa-toast');
  if (!el || !msg) return;
  if (state.toastTimer) {
    clearTimeout(state.toastTimer);
    state.toastTimer = 0;
  }
  el.textContent = msg;
  el.hidden = false;
  state.toastTimer = setTimeout(() => {
    state.toastTimer = 0;
    el.hidden = true;
  }, 2200);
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

function scoreToGradeLabel(score) {
  const n = Number(score) || 0;
  if (n >= 95) return 'S';
  if (n >= 88) return 'A+';
  if (n >= 78) return 'A';
  if (n >= 62) return 'B';
  if (n >= 45) return 'C';
  if (n >= 25) return 'D';
  return 'F';
}

function simToLevel(sim) {
  const n = Number(sim);
  if (!Number.isFinite(n)) return 'fair';
  if (n >= 85) return 'good';
  if (n >= 65) return 'fair';
  return 'low';
}

function showView(name) {
  if (name !== 'result') {
    disposeCompareAudio();
    if (state.scoreAnimRaf) {
      cancelAnimationFrame(state.scoreAnimRaf);
      state.scoreAnimRaf = 0;
    }
  }
  if (name !== 'practice') {
    if ($('dialog-history')?.open) $('dialog-history').close();
  }
  $('view-lock').hidden = name !== 'lock';
  $('view-list').hidden = name !== 'list';
  $('view-practice').hidden = name !== 'practice';
  $('view-result').hidden = name !== 'result';
  try { window.scrollTo({ top: 0, behavior: 'instant' }); } catch { window.scrollTo(0, 0); }
}

function prefersReducedMotion() {
  try {
    return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function bindDuetPlayer(audioEl, { playBtn, seekInput, fillEl, timeEl, labelName, onBeforePlay } = {}) {
  if (!audioEl || !playBtn || !seekInput || !fillEl || !timeEl) return () => {};
  let scrubbing = false;
  let pendingSeekRatio = null;
  const fallbackDur = () => {
    const d = Number(audioEl.duration);
    if (Number.isFinite(d) && d > 0) return d;
    const hinted = Number(audioEl.dataset.fallbackDuration || 0);
    return Number.isFinite(hinted) && hinted > 0 ? hinted : 0;
  };

  const syncUi = () => {
    const playing = !audioEl.paused && !audioEl.ended;
    playBtn.classList.toggle('is-playing', playing);
    playBtn.setAttribute('aria-label', playing ? `${labelName || '오디오'} 일시정지` : `${labelName || '오디오'} 재생`);
    const dur = fallbackDur();
    const cur = Math.max(0, Number(audioEl.currentTime) || 0);
    const ratio = pendingSeekRatio !== null ? pendingSeekRatio : dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    if (!scrubbing) {
      seekInput.value = String(Math.round(ratio * 1000));
      fillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
    }
    timeEl.textContent = `${formatShortTime(pendingSeekRatio !== null ? pendingSeekRatio * dur : cur)} / ${formatShortTime(dur)}`;
  };

  const applyPendingSeek = () => {
    if (pendingSeekRatio === null) return;
    const dur = Number(audioEl.duration);
    if (Number.isFinite(dur) && dur > 0) {
      const target = pendingSeekRatio * dur;
      pendingSeekRatio = null;
      try { audioEl.currentTime = target; } catch { /* ignore */ }
    }
  };

  const onPlayClick = () => {
    if (recorder.isRecording() || state.stoppingRecord) return;
    if (!audioEl.paused && !audioEl.ended) {
      audioEl.pause();
      return;
    }
    if (typeof onBeforePlay === 'function') onBeforePlay();
    setPlaybackAudioSession();
    if (audioEl.readyState >= 1) applyPendingSeek();
    audioEl.play().catch(() => {});
  };

  const onSeekInput = () => {
    scrubbing = true;
    const ratio = Math.max(0, Math.min(1, Number(seekInput.value) / 1000));
    fillEl.style.transform = `scaleX(${ratio.toFixed(4)})`;
    const dur = fallbackDur();
    if (dur > 0) {
      timeEl.textContent = `${formatShortTime(ratio * dur)} / ${formatShortTime(dur)}`;
    }
  };

  const onSeekCommit = () => {
    scrubbing = false;
    const ratio = Math.max(0, Math.min(1, Number(seekInput.value) / 1000));
    if (state.segmentStopAt && state.segmentStopAt.el === audioEl) {
      state.segmentStopAt = null;
      if (audioEl === $('model-audio')) clearSegmentPlayingUi();
    }
    const dur = Number(audioEl.duration);
    if (audioEl.readyState >= 1 && Number.isFinite(dur) && dur > 0) {
      pendingSeekRatio = null;
      try { audioEl.currentTime = ratio * dur; } catch { /* ignore */ }
    } else {
      pendingSeekRatio = ratio;
    }
    syncUi();
  };

  playBtn.addEventListener('click', onPlayClick);
  seekInput.addEventListener('input', onSeekInput);
  seekInput.addEventListener('change', onSeekCommit);
  audioEl.addEventListener('loadedmetadata', () => {
    applyPendingSeek();
    syncUi();
  });
  audioEl.addEventListener('emptied', () => {
    pendingSeekRatio = null;
    syncUi();
  });
  const events = ['play', 'pause', 'ended', 'timeupdate', 'durationchange'];
  for (const ev of events) audioEl.addEventListener(ev, syncUi);
  syncUi();

  return syncUi;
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

function setPlaybackAudioSession() {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = 'playback';
    }
  } catch {
    // ignore unsupported browsers
  }
}

function pauseAllAudio(clearSrc = false) {
  stopPlayback();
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
    playCtrl.bufferCache.delete(`user:${state.lastUploadedDraft.attemptId}`);
  }
  revokeDraft(state.lastUploadedDraft);
  state.lastUploadedDraft = null;
}

function clearSegmentPlayingUi() {
  for (const b of document.querySelectorAll('#script-segments .seg-btn')) {
    b.classList.remove('is-playing');
    const idx = Number(b.dataset.idx);
    if (Number.isInteger(idx)) b.setAttribute('aria-label', `${idx + 1}번 문장 기준 보이스 재생`);
  }
}

function setShadowAudioSession(type) {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = type;
    }
  } catch {
    // ignore unsupported browsers
  }
}

function setModelPlaying(isPlaying) {
  const card = document.querySelector('.model-card');
  if (card) card.dataset.playing = isPlaying ? 'true' : 'false';
  if (!isPlaying) clearSegmentPlayingUi();
}

const LEVEL_BAR_WEIGHTS = [0.55, 0.85, 1.0, 0.8, 0.5];

function setRecLevelBars(rms) {
  const container = $('rec-level-bars');
  if (!container) return;
  const bars = container.children;
  for (let i = 0; i < bars.length; i++) {
    const w = LEVEL_BAR_WEIGHTS[i] ?? 0.7;
    const lv = rms > 0.01 ? Math.max(0.2, Math.min(1, 0.2 + rms * 0.9 * w)) : 0.2;
    bars[i].style.setProperty('--lv', lv.toFixed(3));
  }
}

function setRecordState(mode, label) {
  const btn = $('btn-record');
  if (!btn) return;
  if (state.recordDoneTimer) {
    clearTimeout(state.recordDoneTimer);
    state.recordDoneTimer = 0;
  }
  const prevState = btn.dataset.state;
  const isRec = mode === 'recording';
  const isBusy = isRec || mode === 'converting';
  btn.dataset.state = mode;
  btn.classList.toggle('recording', isRec);
  if (label !== undefined) btn.textContent = label;
  const dock = $('rec-dock');
  if (dock) dock.dataset.state = mode;
  const pv = $('view-practice');
  if (pv) pv.dataset.recording = isRec ? 'true' : 'false';
  const uploadInput = $('file-upload-input');
  if (uploadInput) uploadInput.disabled = isBusy;
  const srStatus = $('rec-sr-status');
  if (srStatus && prevState !== mode) {
    if (isRec) srStatus.textContent = '녹음을 시작했습니다.';
    else if (prevState === 'recording') srStatus.textContent = '녹음을 종료했습니다.';
  }
  if (!isRec) {
    btn.style.setProperty('--rec-level', '0');
    setRecLevelBars(0);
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
  closeShadowSheet();
  shadowCtrl.modelContourCache.clear();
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
  state.rubrics = {};
  state.returnToResultAfterUnlock = false;
  $('script-list').innerHTML = '';
  $('script-segments').innerHTML = '';
  $('history-list').innerHTML = '';
  $('history-sheet-list').innerHTML = '';
  $('result-done-root').innerHTML = '';
  if ($('dialog-history')?.open) $('dialog-history').close();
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

// ---------- V3 Flex Span Wave Bars Renderer (Zero Overflow) ----------
function buildV3WaveBarsHtml(values, barCount = 32, includePlayhead = true) {
  const src = Array.isArray(values) && values.length ? values : new Array(barCount).fill(0.1);
  const n = Math.max(8, barCount);
  const parts = [];
  for (let i = 0; i < n; i++) {
    const idx = Math.min(src.length - 1, Math.floor((i * src.length) / n));
    const v = Math.max(0, Math.min(1, Number(src[idx]) || 0));
    const pct = Math.max(10, Math.round(v * 100));
    const silent = v < 0.14 ? ' is-silent' : '';
    parts.push(`<span class="v3-bar${silent}" style="--h:${pct}%"></span>`);
  }
  if (includePlayhead) {
    parts.push('<i class="wave-playhead" style="--pos:0%"></i>');
  }
  return parts.join('');
}

// ---------- Playback Engine (Solo Track HTMLAudio + Dual-Channel L/R Stereo Web Audio) ----------
function stopPlayback({ keepAttemptAudio = false } = {}) {
  playCtrl.gen += 1;
  playCtrl.activeKey = null;
  if (playCtrl.rafId) {
    cancelAnimationFrame(playCtrl.rafId);
    playCtrl.rafId = 0;
  }
  if (playCtrl.autoNextTimer) {
    clearTimeout(playCtrl.autoNextTimer);
    playCtrl.autoNextTimer = 0;
  }
  for (const src of playCtrl.sources) {
    try { src.onended = null; src.stop(); } catch { /* ignore */ }
    try { src.disconnect(); } catch { /* ignore */ }
  }
  playCtrl.sources = [];
  for (const fn of playCtrl.cleanups) {
    try { fn(); } catch { /* ignore */ }
  }
  playCtrl.cleanups = [];
  state.segmentStopAt = null;
  try { $('model-audio')?.pause(); } catch { /* ignore */ }
  try { $('user-audio-engine')?.pause(); } catch { /* ignore */ }
  if (!keepAttemptAudio) {
    try { $('attempt-audio')?.pause(); } catch { /* ignore */ }
  }
  if (typeof playCtrl.onStopUi === 'function') {
    const fn = playCtrl.onStopUi;
    playCtrl.onStopUi = null;
    try { fn(); } catch { /* ignore */ }
  }
}

function disposeCompareAudio() {
  stopPlayback();
  playCtrl.bufferCache.clear();
  playCtrl.envCache.clear();
  if (playCtrl.audioCtx) {
    const c = playCtrl.audioCtx;
    playCtrl.audioCtx = null;
    c.close().catch(() => {});
  }
}

function getMonoSamplesFromBuffer(buf) {
  if (!buf || !buf.length) return new Float32Array(0);
  if (buf.numberOfChannels === 1) return buf.getChannelData(0);
  const len = buf.length;
  const out = new Float32Array(len);
  const chCount = buf.numberOfChannels;
  for (let c = 0; c < chCount; c++) {
    const data = buf.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += data[i] / chCount;
  }
  return out;
}

function get10msEnvelopeForBuffer(cacheKey, buf) {
  if (!buf) return null;
  if (playCtrl.envCache.has(cacheKey)) return playCtrl.envCache.get(cacheKey);
  const mono = getMonoSamplesFromBuffer(buf);
  const env = extract10msEnvelope(mono, buf.sampleRate);
  if (playCtrl.envCache.size >= 4) {
    const oldest = playCtrl.envCache.keys().next().value;
    if (oldest !== undefined) playCtrl.envCache.delete(oldest);
  }
  playCtrl.envCache.set(cacheKey, env);
  return env;
}

function getDecodedAudioBuffer(cacheKey, url, fallbackBlob = null) {
  if (!url && !fallbackBlob) return Promise.reject(new Error('재생할 음원이 없습니다.'));
  if (playCtrl.bufferCache.has(cacheKey)) {
    const hit = playCtrl.bufferCache.get(cacheKey);
    playCtrl.bufferCache.delete(cacheKey);
    playCtrl.bufferCache.set(cacheKey, hit);
    return hit;
  }
  if (!playCtrl.audioCtx) {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return Promise.reject(new Error('이 브라우저는 동시 재생을 지원하지 않습니다.'));
    playCtrl.audioCtx = new Ctx();
  }
  const ctx = playCtrl.audioCtx;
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

  if (playCtrl.bufferCache.size >= 2) {
    const oldest = playCtrl.bufferCache.keys().next().value;
    if (oldest !== undefined) playCtrl.bufferCache.delete(oldest);
  }
  playCtrl.bufferCache.set(cacheKey, promise);
  promise.catch(() => {
    if (playCtrl.bufferCache.get(cacheKey) === promise) {
      playCtrl.bufferCache.delete(cacheKey);
    }
  });
  return promise;
}

function preDecodeResultAudio(script, attempt, userBlob) {
  // Pre-decode silently on entering result view so first tap on Dual Play is instant
  if (!script?.model_audio_url && !attempt?.user_audio_url && !userBlob) return;
  if (script?.model_audio_url) {
    getDecodedAudioBuffer(`model:${script.id}`, script.model_audio_url).catch(() => {});
  }
  if (attempt?.user_audio_url || userBlob) {
    getDecodedAudioBuffer(`user:${attempt.id}`, attempt.user_audio_url, userBlob).catch(() => {});
  }
}

function seekAndPlayElement(audioEl, startSec, onError) {
  const s = Math.max(0, Number(startSec) || 0);
  audioEl.defaultPlaybackRate = 1.0;
  audioEl.playbackRate = 1.0;
  const handleErr = (e) => { if (typeof onError === 'function') onError(e); };
  audioEl.addEventListener('error', handleErr, { once: true });
  playCtrl.cleanups.push(() => audioEl.removeEventListener('error', handleErr));

  const doPlay = () => {
    const p = audioEl.play();
    if (p && typeof p.then === 'function') p.catch((e) => handleErr(e));
  };

  if (audioEl.readyState >= 1) {
    state.programmaticSeek = true;
    try { audioEl.currentTime = s; } catch { /* ignore */ }
    setTimeout(() => { state.programmaticSeek = false; }, 150);
    doPlay();
  } else {
    const onMeta = () => {
      state.programmaticSeek = true;
      try { audioEl.currentTime = s; } catch { /* ignore */ }
      setTimeout(() => { state.programmaticSeek = false; }, 150);
      audioEl.playbackRate = 1.0;
    };
    audioEl.addEventListener('loadedmetadata', onMeta, { once: true });
    playCtrl.cleanups.push(() => audioEl.removeEventListener('loadedmetadata', onMeta));
    doPlay();
  }
}

function startSoloPlayback({
  key,
  isModel,
  url,
  startSec,
  endSec,
  rowEl,
  headEl,
  btnEl,
  idleBtnHtml,
  statusEl,
}) {
  if (playCtrl.activeKey === key) {
    stopPlayback();
    return;
  }
  stopPlayback();
  setPlaybackAudioSession();
  const gen = ++playCtrl.gen;
  playCtrl.activeKey = key;

  const resetUi = (preserveStatus = false) => {
    rowEl?.classList.remove('is-playing');
    if (headEl) headEl.style.setProperty('--pos', '0%');
    if (btnEl) {
      btnEl.classList.remove('is-playing');
      btnEl.setAttribute('aria-pressed', 'false');
      if (idleBtnHtml) btnEl.innerHTML = idleBtnHtml;
    }
    if (!preserveStatus && statusEl) statusEl.textContent = '';
  };
  playCtrl.onStopUi = () => resetUi(false);

  if (!url) {
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = isModel ? '기준 보이스 음원이 없습니다.' : '이 구간은 녹음되지 않았습니다.';
    return;
  }

  rowEl?.classList.add('is-playing');
  if (btnEl) {
    btnEl.classList.add('is-playing');
    btnEl.setAttribute('aria-pressed', 'true');
    btnEl.innerHTML = '<span class="ico">■</span>멈춤';
  }
  if (statusEl) statusEl.textContent = isModel ? '기준 보이스 재생 중' : '내 녹음 재생 중';

  const audioEl = isModel ? $('model-audio') : $('user-audio-engine');
  if (audioEl.src !== url) audioEl.src = url;

  const s = Math.max(0, Number(startSec) || 0);
  const e = Math.max(s + 0.3, Number(endSec) || s + 2);
  const span = Math.max(0.2, e - s);
  const wallStart = performance.now();

  seekAndPlayElement(audioEl, s, () => {
    if (gen !== playCtrl.gen) return;
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = '재생을 시작하지 못했습니다. 다시 눌러 주세요.';
  });

  const tick = () => {
    if (gen !== playCtrl.gen) return;
    if ((performance.now() - wallStart) / 1000 > span + 8) {
      stopPlayback();
      return;
    }
    const cur = Number(audioEl.currentTime || 0);
    const pct = Math.max(0, Math.min(100, ((cur - s) / span) * 100));
    if (headEl) headEl.style.setProperty('--pos', `${pct.toFixed(1)}%`);
    if (cur >= e - 0.04 || audioEl.ended) {
      audioEl.pause();
      stopPlayback();
      return;
    }
    playCtrl.rafId = requestAnimationFrame(tick);
  };
  playCtrl.rafId = requestAnimationFrame(tick);
}

async function startDualComparePlayback({
  key,
  modelCacheKey,
  userCacheKey,
  modelUrl,
  userUrl,
  userBlob,
  slices, // Array of { mStart, mEnd, uStart, uEnd }
  modelRowEl,
  userRowEl,
  modelHeadEl,
  userHeadEl,
  btnEl,
  idleBtnHtml,
  statusEl,
}) {
  if (playCtrl.activeKey === key) {
    stopPlayback();
    return;
  }
  stopPlayback();
  setPlaybackAudioSession();
  const gen = ++playCtrl.gen;
  playCtrl.activeKey = key;

  const resetUi = (preserveStatus = false) => {
    modelRowEl?.classList.remove('is-playing');
    userRowEl?.classList.remove('is-playing');
    if (modelHeadEl) modelHeadEl.style.setProperty('--pos', '0%');
    if (userHeadEl) userHeadEl.style.setProperty('--pos', '0%');
    if (btnEl) {
      btnEl.classList.remove('is-playing');
      btnEl.setAttribute('aria-pressed', 'false');
      if (idleBtnHtml) btnEl.innerHTML = idleBtnHtml;
    }
    if (!preserveStatus && statusEl) statusEl.textContent = '';
  };
  playCtrl.onStopUi = () => resetUi(false);

  if (!Array.isArray(slices) || !slices.length || (!userUrl && !userBlob)) {
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = '비교할 녹음 구간이 없습니다.';
    return;
  }

  modelRowEl?.classList.add('is-playing');
  userRowEl?.classList.add('is-playing');
  if (btnEl) {
    btnEl.classList.add('is-playing');
    btnEl.setAttribute('aria-pressed', 'true');
    btnEl.innerHTML = '<span>■ 동시 비교 멈춤</span>';
  }

  try {
    if (!playCtrl.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('이 브라우저는 동시 재생을 지원하지 않습니다.');
      playCtrl.audioCtx = new Ctx();
    }
    if (playCtrl.audioCtx.state !== 'running') {
      await playCtrl.audioCtx.resume();
    }
    if (playCtrl.audioCtx.state !== 'running') {
      throw new Error('오디오 출력이 일시 중단 상태입니다. 다시 눌러 주세요.');
    }
    if (statusEl) statusEl.textContent = '동시 비교 준비 중... (이어폰 왼쪽: 기준 · 오른쪽: 나)';

    const [mBuf, uBuf] = await Promise.all([
      getDecodedAudioBuffer(modelCacheKey, modelUrl),
      getDecodedAudioBuffer(userCacheKey, userUrl, userBlob),
    ]);
    if (gen !== playCtrl.gen || !playCtrl.audioCtx) return;

    const ctx = playCtrl.audioCtx;
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
      if (ctx.state !== 'running') throw new Error('오디오 출력이 중단되었습니다.');
    }

    const hasPanner = typeof ctx.createStereoPanner === 'function';
    let mOut = ctx.destination;
    let uOut = ctx.destination;
    if (hasPanner) {
      const mPan = ctx.createStereoPanner();
      mPan.pan.value = -1.0; // Full Left = Model
      mPan.connect(ctx.destination);
      mOut = mPan;
      const uPan = ctx.createStereoPanner();
      uPan.pan.value = 1.0; // Full Right = User
      uPan.connect(ctx.destination);
      uOut = uPan;
    }

    // Schedule each matched slice sequentially so multi-sentence recordings stay re-aligned!
    const baseTime = ctx.currentTime + 0.04;
    let cursor = 0;
    const timelineSlots = [];
    const scheduledSources = [];

    for (const sl of slices) {
      const mS = Math.max(0, Math.min(mBuf.duration - 0.1, Number(sl.mStart) || 0));
      const mE = Math.min(mBuf.duration, Math.max(mS + 0.2, Number(sl.mEnd) || mBuf.duration));
      const uS = Math.max(0, Math.min(uBuf.duration - 0.1, Number(sl.uStart) || 0));
      const uE = Math.min(uBuf.duration, Math.max(uS + 0.2, Number(sl.uEnd) || uBuf.duration));
      const mDur = Math.max(0.15, mE - mS);
      const uDur = Math.max(0.15, uE - uS);
      const slotDur = Math.max(mDur, uDur);

      const mSrc = ctx.createBufferSource();
      mSrc.buffer = mBuf;
      mSrc.connect(mOut);
      mSrc.start(baseTime + cursor, mS, mDur);

      const uSrc = ctx.createBufferSource();
      uSrc.buffer = uBuf;
      uSrc.connect(uOut);
      uSrc.start(baseTime + cursor, uS, uDur);

      scheduledSources.push(mSrc, uSrc);
      timelineSlots.push({ startOffset: cursor, mDur, uDur, slotDur });
      cursor += slotDur + (slices.length > 1 ? 0.25 : 0);
    }

    const totalDur = Math.max(0.2, cursor);
    playCtrl.sources = scheduledSources;
    if (statusEl) statusEl.textContent = '동시 재생 중 · 이어폰 왼쪽: 기준 보이스 / 오른쪽: 내 녹음';

    const wallStart = performance.now();
    const tick = () => {
      if (gen !== playCtrl.gen) return;
      const wallElapsed = (performance.now() - wallStart) / 1000;
      if (ctx.state !== 'running' || wallElapsed > totalDur + 3) {
        stopPlayback();
        return;
      }
      const elapsed = Math.max(0, ctx.currentTime - baseTime);
      const pct = Math.min(100, (elapsed / totalDur) * 100);
      if (modelHeadEl) modelHeadEl.style.setProperty('--pos', `${pct.toFixed(1)}%`);
      if (userHeadEl) userHeadEl.style.setProperty('--pos', `${pct.toFixed(1)}%`);
      if (elapsed >= totalDur + 0.06) {
        stopPlayback();
        return;
      }
      playCtrl.rafId = requestAnimationFrame(tick);
    };
    playCtrl.rafId = requestAnimationFrame(tick);
  } catch (err) {
    if (gen !== playCtrl.gen) return;
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = err?.message || '동시 재생을 시작하지 못했습니다. 파형을 탭해 단독으로 들어보세요.';
  }
}

async function playAlignedSentence({
  mode,
  cardData,
  modelCacheKey,
  userCacheKey,
  modelUrl,
  userUrl,
  userBlob,
  seekSec = 0,
  isSeek = false,
  cardEl,
  btnEl,
  mirrorEl,
  statusEl,
  onAutoNext,
}) {
  const key = `seg-${cardData.idx}-${mode}`;
  if (playCtrl.activeKey === key && !isSeek) {
    stopPlayback();
    return;
  }
  stopPlayback();
  setPlaybackAudioSession();
  const gen = ++playCtrl.gen;
  playCtrl.activeKey = key;

  const resetUi = (preserveStatus = false) => {
    if (cardEl) {
      delete cardEl.dataset.playing;
      cardEl.removeAttribute('aria-current');
    }
    if (mirrorEl) {
      mirrorEl.style.setProperty('--pos', '0');
      mirrorEl.setAttribute('aria-valuenow', '0');
      mirrorEl.setAttribute('aria-valuetext', '0초');
    }
    if (btnEl) btnEl.setAttribute('aria-pressed', 'false');
    if (!preserveStatus && statusEl) statusEl.textContent = '';
  };
  playCtrl.onStopUi = () => resetUi(false);

  const needModel = mode === 'model' || mode === 'both';
  const needUser = mode === 'mine' || mode === 'both';
  if ((needModel && !modelUrl) || (needUser && !userUrl && !userBlob)) {
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = needUser ? '이 문장은 녹음되지 않았습니다.' : '기준 보이스 음원이 없습니다.';
    return;
  }

  if (cardEl) {
    cardEl.dataset.playing = 'true';
    cardEl.setAttribute('aria-current', 'true');
  }
  if (btnEl) btnEl.setAttribute('aria-pressed', 'true');

  try {
    if (!playCtrl.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('이 브라우저는 오디오 재생을 지원하지 않습니다.');
      playCtrl.audioCtx = new Ctx();
    }
    const ctx = playCtrl.audioCtx;
    if (ctx.state !== 'running') await ctx.resume();
    if (ctx.state !== 'running') throw new Error('오디오 출력이 일시 중단 상태입니다. 다시 눌러 주세요.');

    if (statusEl && mode === 'both') {
      statusEl.textContent = '동시 비교 준비 중...';
    }

    const [mBuf, uBuf] = await Promise.all([
      needModel ? getDecodedAudioBuffer(modelCacheKey, modelUrl) : Promise.resolve(null),
      needUser ? getDecodedAudioBuffer(userCacheKey, userUrl, userBlob) : Promise.resolve(null),
    ]);
    if (gen !== playCtrl.gen || !playCtrl.audioCtx) return;
    if (ctx.state !== 'running') {
      await ctx.resume().catch(() => {});
      if (ctx.state !== 'running') throw new Error('오디오 출력이 중단되었습니다.');
    }

    const P = 0.05;
    const POST_ROLL = 0.12;
    const clampedSeek = Math.max(0, Math.min(cardData.maxDur - 0.05, Number(seekSec) || 0));
    const usePreRoll = clampedSeek <= 0.001;
    const pr = usePreRoll ? Math.min(P, Math.max(0, cardData.refOnset - cardData.refPrevOffset)) : 0;
    const pu = usePreRoll ? Math.min(P, Math.max(0, cardData.userOnset - cardData.userPrevOffset)) : 0;
    const baseT = ctx.currentTime + 0.05;
    const onsetWallTime = usePreRoll ? baseT + P : baseT;
    const hasPanner = typeof ctx.createStereoPanner === 'function';

    // Loudness matching in dual mode (±12dB cap + peak limiter + 0.72 dual headroom to prevent clipping)
    let modelGainLevel = mode === 'both' ? 0.72 : 1.0;
    let userGainLevel = mode === 'both' ? 0.72 : 1.0;
    if (mode === 'both' && mBuf && uBuf) {
      const mStats = computeSegmentRmsAndPeakFromSamples(mBuf.getChannelData(0), mBuf.sampleRate, cardData.refOnset, cardData.refOffset);
      const uStats = computeSegmentRmsAndPeakFromSamples(uBuf.getChannelData(0), uBuf.sampleRate, cardData.userOnset, cardData.userOffset);
      if (mStats.rms > 1e-4 && uStats.rms > 1e-4) {
        let ratio = Math.max(0.25, Math.min(4.0, mStats.rms / uStats.rms));
        if (uStats.peak > 1e-4) ratio = Math.min(ratio, 0.89 / uStats.peak);
        userGainLevel = ratio * 0.72;
      }
      if (mStats.peak > 1e-4) {
        modelGainLevel = Math.min(1.0, 0.89 / mStats.peak) * 0.72;
      }
    }

    const scheduled = [];
    const scheduleTrack = (buf, bufOffset, playDur, startWhen, panVal, gainTarget) => {
      if (!buf || playDur < 0.03 || bufOffset >= buf.duration - 0.02) return;
      const safeDur = Math.min(playDur, buf.duration - bufOffset);
      if (safeDur < 0.03) return;
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const gain = ctx.createGain();
      const fadeIn = Math.min(0.005, safeDur * 0.25);
      const fadeOut = Math.min(0.01, safeDur * 0.25);
      gain.gain.setValueAtTime(0.0001, startWhen);
      gain.gain.linearRampToValueAtTime(gainTarget, startWhen + fadeIn);
      gain.gain.setValueAtTime(gainTarget, Math.max(startWhen + fadeIn, startWhen + safeDur - fadeOut));
      gain.gain.linearRampToValueAtTime(0.0001, startWhen + safeDur);
      src.connect(gain);
      if (hasPanner && panVal !== 0) {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panVal;
        gain.connect(panner);
        panner.connect(ctx.destination);
      } else {
        gain.connect(ctx.destination);
      }
      src.start(startWhen, bufOffset, safeDur);
      scheduled.push(src);
    };

    if (needModel && mBuf) {
      const mStartOff = usePreRoll ? Math.max(0, cardData.refOnset - pr) : cardData.refOnset + clampedSeek;
      const mEndOff = Math.min(mBuf.duration, cardData.refOffset + POST_ROLL);
      const mWhen = usePreRoll ? baseT + (P - pr) : baseT;
      scheduleTrack(mBuf, mStartOff, mEndOff - mStartOff, mWhen, mode === 'both' ? -0.6 : 0, modelGainLevel);
    }
    if (needUser && uBuf) {
      const uStartOff = usePreRoll ? Math.max(0, cardData.userOnset - pu) : cardData.userOnset + clampedSeek;
      const uEndOff = Math.min(uBuf.duration, cardData.userOffset + POST_ROLL);
      const uWhen = usePreRoll ? baseT + (P - pu) : baseT;
      scheduleTrack(uBuf, uStartOff, uEndOff - uStartOff, uWhen, mode === 'both' ? 0.6 : 0, userGainLevel);
    }

    if (!scheduled.length) {
      stopPlayback();
      return;
    }

    playCtrl.sources = scheduled;
    if (statusEl) statusEl.textContent = '';

    const activeSpan = mode === 'model' ? cardData.refDur : mode === 'mine' ? cardData.userDur : cardData.maxDur;
    const stopAtSec = activeSpan + POST_ROLL;
    const maxAxis = Math.max(0.1, cardData.maxDur);
    const wallStart = performance.now();

    const tick = () => {
      if (gen !== playCtrl.gen) return;
      const wallElapsed = (performance.now() - wallStart) / 1000;
      if (ctx.state !== 'running' || wallElapsed > stopAtSec + 3) {
        stopPlayback();
        return;
      }
      const outLat = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
      const elapsed = Math.max(0, ctx.currentTime - onsetWallTime - outLat) + clampedSeek;
      const clampedNow = Math.min(elapsed, maxAxis);
      const pos = Math.max(0, Math.min(1, clampedNow / maxAxis));
      if (mirrorEl) {
        mirrorEl.style.setProperty('--pos', pos.toFixed(4));
        mirrorEl.setAttribute('aria-valuenow', clampedNow.toFixed(1));
        mirrorEl.setAttribute('aria-valuetext', `${clampedNow.toFixed(1)}초`);
      }
      if (elapsed >= stopAtSec) {
        const shouldAdvance = mode === 'both' && state.autoNextSentence && typeof onAutoNext === 'function';
        stopPlayback();
        if (shouldAdvance) {
          const nextGen = playCtrl.gen;
          playCtrl.autoNextTimer = setTimeout(() => {
            playCtrl.autoNextTimer = 0;
            if (nextGen === playCtrl.gen && state.autoNextSentence && !document.hidden) onAutoNext();
          }, 400);
        }
        return;
      }
      playCtrl.rafId = requestAnimationFrame(tick);
    };
    playCtrl.rafId = requestAnimationFrame(tick);
  } catch (err) {
    if (gen !== playCtrl.gen) return;
    playCtrl.onStopUi = () => resetUi(true);
    stopPlayback();
    if (statusEl) statusEl.textContent = err?.message || '재생을 시작하지 못했습니다. 다시 시도해 주세요.';
  }
}

// ---------- Script List ----------
async function loadScripts() {
  const data = await api.getScripts();
  state.scripts = data.scripts || [];
  state.aiEnabled = Boolean(data.aiEnabled);
  state.rubrics = {};
  for (const r of data.rubrics || []) state.rubrics[r.lang] = r;
  renderScriptList();
}

function renderScriptList() {
  const banner = $('list-banner');
  if (!state.aiEnabled) {
    banner.hidden = false;
    banner.textContent = '현재 AI API 키 연결 전입니다. 기준 보이스 듣기·녹음·파형 비교는 바로 사용할 수 있습니다.';
  } else {
    banner.hidden = true;
  }

  const list = state.scripts;
  const el = $('script-list');
  if (!list.length) {
    el.innerHTML = `<div class="card"><p class="muted">등록된 방송문이 아직 없습니다. 상단의 <strong>+ 방송문 추가</strong>로 기준 보이스와 대본을 올려보세요.</p></div>`;
    return;
  }
  el.innerHTML = list
    .map((s) => {
      const latest = s.latest_attempt;
      let scoreHtml = '<span class="script-score is-empty">미연습</span>';
      if (latest?.status === 'done' && latest.total_score !== null && Number.isFinite(Number(latest.total_score))) {
        scoreHtml = `<span class="script-score">최근 <strong>${Number(latest.total_score)}</strong>점</span>`;
      } else if (latest?.status === 'acoustic_only') {
        scoreHtml = '<span class="script-score is-muted">음향 저장</span>';
      } else if (latest?.status === 'pending') {
        scoreHtml = '<span class="script-score is-pending">분석 중</span>';
      }
      return `
        <button type="button" class="script-item" data-id="${escapeHtml(s.id)}">
          <div class="script-item-top">
            <span class="script-item-title">${escapeHtml(s.title)}</span>
            ${scoreHtml}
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

// ---------- Practice View ----------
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

function renderSegments(script) {
  const segs = getScriptSegments(script);
  const el = $('script-segments');
  el.innerHTML = segs
    .map((s, i) => {
      const startNum = s.start_sec != null && Number.isFinite(Number(s.start_sec)) ? Number(s.start_sec) : null;
      const endNum = s.end_sec != null && Number.isFinite(Number(s.end_sec)) ? Number(s.end_sec) : null;
      const hasSlice = startNum !== null && endNum !== null && endNum > startNum + 0.1;
      const startAttr = startNum !== null ? String(startNum) : '';
      const endAttr = endNum !== null ? String(endNum) : '';
      return `
        <div class="seg-item${hasSlice ? ' has-shadow' : ''}" data-idx="${i}">
          <button type="button" class="seg-btn" data-idx="${i}" data-start="${startAttr}" data-end="${endAttr}" aria-label="${i + 1}번 문장 기준 보이스 재생">
            <span class="seg-play-cue" aria-hidden="true">
              <svg class="seg-ico-play" viewBox="0 0 24 24" focusable="false"><path d="M8.5 6.5v11l9-5.5z" fill="currentColor"/></svg>
              <span class="seg-ico-eq"><i></i><i></i><i></i></span>
            </span>
            <span class="seg-text">${renderScriptHtml(s.text)}</span>
          </button>
          ${
            hasSlice
              ? `<div class="seg-shadow-wrap"><button type="button" class="seg-shadow-btn" data-shadow-idx="${i}"><svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M9 21h6"/></svg><span>따라 말하기</span></button></div>`
              : ''
          }
        </div>
      `;
    })
    .join('');

  for (const itemEl of el.querySelectorAll('.seg-item')) {
    const btn = itemEl.querySelector('.seg-btn');
    if (!btn) continue;
    btn.addEventListener('click', () => {
      // 녹음 중에는 기준 보이스가 마이크에 섞이지 않도록 재생을 차단하고 현재 읽는 문장 표시만 전환
      if (recorder.isRecording() || state.stoppingRecord) {
        const wasReading = itemEl.classList.contains('is-reading');
        for (const it of el.querySelectorAll('.seg-item')) {
          it.classList.remove('is-reading');
          it.querySelector('.seg-btn')?.classList.remove('is-reading');
        }
        if (!wasReading) {
          itemEl.classList.add('is-reading');
          btn.classList.add('is-reading');
        }
        if (!state.recTapHintShown) {
          state.recTapHintShown = true;
          showToast('녹음 중에는 기준 보이스가 재생되지 않아요');
        }
        return;
      }
      const audio = $('model-audio');
      const idx = Number(btn.dataset.idx);
      const isSamePlaying = btn.classList.contains('is-playing') && !audio.paused && !audio.ended;
      if (isSamePlaying) {
        audio.pause();
        state.segmentStopAt = null;
        return;
      }

      // Preserve tapped item's viewport Y when collapsing an active item above it
      const beforeTop = itemEl.getBoundingClientRect().top;
      const start = Number(btn.dataset.start);
      const end = Number(btn.dataset.end);
      for (const it of el.querySelectorAll('.seg-item')) {
        it.classList.remove('active');
        const b = it.querySelector('.seg-btn');
        if (!b) continue;
        b.classList.remove('active', 'is-playing');
        const bIdx = Number(b.dataset.idx);
        if (Number.isInteger(bIdx)) b.setAttribute('aria-label', `${bIdx + 1}번 문장 기준 보이스 재생`);
      }
      itemEl.classList.add('active');
      btn.classList.add('active', 'is-playing');
      const afterTop = itemEl.getBoundingClientRect().top;
      if (Math.abs(afterTop - beforeTop) > 1) {
        window.scrollBy({ top: afterTop - beforeTop, left: 0, behavior: 'instant' });
      }
      if (Number.isInteger(idx)) btn.setAttribute('aria-label', `${idx + 1}번 문장 재생 멈춤`);

      if (!btn.dataset.start || !Number.isFinite(start) || !Number.isFinite(end) || end <= start) {
        state.segmentStopAt = null;
        setPlaybackAudioSession();
        audio.play().catch(() => { clearSegmentPlayingUi(); });
        return;
      }
      setPlaybackAudioSession();
      playAudioSlice(audio, start, end);
    });

    const shadowBtn = itemEl.querySelector('.seg-shadow-btn');
    if (shadowBtn) {
      shadowBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        const sIdx = Number(shadowBtn.dataset.shadowIdx);
        if (Number.isInteger(sIdx)) openShadowPractice(sIdx);
      });
    }
  }
}

/* ---------- 문장별 듣고 따라 말하기 (실시간 억양 곡선 미니 시트) ---------- */

const shadowCtrl = {
  gen: 0,
  open: false,
  phase: 'idle', // idle | listening | mic-prep | speaking | finishing | compare | error
  segIdx: 0,
  micPrimed: false,
  modelContourCache: new Map(), // key: `${scriptId}:${segIdx}:${start}:${end}` (max 24 LRU)
  modelContour: null,
  modelSliceMono: null,
  modelSampleRate: 16000,
  userContour: null,
  userPcm: null,
  userSampleRate: 16000,
  aligned: null,
  dualPlaying: false,
  dualStarting: false,
  dualGen: 0,
  dualNodes: [],
  listenNode: null,
  listenGain: null,
  listenFallbackId: 0,
  rafId: 0,
  prepTimeoutId: 0,
  heartbeatId: 0,
  lastAudioProcessAt: 0,
  currentPlayheadSec: null,
  liveLevel: 0,
  micStream: null,
  micCtx: null,
  micProc: null,
  micSrc: null,
  micZeroGain: null,
  pendingAbortMic: null,
  micChunks: [],
  liveHzSamples: [],
  liveHzTimeline: [],
  liveLastVoicedIdx: 0,
  liveSpeechStarted: false,
  liveSpeechStartMs: 0,
  liveLastVoiceMs: 0,
  liveRmsWindow: [],
  liveMaxAxisSec: 4,
  errorState: null,
  resizeObs: null,
};

async function resumeAudioCtxWithTimeout(ctx, timeoutMs = 2500) {
  if (!ctx) return false;
  if (ctx.state === 'running') return true;
  let timer = 0;
  try {
    await Promise.race([
      ctx.resume(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('audio resume timeout')), timeoutMs);
      }),
    ]);
  } catch {
    return ctx.state === 'running';
  } finally {
    if (timer) clearTimeout(timer);
  }
  return ctx.state === 'running';
}

function buildLiveStFromHzTimeline(hzTimeline, hzSamples) {
  if (!hzTimeline.length || !hzSamples.length) return [];
  const sorted = hzSamples.slice().sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length * 0.5)] || 180;
  const raw = hzTimeline.map((hz) => {
    if (hz === null) return null;
    const st = 12 * Math.log2(hz / med);
    if (st < -11 || st > 13) return null;
    return Math.max(PITCH_ST_MIN, Math.min(PITCH_ST_MAX, st));
  });
  // Light 3-point median filter for live stability
  const m3 = raw.map((v, i) => {
    if (v === null) return null;
    const vals = [];
    for (let k = Math.max(0, i - 1); k <= Math.min(raw.length - 1, i + 1); k++) {
      if (raw[k] !== null) vals.push(raw[k]);
    }
    vals.sort((a, b) => a - b);
    const m = vals[Math.floor(vals.length / 2)];
    return Math.abs(v - m) > 4.0 ? null : m;
  });
  // Bridge short unvoiced consonant gaps (<= 320ms = 16 frames at 20ms hop)
  const bridged = m3.slice();
  let lastIdx = -1;
  for (let i = 0; i < m3.length; i++) {
    if (m3[i] !== null) {
      if (lastIdx >= 0) {
        const gap = i - lastIdx - 1;
        if (gap > 0 && gap <= 16) {
          const vA = m3[lastIdx];
          const vB = m3[i];
          for (let g = 1; g <= gap; g++) {
            const u = g / (gap + 1);
            const ease = (1 - Math.cos(Math.PI * u)) / 2;
            bridged[lastIdx + g] = vA + (vB - vA) * ease;
          }
        }
      }
      lastIdx = i;
    }
  }
  // 5-point Gaussian smooth for fluid real-time curve
  const wts = [1, 2, 4, 2, 1];
  return bridged.map((v, i) => {
    if (v === null) return null;
    let num = 0;
    let den = 0;
    for (let k = -2; k <= 2; k++) {
      const j = i + k;
      if (j >= 0 && j < bridged.length && bridged[j] !== null) {
        const w = wts[k + 2];
        num += bridged[j] * w;
        den += w;
      }
    }
    return den > 0 ? Number((num / den).toFixed(2)) : null;
  });
}

function formatShadowClock(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, '0')}`;
}

function stopShadowAudioNodes() {
  if (shadowCtrl.listenFallbackId) {
    clearTimeout(shadowCtrl.listenFallbackId);
    shadowCtrl.listenFallbackId = 0;
  }
  if (shadowCtrl.rafId) {
    cancelAnimationFrame(shadowCtrl.rafId);
    shadowCtrl.rafId = 0;
  }
  if (shadowCtrl.listenNode) {
    try { shadowCtrl.listenNode.onended = null; shadowCtrl.listenNode.stop(); } catch { /* ignore */ }
    try { shadowCtrl.listenNode.disconnect(); } catch { /* ignore */ }
    shadowCtrl.listenNode = null;
  }
  if (shadowCtrl.listenGain) {
    try { shadowCtrl.listenGain.disconnect(); } catch { /* ignore */ }
    shadowCtrl.listenGain = null;
  }
  for (const node of shadowCtrl.dualNodes) {
    try { if (typeof node.stop === 'function') node.stop(); } catch { /* ignore */ }
    try { if (typeof node.disconnect === 'function') node.disconnect(); } catch { /* ignore */ }
  }
  shadowCtrl.dualNodes = [];
  shadowCtrl.dualPlaying = false;
  shadowCtrl.dualStarting = false;
  shadowCtrl.dualGen += 1;
}

async function releaseShadowMic() {
  if (typeof shadowCtrl.pendingAbortMic === 'function') {
    const abortFn = shadowCtrl.pendingAbortMic;
    shadowCtrl.pendingAbortMic = null;
    abortFn();
  }
  if (shadowCtrl.prepTimeoutId) {
    clearTimeout(shadowCtrl.prepTimeoutId);
    shadowCtrl.prepTimeoutId = 0;
  }
  if (shadowCtrl.heartbeatId) {
    clearInterval(shadowCtrl.heartbeatId);
    shadowCtrl.heartbeatId = 0;
  }
  if (shadowCtrl.micProc) {
    try { shadowCtrl.micProc.onaudioprocess = null; shadowCtrl.micProc.disconnect(); } catch { /* ignore */ }
    shadowCtrl.micProc = null;
  }
  if (shadowCtrl.micSrc) {
    try { shadowCtrl.micSrc.disconnect(); } catch { /* ignore */ }
    shadowCtrl.micSrc = null;
  }
  if (shadowCtrl.micZeroGain) {
    try { shadowCtrl.micZeroGain.disconnect(); } catch { /* ignore */ }
    shadowCtrl.micZeroGain = null;
  }
  if (shadowCtrl.micStream) {
    for (const t of shadowCtrl.micStream.getTracks()) {
      try { t.onended = null; t.onmute = null; t.stop(); } catch { /* ignore */ }
    }
    shadowCtrl.micStream = null;
  }
  if (shadowCtrl.micCtx) {
    const ctx = shadowCtrl.micCtx;
    shadowCtrl.micCtx = null;
    try { ctx.onstatechange = null; } catch { /* ignore */ }
    await ctx.close().catch(() => {});
  }
  // Only revert to playback if no new mic session started while awaiting ctx.close()
  if (shadowCtrl.phase !== 'mic-prep' && shadowCtrl.phase !== 'speaking') {
    setShadowAudioSession('playback');
  }
}

function getShadowGraphMetrics() {
  const wrap = $('shadow-graph-wrap');
  const rect = wrap ? wrap.getBoundingClientRect() : null;
  const w = Math.max(260, Math.round(rect?.width || 358));
  const h = Math.max(136, Math.round(rect?.height || 200));
  const x0 = 44;
  const x1 = Math.max(x0 + 80, w - 18);
  const plotW = x1 - x0;
  const y0 = 12;
  const plotH = Math.max(84, h - 38);
  const barYModel = h - 22;
  const barYMine = h - 12;
  return { w, h, x0, x1, plotW, y0, plotH, barYModel, barYMine };
}

function renderShadowSvg({
  mode = 'listening', // listening | prep | speaking | compare
  playheadSec = null,
  liveSt = null,
  maxAxisOverride = null,
  settle = false,
} = {}) {
  shadowCtrl.currentPlayheadSec = playheadSec;
  const svg = $('shadow-svg');
  if (!svg) return;
  const m = getShadowGraphMetrics();
  svg.setAttribute('viewBox', `0 0 ${m.w} ${m.h}`);
  svg.setAttribute('width', String(m.w));
  svg.setAttribute('height', String(m.h));
  svg.classList.toggle('is-settling', Boolean(settle));

  const mc = shadowCtrl.modelContour;
  const uc = shadowCtrl.userContour;
  const baseMax = mc ? Math.max(mc.speechDurSec * 1.25, 0.8) : 4;
  const maxAxisSec =
    maxAxisOverride ||
    (mode === 'compare' && shadowCtrl.aligned ? shadowCtrl.aligned.maxAxisSec : baseMax);

  const midNorm = (0 - PITCH_ST_MIN) / (PITCH_ST_MAX - PITCH_ST_MIN);
  const midY = (m.y0 + m.plotH - midNorm * m.plotH).toFixed(1);

  // Axis & horizontal mid-line
  let out = `
    <line class="sh-grid-line" x1="${m.x0}" y1="${midY}" x2="${m.x1}" y2="${midY}"/>
    <text class="sh-axis-label" x="10" y="${m.y0 + 10}">높음</text>
    <text class="sh-axis-label" x="10" y="${Number(midY) + 4}">보통</text>
    <text class="sh-axis-label" x="10" y="${m.y0 + m.plotH - 2}">낮음</text>
  `;

  // Model pause shading bands (0.35s+)
  if (mc?.pauses?.length) {
    for (const p of mc.pauses) {
      const px = m.x0 + Math.min(1, p.startRel / maxAxisSec) * m.plotW;
      const pw = Math.max(2, ((p.endRel - p.startRel) / maxAxisSec) * m.plotW);
      out += `<rect class="sh-pause-band" x="${px.toFixed(1)}" y="0" width="${pw.toFixed(1)}" height="${m.y0 + m.plotH}"/>`;
    }
  }

  // Model pitch curve
  const mPath = mc
    ? buildPitchSvgPath(mc.st, mc.hopSec, maxAxisSec, m.x0, m.plotW, m.y0, m.plotH)
    : { d: '', endX: null, endY: null };

  const playX =
    playheadSec !== null && Number.isFinite(playheadSec)
      ? m.x0 + Math.max(0, Math.min(1, playheadSec / maxAxisSec)) * m.plotW
      : null;

  if (mPath.d) {
    if (mode === 'listening') {
      out += `<path class="sh-model-pale" d="${mPath.d}"/>`;
      if (playX !== null && playX > m.x0) {
        const clipW = Math.max(0, playX - m.x0).toFixed(1);
        out += `<defs><clipPath id="sh-played-clip"><rect x="${m.x0}" y="0" width="${clipW}" height="${m.h}"/></clipPath></defs>`;
        out += `<path class="sh-model-solid" d="${mPath.d}" clip-path="url(#sh-played-clip)"/>`;
      }
    } else if (mode === 'prep' || mode === 'speaking') {
      out += `<path class="sh-model-pale" d="${mPath.d}"/>`;
    } else if (mode === 'compare') {
      out += `<path class="sh-model-compare" d="${mPath.d}"/>`;
      if (mPath.endX !== null && mPath.endY !== null) {
        out += `<circle class="sh-model-end" cx="${mPath.endX}" cy="${mPath.endY}" r="4.2"/>`;
      }
    }
  }

  // Prep indicator circle at start position
  if (mode === 'prep') {
    out += `<circle class="sh-prep-dot" cx="${m.x0}" cy="${midY}" r="4.5"/>`;
  }

  // Speaking live curve + real-time voice level pulse ring on active dot
  if (mode === 'speaking') {
    const pulseR = (5 + Math.min(1, Math.max(0, shadowCtrl.liveLevel || 0)) * 9).toFixed(1);
    const livePath = Array.isArray(liveSt) && liveSt.length
      ? buildPitchSvgPath(liveSt, 0.02, maxAxisSec, m.x0, m.plotW, m.y0, m.plotH)
      : { d: '', endX: null, endY: null };
    if (livePath.d) {
      out += `<path class="sh-mine-live" d="${livePath.d}"/>`;
    }
    const dotX = livePath.endX !== null ? livePath.endX : m.x0;
    const dotY = livePath.endY !== null ? livePath.endY : midY;
    if ((shadowCtrl.liveLevel || 0) > 0.05) {
      out += `<circle class="sh-mine-pulse" cx="${dotX}" cy="${dotY}" r="${pulseR}"/>`;
    }
    out += `<circle class="sh-mine-dot" cx="${dotX}" cy="${dotY}" r="4.5"/>`;
  }

  // Compare aligned user curve (with halo + filled end circle)
  if (mode === 'compare' && uc?.hasSpeech && uc.voicedCount >= 4) {
    const uPath = buildPitchSvgPath(uc.st, uc.hopSec, maxAxisSec, m.x0, m.plotW, m.y0, m.plotH);
    if (uPath.d) {
      out += `<g class="sh-mine-group">`;
      out += `<path class="sh-mine-halo" d="${uPath.d}"/>`;
      out += `<path class="sh-mine-compare" d="${uPath.d}"/>`;
      if (uPath.endX !== null && uPath.endY !== null) {
        out += `<circle class="sh-mine-dot" cx="${uPath.endX}" cy="${uPath.endY}" r="4.5"/>`;
      }
      out += `</g>`;
    }
  }

  // Bottom 4px speech bars (pauses appear as gaps, end difference shows length delta)
  out += `<g class="${mode === 'compare' ? 'sh-bars-reveal' : ''}">`;
  if (mc?.speechBars?.length) {
    const paleCls = mode !== 'compare' ? ' is-pale' : '';
    for (const b of mc.speechBars) {
      const bx = m.x0 + Math.min(1, b.startRel / maxAxisSec) * m.plotW;
      const bw = Math.max(4, ((b.endRel - b.startRel) / maxAxisSec) * m.plotW);
      out += `<rect class="sh-bar-model${paleCls}" x="${bx.toFixed(1)}" y="${m.barYModel}" width="${bw.toFixed(1)}" height="4" rx="2"/>`;
    }
  }
  if (mode === 'compare' && uc?.speechBars?.length) {
    for (const b of uc.speechBars) {
      const bx = m.x0 + Math.min(1, b.startRel / maxAxisSec) * m.plotW;
      const bw = Math.max(4, ((b.endRel - b.startRel) / maxAxisSec) * m.plotW);
      out += `<rect class="sh-bar-mine" x="${bx.toFixed(1)}" y="${m.barYMine}" width="${bw.toFixed(1)}" height="4" rx="2"/>`;
    }
  }
  out += `</g>`;

  // Vertical playhead (during listening or compare dual-play)
  if (playX !== null && (mode === 'listening' || (mode === 'compare' && shadowCtrl.dualPlaying))) {
    out += `<line class="sh-playhead" x1="${playX.toFixed(1)}" y1="4" x2="${playX.toFixed(1)}" y2="${m.y0 + m.plotH + 2}"/>`;
  }

  svg.innerHTML = out;
}

function setShadowError(title, desc, buttonsSpec) {
  shadowCtrl.phase = 'error';
  shadowCtrl.errorState = { title, desc, buttonsSpec };
  const dlg = $('dialog-shadow');
  if (dlg) dlg.dataset.phase = 'error';
  $('shadow-status-left').innerHTML = '';
  $('shadow-status-right').textContent = '';
  $('shadow-error-title').textContent = title;
  $('shadow-error-desc').textContent = desc;
  $('shadow-error').hidden = false;
  $('shadow-hint').textContent = '';
  renderShadowActions(buttonsSpec);
}

function clearShadowError() {
  shadowCtrl.errorState = null;
  const errEl = $('shadow-error');
  if (errEl) errEl.hidden = true;
}

function renderShadowActions(buttons) {
  const wrap = $('shadow-actions');
  if (!wrap) return;
  const active = document.activeElement;
  const hadFocusInside = wrap.contains(active) || active === $('shadow-title');
  wrap.innerHTML = buttons
    .map(
      (b) =>
        `<button type="button" class="shadow-btn shadow-btn--${b.variant} shadow-btn--${b.size}" data-sh-act="${b.action}"${b.disabled ? ' disabled' : ''}>${escapeHtml(b.label)}</button>`,
    )
    .join('');
  for (const btn of wrap.querySelectorAll('[data-sh-act]')) {
    btn.addEventListener('click', () => handleShadowAction(btn.dataset.shAct));
  }
  // Keep keyboard focus inside the dialog instead of dropping to body when phase buttons swap
  if (hadFocusInside) {
    const target = wrap.querySelector('button:not(:disabled)') || $('shadow-title');
    target?.focus?.({ preventScroll: true });
  }
}

function getShadowNextButtonSpec() {
  const segs = getScriptSegments(state.activeScript);
  const isLast = shadowCtrl.segIdx >= segs.length - 1;
  return {
    action: isLast ? 'close' : 'next',
    label: isLast ? '대본으로' : '다음 문장',
    variant: 'secondary',
    size: 'next',
  };
}

function handleShadowAction(action) {
  if (!shadowCtrl.open) return;
  if (action === 'relisten' || action === 'retry') {
    startShadowListeningPhase();
  } else if (action === 'remic') {
    if (!shadowCtrl.modelContour) {
      startShadowListeningPhase();
    } else {
      startShadowMicPhase();
    }
  } else if (action === 'done') {
    if (shadowCtrl.phase === 'speaking') finishShadowSpeakingPhase();
  } else if (action === 'dual') {
    toggleShadowDualPlayback();
  } else if (action === 'next') {
    const segs = getScriptSegments(state.activeScript);
    const nextIdx = shadowCtrl.segIdx + 1;
    if (nextIdx < segs.length) {
      loadShadowSegment(nextIdx);
    } else {
      closeShadowSheet();
    }
  } else if (action === 'close') {
    closeShadowSheet();
  }
}

async function ensureShadowModelContour(script, segIdx, seg) {
  const cacheKey = `${script.id}:${segIdx}:${Number(seg.start_sec)}:${Number(seg.end_sec)}`;
  if (shadowCtrl.modelContourCache.has(cacheKey)) {
    const hit = shadowCtrl.modelContourCache.get(cacheKey);
    shadowCtrl.modelContourCache.delete(cacheKey);
    shadowCtrl.modelContourCache.set(cacheKey, hit);
    return hit;
  }
  const mBuf = await getDecodedAudioBuffer(`model:${script.id}`, script.model_audio_url);
  const sr = mBuf.sampleRate;
  const s0 = Math.max(0, Math.floor(Number(seg.start_sec) * sr));
  const s1 = Math.min(mBuf.length, Math.ceil(Number(seg.end_sec) * sr));
  const len = Math.max(0, s1 - s0);
  const mono = new Float32Array(len);
  const chCount = mBuf.numberOfChannels;
  for (let c = 0; c < chCount; c++) {
    const ch = mBuf.getChannelData(c);
    for (let i = 0; i < len; i++) mono[i] += ch[s0 + i] / chCount;
  }
  const contour = extractPitchContour(mono, sr);
  const entry = { contour, mono, sampleRate: sr };
  if (shadowCtrl.modelContourCache.size >= 24) {
    const oldest = shadowCtrl.modelContourCache.keys().next().value;
    if (oldest !== undefined) shadowCtrl.modelContourCache.delete(oldest);
  }
  shadowCtrl.modelContourCache.set(cacheKey, entry);
  return entry;
}

async function primeShadowMicPermissionIfNeeded() {
  if (shadowCtrl.micPrimed) return true;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    setShadowError(
      '마이크를 쓸 수 없어요',
      '이 브라우저에서는 마이크를 지원하지 않아요. Safari나 Chrome에서 열어 주세요',
      [{ action: 'close', label: '대본으로', variant: 'secondary', size: 'full' }],
    );
    return false;
  }
  try {
    if (navigator.permissions && typeof navigator.permissions.query === 'function') {
      const st = await navigator.permissions.query({ name: 'microphone' }).catch(() => null);
      if (st?.state === 'granted') {
        shadowCtrl.micPrimed = true;
        return true;
      }
      if (st?.state === 'denied') {
        setShadowError(
          '마이크를 쓸 수 없어요',
          '브라우저 설정에서 이 사이트의 마이크를 허용한 뒤 다시 켜 주세요',
          [
            { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
            { action: 'remic', label: '마이크 다시 켜기', variant: 'primary', size: 'done' },
          ],
        );
        return false;
      }
    }
  } catch {
    // ignore unsupported permissions query
  }
  // Prompt once BEFORE listening; switch iOS audioSession to 'play-and-record' BEFORE getUserMedia!
  let tmpStream = null;
  try {
    setShadowAudioSession('play-and-record');
    tmpStream = await navigator.mediaDevices.getUserMedia(getAudioConstraints());
    shadowCtrl.micPrimed = true;
    return true;
  } catch (err) {
    const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
    setShadowError(
      denied ? '마이크를 쓸 수 없어요' : '마이크가 연결되지 않았어요',
      denied
        ? '브라우저 설정에서 이 사이트의 마이크를 허용한 뒤 다시 켜 주세요'
        : '이어폰 연결을 확인해 주세요',
      [
        { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
        { action: 'remic', label: '마이크 다시 켜기', variant: 'primary', size: 'done' },
      ],
    );
    return false;
  } finally {
    if (tmpStream) {
      for (const t of tmpStream.getTracks()) {
        try { t.stop(); } catch { /* ignore */ }
      }
    }
    setShadowAudioSession('playback');
    if (shadowCtrl.micPrimed) {
      await new Promise((r) => setTimeout(r, 120));
    }
  }
}

async function startShadowListeningPhase() {
  const gen = ++shadowCtrl.gen;
  // Eagerly unlock playback AudioContext synchronously inside user gesture BEFORE any await!
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && !playCtrl.audioCtx) playCtrl.audioCtx = new Ctx();
    if (playCtrl.audioCtx && playCtrl.audioCtx.state !== 'running') {
      playCtrl.audioCtx.resume().catch(() => {});
    }
  } catch {
    // handled below
  }
  stopShadowAudioNodes();
  await releaseShadowMic();
  if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;

  clearShadowError();
  shadowCtrl.phase = 'listening';
  shadowCtrl.userContour = null;
  shadowCtrl.userPcm = null;
  shadowCtrl.aligned = null;
  shadowCtrl.currentPlayheadSec = 0;

  const dlg = $('dialog-shadow');
  if (dlg) dlg.dataset.phase = 'listening';
  $('shadow-status-left').innerHTML =
    '<span class="shadow-badge shadow-badge--listen"><span class="shadow-badge-dot" aria-hidden="true"></span><span>기준 듣는 중</span></span>';
  $('shadow-hint').textContent = '먼저 끝까지 들어 보세요';
  renderShadowActions([{ action: 'relisten', label: '처음부터 듣기', variant: 'secondary', size: 'full' }]);

  const script = state.activeScript;
  const segs = getScriptSegments(script);
  const seg = segs[shadowCtrl.segIdx];
  if (!script?.model_audio_url || !seg) {
    setShadowError('기준 음성을 재생하지 못했어요', '연결을 확인해 주세요', [
      { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'full' },
    ]);
    return;
  }

  // Prime mic permission on first-ever entry BEFORE playing model audio
  if (!shadowCtrl.micPrimed) {
    $('shadow-status-right').textContent = '권한 확인 중';
    const ok = await primeShadowMicPermissionIfNeeded();
    if (!ok || gen !== shadowCtrl.gen || !shadowCtrl.open) return;
  }

  try {
    setShadowAudioSession('playback');
    if (!playCtrl.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) throw new Error('AudioContext 미지원');
      playCtrl.audioCtx = new Ctx();
    }
    const resumed = await resumeAudioCtxWithTimeout(playCtrl.audioCtx, 2500);
    if (!resumed) throw new Error('AudioContext 일시 중단');
    const entry = await ensureShadowModelContour(script, shadowCtrl.segIdx, seg);
    if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;

    shadowCtrl.modelContour = entry.contour;
    shadowCtrl.modelSliceMono = entry.mono;
    shadowCtrl.modelSampleRate = entry.sampleRate;

    const totalSec = Math.max(0.2, entry.contour.speechDurSec || Number(seg.end_sec) - Number(seg.start_sec));
    $('shadow-status-right').textContent = `0:00 / ${formatShadowClock(totalSec)}`;
    renderShadowSvg({ mode: 'listening', playheadSec: 0 });

    const mBuf = await getDecodedAudioBuffer(`model:${script.id}`, script.model_audio_url);
    if (gen !== shadowCtrl.gen || !shadowCtrl.open || !playCtrl.audioCtx) return;

    const startOffset = Math.max(0, Number(seg.start_sec) + (entry.contour.onsetSec || 0));
    const playDur = Math.max(0.15, Math.min(mBuf.duration - startOffset, totalSec + 0.08));
    const ctx = playCtrl.audioCtx;
    const src = ctx.createBufferSource();
    src.buffer = mBuf;
    const gain = ctx.createGain();
    gain.gain.value = 1;
    src.connect(gain);
    gain.connect(ctx.destination);
    shadowCtrl.listenNode = src;
    shadowCtrl.listenGain = gain;

    const t0 = ctx.currentTime + 0.04;
    const finishListening = () => {
      if (gen !== shadowCtrl.gen || !shadowCtrl.open || shadowCtrl.phase !== 'listening') return;
      stopShadowAudioNodes();
      renderShadowSvg({ mode: 'listening', playheadSec: totalSec });
      startShadowMicPhase();
    };
    src.start(t0, startOffset, playDur);
    src.onended = finishListening;
    // Wall-clock fallback in case a browser misses onended; reschedules up to 3 times if audio start lagged
    let fallbackRetries = 0;
    const scheduleListenFallback = (delayMs) => {
      shadowCtrl.listenFallbackId = setTimeout(() => {
        if (gen !== shadowCtrl.gen || !shadowCtrl.open || shadowCtrl.phase !== 'listening') return;
        const ctxState = playCtrl.audioCtx?.state;
        if (ctxState && ctxState !== 'running') {
          stopShadowAudioNodes();
          setShadowError('기준 음성을 재생하지 못했어요', '다시 듣기를 눌러 주세요', [
            { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'full' },
          ]);
          return;
        }
        const curTime = playCtrl.audioCtx ? playCtrl.audioCtx.currentTime : t0 + playDur;
        const remainSec = t0 + playDur - curTime;
        if (remainSec > 0.08 && fallbackRetries < 3) {
          fallbackRetries++;
          scheduleListenFallback(Math.round((remainSec + 0.35) * 1000));
          return;
        }
        finishListening();
      }, delayMs);
    };
    scheduleListenFallback(Math.round((playDur + 0.65) * 1000));

    const tick = () => {
      if (gen !== shadowCtrl.gen || !shadowCtrl.open || shadowCtrl.phase !== 'listening' || !playCtrl.audioCtx) return;
      const elapsed = Math.max(0, playCtrl.audioCtx.currentTime - t0);
      $('shadow-status-right').textContent = `${formatShadowClock(Math.min(elapsed, totalSec))} / ${formatShadowClock(totalSec)}`;
      renderShadowSvg({ mode: 'listening', playheadSec: Math.min(elapsed, totalSec) });
      if (elapsed < playDur + 0.05) {
        shadowCtrl.rafId = requestAnimationFrame(tick);
      }
    };
    shadowCtrl.rafId = requestAnimationFrame(tick);
  } catch {
    if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;
    setShadowError('기준 음성을 재생하지 못했어요', '연결을 확인해 주세요', [
      { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'full' },
    ]);
  }
}

async function startShadowMicPhase() {
  const gen = ++shadowCtrl.gen;
  stopShadowAudioNodes();
  await releaseShadowMic();
  if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;

  clearShadowError();
  shadowCtrl.phase = 'mic-prep';
  shadowCtrl.micChunks = [];
  shadowCtrl.liveHzSamples = [];
  shadowCtrl.liveHzTimeline = [];
  shadowCtrl.liveLastVoicedIdx = 0;
  shadowCtrl.liveSpeechStarted = false;
  shadowCtrl.liveSpeechStartMs = 0;
  shadowCtrl.liveLastVoiceMs = 0;
  shadowCtrl.liveRmsWindow = [];
  shadowCtrl.liveLevel = 0;
  shadowCtrl.lastAudioProcessAt = performance.now();
  const baseMaxAxis = shadowCtrl.modelContour
    ? Math.max(shadowCtrl.modelContour.speechDurSec * 1.25, 0.8)
    : 4;
  shadowCtrl.liveMaxAxisSec = baseMaxAxis;

  const dlg = $('dialog-shadow');
  if (dlg) dlg.dataset.phase = 'mic-prep';
  $('shadow-status-left').innerHTML =
    '<span class="shadow-badge shadow-badge--prep"><span class="shadow-badge-spin" aria-hidden="true"></span><span>마이크 준비 중</span></span>';
  $('shadow-status-right').textContent = '';
  $('shadow-hint').textContent = '아직 말하지 마세요';
  renderShadowActions([
    { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
    { action: 'done', label: '다 말했어요', variant: 'primary', size: 'done', disabled: true },
  ]);
  renderShadowSvg({ mode: 'prep' });

  const prepStartedAt = performance.now();
  let audioCallbacks = 0;
  let nonZeroBufs = 0;
  let speakingStartedAt = 0;
  let lastDrawAt = 0;
  let ringBuf = new Float32Array(0);
  let ringHead = 0;
  const preRollChunks = [];
  const safetyCapSec = Math.max(20, (shadowCtrl.modelContour?.speechDurSec || 4) * 3.5);

  const handleMicInterrupted = () => {
    if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;
    if (shadowCtrl.phase !== 'mic-prep' && shadowCtrl.phase !== 'speaking') return;
    shadowCtrl.gen += 1;
    releaseShadowMic();
    setShadowError('녹음이 멈췄어요', '처음부터 다시 말해 주세요', [
      { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
      { action: 'remic', label: '다시 말하기', variant: 'primary', size: 'done' },
    ]);
  };

  shadowCtrl.prepTimeoutId = setTimeout(() => {
    if (gen !== shadowCtrl.gen || shadowCtrl.phase !== 'mic-prep') return;
    shadowCtrl.gen += 1; // Invalidates any late-arriving getUserMedia stream!
    releaseShadowMic();
    setShadowError('마이크가 연결되지 않았어요', '이어폰 연결을 확인해 주세요', [
      { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
      { action: 'remic', label: '마이크 다시 켜기', variant: 'primary', size: 'done' },
    ]);
  }, 4000);

  let localStream = null;
  let localCtx = null;
  const stopLocal = async (s, c) => {
    if (s) {
      for (const t of s.getTracks()) {
        try { t.onended = null; t.onmute = null; t.stop(); } catch { /* ignore */ }
      }
    }
    if (c) {
      try { c.onstatechange = null; } catch { /* ignore */ }
      await c.close().catch(() => {});
    }
  };
  let localAborted = false;
  const abortThisPending = () => {
    localAborted = true;
    const s = localStream;
    const c = localCtx;
    localStream = null;
    localCtx = null;
    stopLocal(s, c);
  };
  shadowCtrl.pendingAbortMic = abortThisPending;

  try {
    setShadowAudioSession('play-and-record');
    const stream = await navigator.mediaDevices.getUserMedia(getAudioConstraints());
    localStream = stream;
    if (localAborted || gen !== shadowCtrl.gen || !shadowCtrl.open || shadowCtrl.phase !== 'mic-prep') {
      localStream = null;
      await stopLocal(stream, null);
      return;
    }

    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) {
      localStream = null;
      await stopLocal(stream, null);
      throw new Error('AudioContext 미지원');
    }
    const ctx = new Ctx();
    localCtx = ctx;
    if (ctx.state === 'suspended') {
      await resumeAudioCtxWithTimeout(ctx, 2000);
    }
    // Check staleness BEFORE touching shared shadowCtrl state; clean ONLY local stream/ctx if stale!
    if (localAborted || gen !== shadowCtrl.gen || !shadowCtrl.open || shadowCtrl.phase !== 'mic-prep') {
      localStream = null;
      localCtx = null;
      await stopLocal(stream, ctx);
      return;
    }

    if (shadowCtrl.pendingAbortMic === abortThisPending) shadowCtrl.pendingAbortMic = null;
    localStream = null;
    localCtx = null;
    shadowCtrl.micStream = stream;
    shadowCtrl.micCtx = ctx;
    shadowCtrl.micPrimed = true;

    for (const track of stream.getTracks()) {
      track.onended = handleMicInterrupted;
      track.onmute = handleMicInterrupted;
    }
    ctx.onstatechange = () => {
      if (ctx.state === 'interrupted' || ctx.state === 'suspended') {
        handleMicInterrupted();
      }
    };

    const actualSr = ctx.sampleRate; // Never assume 48kHz!
    shadowCtrl.userSampleRate = actualSr;

    const src = ctx.createMediaStreamSource(stream);
    const proc = ctx.createScriptProcessor(2048, 1, 1);
    const zeroGain = ctx.createGain();
    zeroGain.gain.value = 0;
    src.connect(proc);
    proc.connect(zeroGain);
    zeroGain.connect(ctx.destination);
    shadowCtrl.micSrc = src;
    shadowCtrl.micProc = proc;
    shadowCtrl.micZeroGain = zeroGain;

    const enterSpeaking = () => {
      if (gen !== shadowCtrl.gen || shadowCtrl.phase !== 'mic-prep') return;
      if (shadowCtrl.prepTimeoutId) {
        clearTimeout(shadowCtrl.prepTimeoutId);
        shadowCtrl.prepTimeoutId = 0;
      }
      shadowCtrl.phase = 'speaking';
      speakingStartedAt = performance.now();
      shadowCtrl.lastAudioProcessAt = speakingStartedAt;
      if (dlg) dlg.dataset.phase = 'speaking';
      $('shadow-status-left').innerHTML =
        '<span class="shadow-badge shadow-badge--speak is-entering"><span class="shadow-badge-dot" aria-hidden="true"></span><span>지금 말하세요</span></span>';
      $('shadow-status-right').textContent = '0:00';
      $('shadow-hint').textContent = '대본을 보면서 편하게 말하세요';
      renderShadowActions([
        { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
        { action: 'done', label: '다 말했어요', variant: 'primary', size: 'done', disabled: false },
      ]);
      renderShadowSvg({
        mode: 'speaking',
        liveSt: buildLiveStFromHzTimeline(shadowCtrl.liveHzTimeline, shadowCtrl.liveHzSamples),
        maxAxisOverride: shadowCtrl.liveMaxAxisSec,
      });

      // Heartbeat watchdog catches silent iOS interruptions / stalled callbacks within 1.5s
      shadowCtrl.heartbeatId = setInterval(() => {
        if (gen !== shadowCtrl.gen || shadowCtrl.phase !== 'speaking') return;
        const nowTick = performance.now();
        if (nowTick - shadowCtrl.lastAudioProcessAt >= 1500) {
          handleMicInterrupted();
          return;
        }
        const elapsedSec = (nowTick - speakingStartedAt) / 1000;
        if (elapsedSec >= safetyCapSec) {
          finishShadowSpeakingPhase();
        }
      }, 300);
    };

    const winSamples = Math.max(256, Math.round(actualSr * 0.04));
    const stepSamples = Math.max(128, Math.round(actualSr * 0.02));
    const frameBuf = new Float32Array(winSamples);

    proc.onaudioprocess = (ev) => {
      if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;
      if (shadowCtrl.phase !== 'mic-prep' && shadowCtrl.phase !== 'speaking') return;
      const now = performance.now();
      shadowCtrl.lastAudioProcessAt = now;
      audioCallbacks++;
      const input = ev.inputBuffer.getChannelData(0);
      let maxAbs = 0;
      let sumSq = 0;
      for (let i = 0; i < input.length; i++) {
        const v = input[i];
        const a = Math.abs(v);
        if (a > maxAbs) maxAbs = a;
        sumSq += v * v;
      }
      const rms = Math.sqrt(sumSq / Math.max(1, input.length));
      if (maxAbs > 1e-6) nonZeroBufs++;

      // Keep rolling 160ms pre-roll during prep so onset never clips, and retain all chunks during speaking
      const chunkCopy = new Float32Array(input);
      if (shadowCtrl.phase === 'speaking') {
        shadowCtrl.micChunks.push(chunkCopy);
      } else if (maxAbs > 1e-6) {
        preRollChunks.push(chunkCopy);
        if (preRollChunks.length > 4) preRollChunks.shift();
      }

      if (rms > 1e-5) {
        shadowCtrl.liveRmsWindow.push({ t: now, rms });
        const cutoff = now - 3000;
        while (shadowCtrl.liveRmsWindow.length > 1 && shadowCtrl.liveRmsWindow[0].t < cutoff) {
          shadowCtrl.liveRmsWindow.shift();
        }
      }

      if (shadowCtrl.phase === 'mic-prep') {
        // Fast path (~250ms) once real mic signal arrives; fallback (~1.2s) for digitally silent rooms / slow Bluetooth init
        const readySignal = nonZeroBufs >= 3 && now - prepStartedAt >= 250;
        const readySilentFallback = audioCallbacks >= 3 && now - prepStartedAt >= 1200;
        if (readySignal || readySilentFallback) {
          for (const pr of preRollChunks) shadowCtrl.micChunks.push(pr);
          preRollChunks.length = 0;
          enterSpeaking();
        }
        return;
      }

      // Speaking phase: 3-second sliding-min noise floor (immune to speech leakage), live pitch curve, and 2.5s auto-silence stop
      const speakSec = (now - speakingStartedAt) / 1000;
      $('shadow-status-right').textContent = formatShadowClock(speakSec);

      const voiceThr = computeLiveVoiceThreshold(shadowCtrl.liveRmsWindow, now, 3000);
      // Smooth normalized mic level [0..1] for immediate visual confirmation that voice is reaching the mic
      const targetLevel = rms >= voiceThr * 0.7 ? Math.min(1, Math.sqrt(rms / 0.04)) : 0;
      shadowCtrl.liveLevel = shadowCtrl.liveLevel * 0.55 + targetLevel * 0.45;

      if (rms >= voiceThr) {
        if (!shadowCtrl.liveSpeechStarted) {
          shadowCtrl.liveSpeechStarted = true;
          shadowCtrl.liveSpeechStartMs = now;
          // Seed ringBuf with prior pre-roll chunks only (never duplicate current chunkCopy!)
          let preLen = 0;
          for (const pr of preRollChunks) preLen += pr.length;
          if (preLen > 0) {
            ringBuf = new Float32Array(preLen);
            let pOff = 0;
            for (const pr of preRollChunks) {
              ringBuf.set(pr, pOff);
              pOff += pr.length;
            }
            ringHead = 0;
          }
          preRollChunks.length = 0;
        }
        shadowCtrl.liveLastVoiceMs = now;
      } else if (!shadowCtrl.liveSpeechStarted) {
        preRollChunks.push(chunkCopy);
        if (preRollChunks.length > 3) preRollChunks.shift();
      }

      if (shadowCtrl.liveSpeechStarted) {
        // Append input to compact Float32 ring buffer (avoids O(n^2) JS array shifting)
        const avail = ringBuf.length - ringHead;
        const nextBuf = new Float32Array(avail + input.length);
        if (avail > 0) nextBuf.set(ringBuf.subarray(ringHead), 0);
        nextBuf.set(input, avail);
        ringBuf = nextBuf;
        ringHead = 0;

        while (ringBuf.length - ringHead >= winSamples) {
          frameBuf.set(ringBuf.subarray(ringHead, ringHead + winSamples));
          ringHead += stepSamples;
          let fSq = 0;
          for (let j = 0; j < winSamples; j++) fSq += frameBuf[j] * frameBuf[j];
          const fRms = Math.sqrt(fSq / winSamples);
          let hzVal = null;
          if (fRms >= voiceThr * 0.8) {
            // estimateSingleFramePitchHz auto-decimates >=32kHz -> ~16kHz (~6-9x faster + noise-resistant)
            const hz = estimateSingleFramePitchHz(frameBuf, actualSr);
            if (hz !== null) {
              hzVal = hz;
              shadowCtrl.liveHzSamples.push(hz);
              shadowCtrl.liveLastVoicedIdx = shadowCtrl.liveHzTimeline.length;
            }
          }
          // Skip leading silent pre-roll frames before first voiced pitch so live curve aligns to x=0
          if (hzVal !== null || shadowCtrl.liveHzTimeline.length) {
            shadowCtrl.liveHzTimeline.push(hzVal);
          }
        }
        // Only expand horizontal axis based on actual voiced speech end (never shrink graph during trailing silence wait!)
        const activeDur = (shadowCtrl.liveLastVoicedIdx + 1) * 0.02;
        if (activeDur > shadowCtrl.liveMaxAxisSec) {
          shadowCtrl.liveMaxAxisSec = Number((activeDur * 1.15).toFixed(2));
        }
        if (now - lastDrawAt >= 48) {
          lastDrawAt = now;
          const liveSt = buildLiveStFromHzTimeline(
            shadowCtrl.liveHzTimeline.slice(0, shadowCtrl.liveLastVoicedIdx + 1),
            shadowCtrl.liveHzSamples,
          );
          renderShadowSvg({ mode: 'speaking', liveSt, maxAxisOverride: shadowCtrl.liveMaxAxisSec });
        }

        const spokenDurMs = shadowCtrl.liveLastVoiceMs - shadowCtrl.liveSpeechStartMs;
        if (spokenDurMs >= 450 && now - shadowCtrl.liveLastVoiceMs >= 2500) {
          finishShadowSpeakingPhase();
          return;
        }
      } else if (now - lastDrawAt >= 60) {
        // Even before speech threshold triggers, keep dot pulse responsive if mic picks up soft sound
        lastDrawAt = now;
        renderShadowSvg({ mode: 'speaking', liveSt: null, maxAxisOverride: shadowCtrl.liveMaxAxisSec });
      }

      if (speakSec >= safetyCapSec) {
        finishShadowSpeakingPhase();
      }
    };
  } catch (err) {
    if (shadowCtrl.pendingAbortMic === abortThisPending) shadowCtrl.pendingAbortMic = null;
    const s = localStream;
    const c = localCtx;
    localStream = null;
    localCtx = null;
    await stopLocal(s, c);
    if (localAborted || gen !== shadowCtrl.gen || !shadowCtrl.open) return;
    await releaseShadowMic();
    const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
    setShadowError(
      denied ? '마이크를 쓸 수 없어요' : '마이크가 연결되지 않았어요',
      denied
        ? '브라우저 설정에서 이 사이트의 마이크를 허용한 뒤 다시 켜 주세요'
        : '이어폰 연결을 확인해 주세요',
      [
        { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
        { action: 'remic', label: '마이크 다시 켜기', variant: 'primary', size: 'done' },
      ],
    );
  }
}

async function finishShadowSpeakingPhase() {
  if (shadowCtrl.phase !== 'speaking') return;
  shadowCtrl.phase = 'finishing'; // Immediate lock prevents double-tap race!
  const doneBtn = document.querySelector('#shadow-actions [data-sh-act="done"]');
  // Move focus to dialog title before disabling focused button so keyboard focus never drops to body
  if (doneBtn && document.activeElement === doneBtn) {
    $('shadow-title')?.focus?.({ preventScroll: true });
  }
  if (doneBtn) doneBtn.disabled = true;
  const gen = ++shadowCtrl.gen;
  const chunks = shadowCtrl.micChunks.slice();
  const sr = shadowCtrl.userSampleRate || 16000;
  shadowCtrl.micChunks = [];
  await releaseShadowMic();
  if (gen !== shadowCtrl.gen || !shadowCtrl.open) return;

  let totalLen = 0;
  for (const c of chunks) totalLen += c.length;
  const pcm = new Float32Array(totalLen);
  let pos = 0;
  for (const c of chunks) {
    pcm.set(c, pos);
    pos += c.length;
  }

  const userContour = extractPitchContour(pcm, sr);
  if (!userContour.hasSpeech) {
    setShadowError('목소리가 들리지 않았어요', '조금 더 가까이에서 말해 주세요', [
      { action: 'relisten', label: '다시 듣기', variant: 'secondary', size: 'relisten' },
      { action: 'remic', label: '다시 말하기', variant: 'primary', size: 'done' },
    ]);
    return;
  }

  shadowCtrl.userPcm = pcm;
  shadowCtrl.userContour = userContour;
  shadowCtrl.aligned = alignShadowContours(shadowCtrl.modelContour, userContour);
  shadowCtrl.phase = 'compare';

  const dlg = $('dialog-shadow');
  if (dlg) dlg.dataset.phase = 'compare';

  $('shadow-status-left').innerHTML = `
    <span class="shadow-legend">
      <span class="shadow-legend-item shadow-legend-item--model"><span class="shadow-legend-swatch" aria-hidden="true"></span>기준</span>
      <span class="shadow-legend-item shadow-legend-item--mine"><span class="shadow-legend-swatch" aria-hidden="true"></span>나</span>
    </span>
  `;
  $('shadow-status-right').textContent = '시작점을 맞췄어요';

  const al = shadowCtrl.aligned;
  const lenHtml = al.isSimilar ? '길이 <strong>비슷해요</strong>' : `길이 <strong>${escapeHtml(al.deltaText)}</strong>`;
  const pauseHtml = `끊어 읽기 <strong>기준 ${al.modelPauseCount}곳, 나 ${al.userPauseCount}곳</strong>`;
  $('shadow-hint').innerHTML = `${lenHtml} · ${pauseHtml}`;

  const compareButtons = [
    { action: 'retry', label: '다시', variant: 'secondary', size: 'retry' },
    { action: 'dual', label: '동시 비교', variant: 'primary', size: 'dual' },
    getShadowNextButtonSpec(),
  ];

  if (userContour.voicedCount < 4) {
    $('shadow-error-title').textContent = '억양 선을 그리지 못했어요';
    $('shadow-error-desc').textContent = '소리는 비교해 들을 수 있어요';
    $('shadow-error').hidden = false;
    renderShadowActions(compareButtons);
    return;
  }

  clearShadowError();
  renderShadowSvg({ mode: 'compare', settle: true });
  renderShadowActions(compareButtons);
}

async function toggleShadowDualPlayback() {
  if (shadowCtrl.phase !== 'compare') return;
  if (shadowCtrl.dualPlaying || shadowCtrl.dualStarting) {
    stopShadowAudioNodes();
    $('shadow-status-right').textContent = '시작점을 맞췄어요';
    const dualBtn = document.querySelector('#shadow-actions [data-sh-act="dual"]');
    if (dualBtn) dualBtn.textContent = '동시 비교';
    renderShadowSvg({ mode: 'compare', playheadSec: null });
    return;
  }
  const gen = shadowCtrl.gen;
  const dualGen = ++shadowCtrl.dualGen;
  const mc = shadowCtrl.modelContour;
  const uc = shadowCtrl.userContour;
  if (!shadowCtrl.modelSliceMono || !shadowCtrl.userPcm || !mc || !uc) return;
  shadowCtrl.dualStarting = true;

  try {
    setShadowAudioSession('playback');
    if (!playCtrl.audioCtx) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      playCtrl.audioCtx = new Ctx();
    }
    const resumed = await resumeAudioCtxWithTimeout(playCtrl.audioCtx, 2500);
    if (!resumed) throw new Error('AudioContext 일시 중단');
    if (gen !== shadowCtrl.gen || dualGen !== shadowCtrl.dualGen || !shadowCtrl.open || shadowCtrl.phase !== 'compare') return;

    const ctx = playCtrl.audioCtx;
    const mSr = shadowCtrl.modelSampleRate;
    const uSr = shadowCtrl.userSampleRate;
    const mStartIdx = Math.max(0, Math.floor(mc.onsetSec * mSr));
    const mEndIdx = Math.min(shadowCtrl.modelSliceMono.length, Math.ceil(mc.offsetSec * mSr));
    const uStartIdx = Math.max(0, Math.floor(uc.onsetSec * uSr));
    const uEndIdx = Math.min(shadowCtrl.userPcm.length, Math.ceil(uc.offsetSec * uSr));
    const mLen = Math.max(1, mEndIdx - mStartIdx);
    const uLen = Math.max(1, uEndIdx - uStartIdx);

    const mBuf = ctx.createBuffer(1, mLen, mSr);
    mBuf.getChannelData(0).set(shadowCtrl.modelSliceMono.subarray(mStartIdx, mEndIdx));
    const uBuf = ctx.createBuffer(1, uLen, uSr);
    uBuf.getChannelData(0).set(shadowCtrl.userPcm.subarray(uStartIdx, uEndIdx));

    // Gentle RMS balance (up to 4x for quiet recordings without AGC, peak-protected at 0.92)
    const mStat = computeSegmentRmsAndPeakFromSamples(mBuf.getChannelData(0), mSr, 0, mBuf.duration);
    const uStat = computeSegmentRmsAndPeakFromSamples(uBuf.getChannelData(0), uSr, 0, uBuf.duration);
    let uGainVal = mStat.rms > 0.003 && uStat.rms > 0.002 ? mStat.rms / uStat.rms : 1;
    if (uStat.peak > 0 && uGainVal * uStat.peak > 0.92) uGainVal = 0.92 / uStat.peak;
    uGainVal = Math.max(0.45, Math.min(4.0, uGainVal));

    const mSrc = ctx.createBufferSource();
    mSrc.buffer = mBuf;
    const uSrc = ctx.createBufferSource();
    uSrc.buffer = uBuf;

    const mGain = ctx.createGain();
    mGain.gain.value = 0.95;
    const uGain = ctx.createGain();
    uGain.gain.value = uGainVal;

    const connectTrack = (srcNode, gainNode, panVal) => {
      srcNode.connect(gainNode);
      if (typeof ctx.createStereoPanner === 'function') {
        const panner = ctx.createStereoPanner();
        panner.pan.value = panVal;
        gainNode.connect(panner);
        panner.connect(ctx.destination);
        shadowCtrl.dualNodes.push(panner);
      } else {
        gainNode.connect(ctx.destination);
      }
      shadowCtrl.dualNodes.push(srcNode, gainNode);
    };

    connectTrack(mSrc, mGain, -0.8);
    connectTrack(uSrc, uGain, 0.8);

    const playDur = Math.max(mBuf.duration, uBuf.duration);
    const t0 = ctx.currentTime + 0.04;
    shadowCtrl.dualStarting = false;
    shadowCtrl.dualPlaying = true;
    $('shadow-status-right').textContent = '왼쪽 기준 · 오른쪽 나';
    const dualBtn = document.querySelector('#shadow-actions [data-sh-act="dual"]');
    if (dualBtn) dualBtn.textContent = '멈춤';

    mSrc.start(t0);
    uSrc.start(t0);

    const tick = () => {
      if (gen !== shadowCtrl.gen || dualGen !== shadowCtrl.dualGen || !shadowCtrl.dualPlaying || !playCtrl.audioCtx) return;
      const elapsed = Math.max(0, playCtrl.audioCtx.currentTime - t0);
      if (elapsed >= playDur + 0.06) {
        stopShadowAudioNodes();
        $('shadow-status-right').textContent = '시작점을 맞췄어요';
        const btn = document.querySelector('#shadow-actions [data-sh-act="dual"]');
        if (btn) btn.textContent = '동시 비교';
        renderShadowSvg({ mode: 'compare', playheadSec: null });
        return;
      }
      renderShadowSvg({ mode: 'compare', playheadSec: elapsed });
      shadowCtrl.rafId = requestAnimationFrame(tick);
    };
    shadowCtrl.rafId = requestAnimationFrame(tick);
  } catch {
    if (gen !== shadowCtrl.gen || dualGen !== shadowCtrl.dualGen || !shadowCtrl.open) return;
    stopShadowAudioNodes();
    $('shadow-status-right').textContent = '재생하지 못했어요';
    const dualBtn = document.querySelector('#shadow-actions [data-sh-act="dual"]');
    if (dualBtn) dualBtn.textContent = '동시 비교';
    renderShadowSvg({ mode: 'compare', playheadSec: null });
  } finally {
    if (dualGen === shadowCtrl.dualGen) {
      shadowCtrl.dualStarting = false;
    }
  }
}

function loadShadowSegment(segIdx) {
  const segs = getScriptSegments(state.activeScript);
  const seg = segs[segIdx];
  if (!seg) return;
  shadowCtrl.segIdx = segIdx;
  // Clear previous sentence's contour immediately so old curve never flashes while decoding next sentence
  shadowCtrl.modelContour = null;
  shadowCtrl.modelSliceMono = null;
  shadowCtrl.userContour = null;
  shadowCtrl.userPcm = null;
  shadowCtrl.aligned = null;
  $('shadow-counter').textContent = `${segIdx + 1} / ${segs.length}`;
  const scriptEl = $('shadow-script');
  scriptEl.innerHTML = renderScriptHtml(seg.text);
  // Shrink to 17px if > 3 lines at 20px (~106px)
  scriptEl.classList.remove('is-long');
  if (scriptEl.scrollHeight > 108) {
    scriptEl.classList.add('is-long');
  }
  scriptEl.scrollTop = 0;

  // Keep practice script selection synced in background
  for (const it of document.querySelectorAll('#script-segments .seg-item')) {
    const isMe = Number(it.dataset.idx) === segIdx;
    it.classList.toggle('active', isMe);
    const b = it.querySelector('.seg-btn');
    if (b) b.classList.toggle('active', isMe);
  }

  renderShadowSvg({ mode: 'listening', playheadSec: 0 });
  startShadowListeningPhase();
}

function openShadowPractice(segIdx) {
  if (!state.activeScript || recorder.isRecording() || state.stoppingRecord) return;
  // Unlock playback AudioContext synchronously within user gesture before any async awaits
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx && !playCtrl.audioCtx) playCtrl.audioCtx = new Ctx();
    if (playCtrl.audioCtx && playCtrl.audioCtx.state !== 'running') {
      playCtrl.audioCtx.resume().catch(() => {});
    }
  } catch {
    // ignore
  }
  pauseAllAudio(false);
  stopPlayback();
  const dlg = $('dialog-shadow');
  if (!dlg) return;
  shadowCtrl.open = true;
  if (!dlg.open) dlg.showModal();
  if (!shadowCtrl.resizeObs && typeof ResizeObserver !== 'undefined') {
    const wrap = $('shadow-graph-wrap');
    if (wrap) {
      shadowCtrl.resizeObs = new ResizeObserver(() => {
        if (!shadowCtrl.open) return;
        if (shadowCtrl.phase === 'compare') {
          renderShadowSvg({ mode: 'compare', playheadSec: shadowCtrl.dualPlaying ? shadowCtrl.currentPlayheadSec : null });
        } else if (shadowCtrl.phase === 'listening') {
          renderShadowSvg({ mode: 'listening', playheadSec: shadowCtrl.currentPlayheadSec });
        } else if (shadowCtrl.phase === 'mic-prep') {
          renderShadowSvg({ mode: 'prep' });
        } else if (shadowCtrl.phase === 'speaking') {
          const liveSt = buildLiveStFromHzTimeline(
            shadowCtrl.liveHzTimeline.slice(0, shadowCtrl.liveLastVoicedIdx + 1),
            shadowCtrl.liveHzSamples,
          );
          renderShadowSvg({ mode: 'speaking', liveSt, maxAxisOverride: shadowCtrl.liveMaxAxisSec });
        }
      });
      shadowCtrl.resizeObs.observe(wrap);
    }
  }
  loadShadowSegment(segIdx);
}

function closeShadowSheet() {
  shadowCtrl.gen += 1;
  shadowCtrl.open = false;
  shadowCtrl.phase = 'idle';
  if (typeof shadowCtrl.pendingAbortMic === 'function') {
    const abortFn = shadowCtrl.pendingAbortMic;
    shadowCtrl.pendingAbortMic = null;
    abortFn();
  }
  stopShadowAudioNodes();
  releaseShadowMic();
  shadowCtrl.micChunks = [];
  shadowCtrl.liveRmsWindow = [];
  shadowCtrl.liveHzSamples = [];
  shadowCtrl.liveHzTimeline = [];
  shadowCtrl.userPcm = null;
  shadowCtrl.userContour = null;
  shadowCtrl.aligned = null;
  shadowCtrl.currentPlayheadSec = null;
  const scriptEl = $('shadow-script');
  if (scriptEl) scriptEl.textContent = '';
  const dlg = $('dialog-shadow');
  if (dlg && dlg.open) dlg.close();
}

function playAudioSlice(audioEl, startSec, endSec) {
  const start = Math.max(0, Number(startSec) || 0);
  const end = Math.max(start + 0.5, Number(endSec) || start + 2);
  state.segmentStopAt = { el: audioEl, endSec: end };

  audioEl.defaultPlaybackRate = 1.0;
  audioEl.playbackRate = 1.0;

  if (audioEl.readyState >= 1) {
    state.programmaticSeek = true;
    try { audioEl.currentTime = start; } catch { /* ignore */ }
    setTimeout(() => { state.programmaticSeek = false; }, 150);
    audioEl.play().catch(() => {
      if (audioEl === $('model-audio')) clearSegmentPlayingUi();
    });
  } else {
    const seekOnMeta = () => {
      state.programmaticSeek = true;
      try { audioEl.currentTime = start; } catch { /* ignore */ }
      setTimeout(() => { state.programmaticSeek = false; }, 150);
      audioEl.playbackRate = 1.0;
    };
    audioEl.addEventListener('loadedmetadata', seekOnMeta, { once: true });
    audioEl.play().catch(() => {
      if (audioEl === $('model-audio')) clearSegmentPlayingUi();
    });
  }
}

async function openPractice(script) {
  state.evalGen += 1;
  stopPolling();
  stopLoadTimer();
  closeShadowSheet();
  disposeCompareAudio();
  const changedScript = state.activeScript?.id !== script.id;
  if (changedScript) {
    shadowCtrl.modelContourCache.clear();
    clearLastUploadedDraft();
    state.attempts = [];
    state.activeAttempt = null;
  }
  state.activeScript = script;

  $('practice-title').textContent = script.title;
  const m = script.model_metrics || {};

  const modelAudio = $('model-audio');
  modelAudio.pause();
  modelAudio.defaultPlaybackRate = 1.0;
  modelAudio.playbackRate = 1.0;
  modelAudio.dataset.fallbackDuration = String(Number(script.model_duration_sec || m.durationSec || 0));
  if (script.model_audio_url) {
    modelAudio.src = script.model_audio_url;
  } else {
    modelAudio.removeAttribute('src');
    modelAudio.load();
  }
  if (typeof state.syncModelPlayer === 'function') state.syncModelPlayer();

  renderSegments(script);
  renderHistory();
  $('rec-timer').textContent = '00:00';
  setRecLevelBars(0);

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
  const reqGen = ++state.attemptsFetchGen;
  const data = await api.getAttempts(scriptId);
  if (reqGen !== state.attemptsFetchGen || state.activeScript?.id !== scriptId) return;
  const rank = { pending: 0, acoustic_only: 1, error: 2, done: 3 };
  const prevById = new Map(state.attempts.map((a) => [a.id, a]));
  state.attempts = (data.attempts || []).map((incoming) => {
    const local = prevById.get(incoming.id);
    if (local && (rank[local.status] ?? 0) > (rank[incoming.status] ?? 0)) {
      return local;
    }
    return incoming;
  });
  state.aiEnabled = Boolean(data.aiEnabled);
  renderHistory();
}

function getAttemptScopeTag(a) {
  const fb = a?.feedback;
  const sp = Number(fb?.spoken_count || 0);
  const tot = Number(fb?.total_segments || 0);
  if (sp > 0 && tot > 1 && sp < tot) return `${sp}/${tot}문장`;
  return '';
}

function formatAttemptScoreBadge(a) {
  if (a.status === 'done' && a.total_score !== null && Number.isFinite(Number(a.total_score))) {
    return `<span class="history-score">${Number(a.total_score)}점</span>`;
  }
  if (a.status === 'pending') return '<span class="history-score is-pending">AI 분석 중</span>';
  if (a.status === 'error') return '<span class="history-score is-muted">오류</span>';
  return '<span class="history-score is-muted">음향 저장</span>';
}

function renderHistory() {
  const el = $('history-list');
  const total = state.attempts.length;
  $('history-count').textContent = total ? `총 ${total}회` : '';

  if (!total) {
    el.innerHTML = '<p class="history-empty">첫 연습을 녹음하면 여기에 점수와 기록이 표시됩니다.</p>';
    renderHistorySheet();
    return;
  }

  const nowIso = new Date().toISOString();
  const todayCount = state.attempts.filter((a) => isSameLocalDay(a.created_at, nowIso)).length;
  const doneScores = state.attempts
    .filter((a) => a.status === 'done' && a.total_score !== null && Number.isFinite(Number(a.total_score)))
    .map((a) => Number(a.total_score));
  const bestScore = doneScores.length ? Math.max(...doneScores) : null;
  const recentScore = doneScores.length ? doneScores[0] : null;

  const statParts = [];
  if (todayCount > 0) statParts.push(`오늘 <strong>${todayCount}회</strong>`);
  if (bestScore !== null) statParts.push(`최고 <strong>${bestScore}점</strong>`);
  if (recentScore !== null) statParts.push(`최근 <strong>${recentScore}점</strong>`);
  if (!statParts.length) statParts.push(`누적 <strong>${total}회</strong> 연습`);

  const latest = state.attempts[0];
  const latestScope = getAttemptScopeTag(latest);
  const latestScopeHtml = latestScope ? `<span class="history-scope">${escapeHtml(latestScope)}</span>` : '';

  el.innerHTML = `
    <p class="history-stats-line">${statParts.join('<span class="meta-sep" aria-hidden="true">·</span>')}</p>
    <button type="button" class="history-latest-btn" data-open-attempt="${escapeHtml(latest.id)}">
      <span class="history-latest-left">
        <strong>${escapeHtml(formatRelativeOrDate(latest.created_at))}</strong>
        <span class="history-latest-sub">${formatTime(latest.duration_sec)}${latestScopeHtml}</span>
      </span>
      <span class="history-latest-right">
        ${formatAttemptScoreBadge(latest)}
        <span class="history-chevron" aria-hidden="true">›</span>
      </span>
    </button>
    <button id="btn-open-history-sheet" type="button" class="history-all-btn">
      <span>전체 기록 보기 (${total})</span>
      <span class="history-chevron" aria-hidden="true">›</span>
    </button>
  `;

  el.querySelector('[data-open-attempt]')?.addEventListener('click', () => {
    if (recorder.isRecording() || state.stoppingRecord) return;
    openResultViewForAttempt(latest);
  });
  $('btn-open-history-sheet')?.addEventListener('click', () => {
    if (recorder.isRecording() || state.stoppingRecord) return;
    renderHistorySheet();
    $('dialog-history').showModal();
  });

  if ($('dialog-history')?.open) {
    renderHistorySheet();
  }
}

function renderHistorySheet() {
  const sheetList = $('history-sheet-list');
  if (!sheetList) return;
  if (!state.attempts.length) {
    sheetList.innerHTML = '<p class="history-empty">저장된 연습 기록이 없습니다.</p>';
    return;
  }

  const groups = [];
  const byLabel = new Map();
  for (const a of state.attempts) {
    const label = formatDayGroupLabel(a.created_at);
    if (!byLabel.has(label)) {
      const bucket = { label, items: [] };
      byLabel.set(label, bucket);
      groups.push(bucket);
    }
    byLabel.get(label).items.push(a);
  }

  sheetList.innerHTML = groups
    .map(
      (g) => `
      <section class="history-day-group">
        <h2 class="history-day-label">${escapeHtml(g.label)}</h2>
        <div class="history-day-rows">
          ${g.items
            .map((a) => {
              const scopeTag = getAttemptScopeTag(a);
              const scopeHtml = scopeTag ? `<span class="history-scope">${escapeHtml(scopeTag)}</span>` : '';
              return `
                <div class="history-row">
                  <button type="button" class="history-main" data-sheet-open="${escapeHtml(a.id)}">
                    <div class="history-meta-top"><strong>${escapeHtml(formatDate(a.created_at))}</strong><span>${formatTime(a.duration_sec)}</span></div>
                    <div class="history-meta-sub">${formatAttemptScoreBadge(a)}${scopeHtml}</div>
                  </button>
                  <button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-sheet-del="${escapeHtml(a.id)}">삭제</button>
                </div>
              `;
            })
            .join('')}
        </div>
      </section>
    `,
    )
    .join('');

  for (const btn of sheetList.querySelectorAll('[data-sheet-open]')) {
    btn.addEventListener('click', () => {
      const found = state.attempts.find((x) => x.id === btn.dataset.sheetOpen);
      $('dialog-history')?.close();
      if (found) openResultViewForAttempt(found);
    });
  }
  for (const btn of sheetList.querySelectorAll('[data-sheet-del]')) {
    btn.addEventListener('click', async () => {
      if (!confirm('이 연습 기록을 삭제할까요?')) return;
      const targetId = btn.dataset.sheetDel;
      try {
        await api.deleteAttempt(targetId);
        playCtrl.bufferCache.delete(`user:${targetId}`);
        if (state.lastUploadedDraft?.attemptId === targetId) {
          clearLastUploadedDraft();
        }
        if (state.activeAttempt?.id === targetId) {
          stopPolling();
          state.activeAttempt = null;
        }
        await loadAttemptsForActiveScript();
        if (!state.attempts.length && $('dialog-history')?.open) {
          $('dialog-history').close();
        }
      } catch (err) {
        alert(err.message || '기록 삭제에 실패했습니다.');
      }
    });
  }
}

// ---------- Loading Stage & Auto Evaluation (25s sync race + 1.2s fast poll) ----------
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
  const preview = $('acoustic-preview');
  const grid = $('ap-grid');
  if (!userMetrics) {
    preview.hidden = true;
    return;
  }
  const cmp = compareMetrics(script?.model_metrics, userMetrics);
  const vol = computeSegmentVolumeSimilarity(script?.model_metrics, userMetrics, [], []);
  preview.hidden = false;
  if (!cmp.hasSpeech) {
    grid.innerHTML = `<div class="ap-item" style="--sim:0"><dt>음성 감지</dt><dd>소리가 거의 들리지 않습니다</dd></div>`;
    return;
  }
  const spdLabel = cmp.isPartial
    ? `부분 녹음 (${Number(userMetrics.trimmedDurationSec || 0).toFixed(1)}초)`
    : cmp.durationRatioPct === null
      ? '-'
      : Math.abs(cmp.durationRatioPct - 100) <= 4
        ? '기준과 거의 동일'
        : cmp.durationRatioPct > 100
          ? `기준보다 ${cmp.durationRatioPct - 100}% 느림`
          : `기준보다 ${100 - cmp.durationRatioPct}% 빠름`;

  grid.innerHTML = `
    <div class="ap-item" style="--sim:${cmp.isPartial ? 75 : (cmp.speedSimilarityPct ?? 0)}"><dt>속도</dt><dd>${escapeHtml(spdLabel)}</dd></div>
    <div class="ap-item" style="--sim:${cmp.isPartial ? 75 : (cmp.pauseSimilarityPct ?? 0)}"><dt>끊어읽기</dt><dd>${Number(userMetrics.pauseCount || 0)}회 · 평균 ${Number(userMetrics.avgPauseSec || 0).toFixed(1)}초</dd></div>
    <div class="ap-item" style="--sim:${vol.similarityPct}"><dt>성량 흐름</dt><dd>유사도 ${vol.similarityPct}%${vol.isEstimated ? ' (추정)' : ''}</dd></div>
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
  const retryBtnMain = $('btn-retry-practice');
  retryBtnMain.disabled = false;
  retryBtnMain.textContent = '다시 녹음하기';
}

async function startAutoEvaluation(draft) {
  if (!state.activeScript || !draft) return;
  const gen = ++state.evalGen;
  const scriptId = state.activeScript.id;
  const clientAttemptId = typeof crypto?.randomUUID === 'function' ? crypto.randomUUID() : '';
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
    : 'AI가 발음·억양·강세·톤을 빠르게 분석하고 있어요';
  $('btn-retry-practice').disabled = true;
  $('btn-retry-practice').textContent = '다시 녹음하기';

  renderLoadingStageVisuals(state.activeScript, draft.metrics);
  setLoadingSteps('ai');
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
    if (clientAttemptId) fd.set('attempt_id', clientAttemptId);
    fd.set('mode', 'pro');
    fd.set('client_metrics', JSON.stringify(draft.metrics));
    fd.set('audio', new File([draft.wavBlob], 'recording.wav', { type: 'audio/wav' }));

    const res = await api.evaluateAudio(fd);
    if (state.pendingDraft === draft) state.pendingDraft = null;
    if (gen !== state.evalGen || state.activeScript?.id !== scriptId) {
      revokeDraft(draft);
      if (state.activeScript?.id === scriptId) await loadAttemptsForActiveScript().catch(() => {});
      return;
    }

    clearLastUploadedDraft();
    state.lastUploadedDraft = { ...draft, attemptId: res.attempt.id };
    state.errorSaveDraft = null;
    state.activeAttempt = res.attempt;
    state.attempts = [res.attempt, ...state.attempts.filter((a) => a.id !== res.attempt.id)];
    renderHistory();

    if (res.attempt?.status === 'pending') {
      setLoadingSteps('ai');
      startPollingAttempt(res.attempt.id);
    } else {
      openResultViewForAttempt(res.attempt);
    }
    loadAttemptsForActiveScript().catch(() => {});
  } catch (err) {
    if (err?.status === 401) return;
    if (gen !== state.evalGen || state.activeScript?.id !== scriptId) {
      if (state.pendingDraft === draft) clearPendingDraft();
      else revokeDraft(draft);
      return;
    }
    // If iOS backgrounded during 25s sync wait, recover via clientAttemptId!
    if (clientAttemptId && err?.status === 0) {
      try {
        const probe = await api.getAttempt(clientAttemptId);
        if (probe?.attempt && gen === state.evalGen && state.activeScript?.id === scriptId) {
          if (state.pendingDraft === draft) state.pendingDraft = null;
          clearLastUploadedDraft();
          state.lastUploadedDraft = { ...draft, attemptId: probe.attempt.id };
          openResultViewForAttempt(probe.attempt);
          return;
        }
      } catch {
        // fall through to retry error UI
      }
    }
    if (err?.status === 422) {
      if (state.pendingDraft === draft) state.pendingDraft = null;
      revokeDraft(draft);
      showLoadingError(
        err?.message || '목소리가 거의 들리지 않습니다. 마이크를 확인하고 다시 녹음해 주세요.',
        { canRetryUpload: false, saveDraft: null },
      );
      return;
    }
    showLoadingError(
      `${err?.message || '업로드 중 오류가 발생했습니다.'} 녹음은 안전하게 보관 중입니다.`,
      { canRetryUpload: true, saveDraft: draft },
    );
  }
}

function openResultViewForAttempt(attempt) {
  if (recorder.isRecording() || state.stoppingRecord) return;
  stopPolling();
  stopPlayback();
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
    $('load-title').textContent = 'AI가 발음·억양·강세·톤을 정밀하게 분석하고 있어요';
    $('btn-retry-practice').disabled = true;
    $('btn-retry-practice').textContent = '다시 녹음하기';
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
  const maxPolls = 110; // ~2.5 min at 1.2s interval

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
        showLoadingError('AI 분석이 예상보다 오래 걸리고 있습니다. 다시 시도하거나 잠시 후 기록에서 확인해 주세요.', {
          canRetryUpload: false,
          saveDraft: matchingDraft,
          reevalAttemptId: attemptId,
        });
        return;
      }
      state.pollTimer = setTimeout(poll, 1200);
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
      state.pollTimer = setTimeout(poll, 2500);
    }
  };
  state.pollTimer = setTimeout(poll, 1200);
}

// ---------- V8 Completed Analysis Renderer (Claude Duet Redesign + Fable v2 Honest Scoring) ----------
function normalizeMisreads(fb, spokenCards) {
  const findSeg = (expected) => {
    if (!expected) return null;
    const needle = String(expected).toLowerCase().replace(/\s+/g, ' ').trim();
    if (!needle) return null;
    const hit = spokenCards.find((c) => String(c.seg.text).toLowerCase().replace(/\s*\/\/?\s*/g, ' ').includes(needle));
    return hit ? hit.idx : null;
  };
  if (Array.isArray(fb?.misread_items) && fb.misread_items.length) {
    return fb.misread_items.map((m) => ({
      seg: Number.isInteger(m?.segment_index) ? m.segment_index : findSeg(m?.expected),
      expected: String(m?.expected || '').trim(),
      heard: String(m?.heard || '').trim(),
      kind: ['sub', 'omit', 'insert', 'repeat', 'note'].includes(m?.kind) ? m.kind : 'sub',
    })).filter((m) => m.expected || m.heard);
  }
  const rawList = Array.isArray(fb?.misreads)
    ? fb.misreads
    : Array.isArray(fb?.script_omissions)
      ? fb.script_omissions.filter((s) => !/^#\d+\s/.test(String(s)))
      : [];
  return rawList.map((m) => {
    const s = String(m || '').trim();
    if (!s) return null;
    const pair = s.split(/\s*(?:→|->)\s*/);
    if (pair.length === 2 && pair[0].trim() && pair[1].trim()) {
      return { seg: findSeg(pair[0]), expected: pair[0].trim(), heard: pair[1].trim(), kind: 'sub' };
    }
    const omit = s.match(/^(.+?)\s*누락$/);
    if (omit && omit[1].trim()) {
      return { seg: findSeg(omit[1]), expected: omit[1].trim(), heard: '', kind: 'omit' };
    }
    const ins = s.match(/^\+\s*(.+?)(?:\s*추가)?$/);
    if (ins && ins[1].trim()) {
      return { seg: null, expected: '', heard: ins[1].trim(), kind: 'insert' };
    }
    const rep = s.match(/^(.+?)\s*(?:반복|중복\s*발화)$/);
    if (rep && rep[1].trim()) {
      return { seg: findSeg(rep[1]), expected: '', heard: rep[1].trim(), kind: 'repeat' };
    }
    return { seg: null, expected: '', heard: s, kind: 'note' };
  }).filter(Boolean);
}

function renderMisreadPairHtml(m) {
  if (m.kind === 'sub' && m.expected && m.heard) {
    return `<s class="mis-exp">${escapeHtml(m.expected)}</s><span class="mis-arrow" aria-label="대신">→</span><span class="mis-heard">${escapeHtml(m.heard)}</span>`;
  }
  if (m.kind === 'omit' && m.expected) {
    return `<s class="mis-exp">${escapeHtml(m.expected)}</s><span class="mis-kind">빠뜨림</span>`;
  }
  if (m.kind === 'insert' && m.heard) {
    return `<span class="mis-heard">+ ${escapeHtml(m.heard)}</span><span class="mis-kind">덧붙임</span>`;
  }
  if (m.kind === 'repeat' && m.heard) {
    return `<span class="mis-heard">${escapeHtml(m.heard)}</span><span class="mis-kind">반복</span>`;
  }
  return `<span class="mis-heard">${escapeHtml(m.heard || m.expected)}</span>`;
}

function highlightMisreadsInScriptHtml(rawText, segMisreads) {
  let html = renderScriptHtml(rawText);
  const targets = Array.from(
    new Set(
      (segMisreads || [])
        .filter((m) => (m.kind === 'sub' || m.kind === 'omit') && m.expected && m.expected.length >= 2)
        .map((m) => m.expected.trim()),
    ),
  ).sort((a, b) => b.length - a.length);
  if (!targets.length) return html;
  for (const phrase of targets) {
    const escaped = phrase
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '(?:\\s|<[^>]+>)+');
    const re = new RegExp(`(${escaped})`, 'i');
    // Match only within non-tag text segments first; fallback safely if phrase spans slash tag
    const parts = html.split(/(<[^>]+>)/g);
    let matched = false;
    for (let i = 0; i < parts.length; i += 2) {
      if (!matched && re.test(parts[i])) {
        parts[i] = parts[i].replace(re, '<mark class="mis-mark">$1</mark>');
        matched = true;
      }
    }
    if (matched) html = parts.join('');
  }
  return html;
}

function buildSevenFactorRadarSvg(factors, activeIdx = 0) {
  const n = factors.length;
  if (!n) return '';
  const cx = 140;
  const cy = 110;
  const maxR = 66;
  const angleOf = (i) => -Math.PI / 2 + (2 * Math.PI * i) / n;
  const pt = (i, frac) => {
    const a = angleOf(i);
    return [cx + Math.cos(a) * maxR * frac, cy + Math.sin(a) * maxR * frac];
  };
  const ringPts = (frac) =>
    factors.map((_, i) => pt(i, frac).map((v) => v.toFixed(1)).join(',')).join(' ');

  const spokes = factors
    .map((_, i) => {
      const [x, y] = pt(i, 1);
      return `<line class="radar-spoke" x1="${cx}" y1="${cy}" x2="${x.toFixed(1)}" y2="${y.toFixed(1)}"/>`;
    })
    .join('');

  const dataCoords = factors.map((f, i) => pt(i, Math.max(0.14, Math.min(1, f.sim / 100))));
  const polyPts = dataCoords.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');

  const dots = factors
    .map((f, i) => {
      const [x, y] = dataCoords[i];
      const isAct = i === activeIdx;
      const halo = f.level === 'low' ? `<circle class="radar-halo" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="7"/>` : '';
      return `${halo}<circle class="radar-dot is-${f.level}${isAct ? ' is-active' : ''}" data-i="${i}" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="${isAct ? '5.2' : f.level === 'low' ? '4.2' : '3.4'}"/>`;
    })
    .join('');

  const labels = factors
    .map((f, i) => {
      const a = angleOf(i);
      const cos = Math.cos(a);
      const sin = Math.sin(a);
      const rx = cx + cos * (maxR + 20);
      const ry = cy + sin * (maxR + 18) + (sin > 0.6 ? 5 : sin < -0.6 ? -2 : 4);
      const anchor = Math.abs(cos) < 0.18 ? 'middle' : cos > 0 ? 'start' : 'end';
      const cls = [
        'radar-lbl',
        f.level === 'low' ? 'is-low' : f.level === 'good' ? 'is-good' : '',
        i === activeIdx ? 'is-active' : '',
      ].filter(Boolean).join(' ');
      return `<text class="${cls}" data-i="${i}" x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" text-anchor="${anchor}">${escapeHtml(f.name)}</text>`;
    })
    .join('');

  return `
    <svg class="radar-svg" viewBox="0 0 280 218" role="img" aria-label="세부 7요소 기준 보이스 대비 유사도 레이더 차트">
      <polygon class="radar-ring is-outer" points="${ringPts(1)}"/>
      <polygon class="radar-ring" points="${ringPts(0.7)}"/>
      <polygon class="radar-ring" points="${ringPts(0.4)}"/>
      ${spokes}
      <g class="radar-shape">
        <polygon class="radar-fill" points="${polyPts}"/>
        ${dots}
      </g>
      ${labels}
    </svg>
  `;
}

function formatRangeBadgeText(spokenIndices, totalCount, isPartial) {
  if (!isPartial || !spokenIndices.length || spokenIndices.length >= totalCount) {
    return `전체 ${totalCount}문장`;
  }
  const first = spokenIndices[0] + 1;
  const last = spokenIndices[spokenIndices.length - 1] + 1;
  if (first === last) return `문장 ${first} · 부분`;
  return `문장 ${first}–${last} · 부분`;
}

function animateScoreHero(gaugeEl, scoreEl, targetVal) {
  if (state.scoreAnimRaf) {
    cancelAnimationFrame(state.scoreAnimRaf);
    state.scoreAnimRaf = 0;
  }
  const val = Math.max(0, Math.min(100, Math.round(Number(targetVal) || 0)));
  if (!gaugeEl || !scoreEl) return;
  if (prefersReducedMotion()) {
    gaugeEl.style.setProperty('--score', String(val));
    scoreEl.textContent = String(val);
    return;
  }
  gaugeEl.style.setProperty('--score', '0');
  scoreEl.textContent = '0';
  const dur = 680;
  let start = 0;
  const step = (ts) => {
    if (!start) start = ts;
    const t = Math.min(1, (ts - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    const cur = Math.round(val * eased);
    scoreEl.textContent = String(cur);
    if (t < 1) {
      state.scoreAnimRaf = requestAnimationFrame(step);
    } else {
      state.scoreAnimRaf = 0;
      scoreEl.textContent = String(val);
    }
  };
  requestAnimationFrame(() => {
    gaugeEl.style.setProperty('--score', String(val));
    state.scoreAnimRaf = requestAnimationFrame(step);
  });
}

function renderCompletedResult(attempt, script) {
  stopPlayback();
  const root = $('result-done-root');
  const isAcousticOnly = attempt.status === 'acoustic_only';
  const rubricMeta = state.rubrics[script.lang] || { target_score: 90 };
  const targetScore = Number(rubricMeta.target_score || 90);
  const fb = attempt.feedback || {};
  const rubricItems = Array.isArray(attempt.rubric) ? attempt.rubric : [];
  const issues = Array.isArray(fb.phrase_issues) ? fb.phrase_issues : [];
  const misreads = Array.isArray(fb.misreads)
    ? fb.misreads
    : Array.isArray(fb.script_omissions)
      ? fb.script_omissions.filter((s) => !/^#\d+\s/.test(String(s)))
      : [];
  const alignments = Array.isArray(fb.sentence_alignments) ? fb.sentence_alignments : [];
  const segments = getScriptSegments(script);

  const fullModelDur = Number(script.model_metrics?.durationSec || script.model_duration_sec || 0);
  const fullUserDur = Number(attempt.client_metrics?.durationSec || attempt.duration_sec || 0);
  const mTrimStart = Number(script.model_metrics?.trimStartSec || 0);
  const mTrimDur = Number(script.model_metrics?.trimmedDurationSec || fullModelDur || 0);
  const uTrimStart = Number(attempt.client_metrics?.trimStartSec || 0);
  const uTrimDur = Number(attempt.client_metrics?.trimmedDurationSec || fullUserDur || 0);

  const cmp = compareMetrics(script.model_metrics, attempt.client_metrics);
  const alignByIdx = new Map(alignments.map((a) => [Number(a.segment_index), a]));
  const issuesByIdx = getIssuesBySegment(attempt);

  // Build 1:1 sentence data with 50ms high-res waveform bars
  const segCardsData = segments.map((seg, idx) => {
    const align = alignByIdx.get(idx);
    const segIssues = issuesByIdx.get(idx) || [];
    const hasModelTiming =
      seg.start_sec != null &&
      seg.end_sec != null &&
      Number.isFinite(Number(seg.start_sec)) &&
      Number.isFinite(Number(seg.end_sec)) &&
      Number(seg.end_sec) > Number(seg.start_sec) + 0.05;
    const mStart = hasModelTiming ? Number(seg.start_sec) : 0;
    const mEnd = hasModelTiming ? Number(seg.end_sec) : fullModelDur;

    let spoken = false;
    let skipped = false;
    let uStart = null;
    let uEnd = null;

    if (align) {
      spoken = Boolean(align.spoken && Number(align.user_end_sec) > Number(align.user_start_sec) + 0.05);
      skipped = Boolean(!spoken && align.skipped);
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
    } else if (!cmp.isPartial && hasModelTiming && mTrimDur > 0 && uTrimDur > 0) {
      const ratio = uTrimDur / mTrimDur;
      const calcS = Math.max(0, uTrimStart + (mStart - mTrimStart) * ratio);
      const calcE = Math.min(fullUserDur || calcS + 1, uTrimStart + (mEnd - mTrimStart) * ratio);
      if (calcE > calcS + 0.1) {
        uStart = Number(calcS.toFixed(2));
        uEnd = Number(calcE.toFixed(2));
        spoken = true;
      }
    }

    const hasIssue = spoken && (segIssues.length > 0 || align?.quality === 'improve');
    const quality = !spoken ? (skipped ? 'skipped' : 'missed') : hasIssue ? 'improve' : 'good';

    return {
      idx,
      seg,
      spoken,
      skipped,
      quality,
      hasIssue,
      segIssues,
      mStart,
      mEnd,
      mDur: Math.max(0, mEnd - mStart),
      uStart: uStart ?? 0,
      uEnd: uEnd ?? 0,
      uDur: spoken && uStart !== null && uEnd !== null ? Math.max(0, uEnd - uStart) : 0,
      refOnset: mStart,
      refOffset: mEnd,
      refPrevOffset: 0,
      refDur: Math.max(0.1, mEnd - mStart),
      refPauses: [],
      userOnset: uStart ?? 0,
      userOffset: uEnd ?? 0,
      userPrevOffset: 0,
      userDur: spoken && uStart !== null && uEnd !== null ? Math.max(0.1, uEnd - uStart) : 0,
      userPauses: [],
      maxDur: Math.max(0.1, mEnd - mStart, spoken && uStart !== null && uEnd !== null ? uEnd - uStart : 0),
      deltaSec: 0,
      confidence: spoken ? 'high' : 'none',
    };
  });

  // Initial onset alignment via 50ms RMS envelope (instant first paint, upgraded to 10ms once AudioBuffers decode)
  const initModelEnv = envelopeFromRms50ms(script.model_metrics);
  const initUserEnv = envelopeFromRms50ms(attempt.client_metrics);
  const applyAlignmentToCards = (mEnv, uEnv) => {
    const alignedMap = alignSentenceBounds(mEnv, uEnv, segCardsData);
    for (const c of segCardsData) {
      const a = alignedMap.get(c.idx);
      if (!a) continue;
      c.refOnset = a.refOnset;
      c.refOffset = a.refOffset;
      c.refPrevOffset = a.refPrevOffset;
      c.refDur = a.refDur;
      c.refPauses = a.refPauses;
      c.userOnset = a.userOnset;
      c.userOffset = a.userOffset;
      c.userPrevOffset = a.userPrevOffset;
      c.userDur = a.userDur;
      c.userPauses = a.userPauses;
      c.maxDur = a.maxDur;
      c.deltaSec = a.deltaSec;
      c.confidence = a.confidence;
    }
  };
  applyAlignmentToCards(initModelEnv, initUserEnv);

  const spokenCards = segCardsData.filter((c) => c.spoken);
  const spokenIndices = spokenCards.map((c) => c.idx);
  const isPartial =
    Boolean(fb.is_partial_recording) ||
    (segments.length > 1 && spokenCards.length > 0 && spokenCards.length < segments.length) ||
    (!spokenCards.length && cmp.isPartial);

  // Range-matched model vs user durations for accurate partial speed & overview wave
  const rangeMStart = spokenCards.length ? spokenCards[0].mStart : 0;
  const rangeMEnd = spokenCards.length ? spokenCards[spokenCards.length - 1].mEnd : fullModelDur;
  const rangeUStart = spokenCards.length ? spokenCards[0].uStart : 0;
  const rangeUEnd = spokenCards.length ? spokenCards[spokenCards.length - 1].uEnd : fullUserDur;
  const rangeMDur = Math.max(0.2, rangeMEnd - rangeMStart);
  const rangeUDur = Math.max(0.2, rangeUEnd - rangeUStart);
  const rangeSpeedRatioPct = rangeMDur > 0 && rangeUDur > 0 ? Math.round((rangeUDur / rangeMDur) * 100) : null;
  const rangeSpeedText = rangeSpeedRatioPct === null
    ? '-'
    : Math.abs(rangeSpeedRatioPct - 100) <= 5
      ? '기준과 거의 동일'
      : rangeSpeedRatioPct > 100
        ? `기준보다 ${rangeSpeedRatioPct - 100}% 느림`
        : `기준보다 ${100 - rangeSpeedRatioPct}% 빠름`;

  // 7th factor: Volume dynamics similarity (ALWAYS computed via 50ms high-res Pearson!)
  const volInfo = computeSegmentVolumeSimilarity(
    script.model_metrics,
    attempt.client_metrics,
    segments,
    alignments,
  );

  // Total score & same-scope + same-version previous comparison
  const verdict = String(fb.verdict || 'ok');
  const heardTranscript = String(fb.content?.heard_transcript || '').trim();
  const warnings = Array.isArray(fb.warnings) ? fb.warnings.filter(Boolean) : [];
  const myScoreVersion = Number(fb.score_version || 1);
  const totalNum = isAcousticOnly ? null : Number(attempt.total_score || 0);
  const displayScore = isAcousticOnly ? volInfo.similarityPct : Math.max(0, Math.min(100, totalNum));
  const scopeText =
    verdict === 'script_mismatch'
      ? '대본 불일치'
      : verdict === 'no_speech'
        ? '음성 없음'
        : formatRangeBadgeText(spokenIndices, segments.length, isPartial);

  const misreadItems = normalizeMisreads(fb, spokenCards);
  const misreadsBySeg = new Map();
  for (const m of misreadItems) {
    if (Number.isInteger(m.seg)) {
      if (!misreadsBySeg.has(m.seg)) misreadsBySeg.set(m.seg, []);
      misreadsBySeg.get(m.seg).push(m);
    }
  }
  const hasMajorMismatch =
    verdict === 'script_mismatch' ||
    verdict === 'no_speech' ||
    misreadItems.length >= 3 ||
    misreadItems.some((m) => m.kind === 'sub' && m.heard.split(/\s+/).filter(Boolean).length >= 2);

  let heroTone = 'mid';
  let heroVerdict = '조금만 다듬으면 돼요';
  let gradeBadgeText = isAcousticOnly ? '음향' : scoreToGradeLabel(totalNum);
  if (isAcousticOnly) {
    heroTone = 'acoustic';
    heroVerdict = '음향 비교 결과예요';
  } else if (verdict === 'no_speech') {
    heroTone = 'mismatch';
    heroVerdict = '녹음된 음성이 들리지 않아요';
    gradeBadgeText = '음성 없음';
  } else if (verdict === 'script_mismatch') {
    heroTone = 'mismatch';
    heroVerdict = '대본과 다른 내용으로 읽었어요';
    gradeBadgeText = '대본 확인';
  } else if (hasMajorMismatch) {
    heroTone = 'mismatch';
    heroVerdict = '대본과 다르게 읽은 곳이 있어요';
    gradeBadgeText = '대본 확인';
  } else if (totalNum >= 88) {
    heroTone = 'good';
    heroVerdict = '방송 기준에 가까워요';
  } else if (totalNum < 72) {
    heroTone = 'low';
    heroVerdict = '기본기를 다시 맞춰 봐요';
  }

  const myScopeKey = isPartial ? `partial:${spokenIndices.join(',')}` : 'full';
  const sameScopeDone = state.attempts.filter((a) => {
    if (a.status !== 'done' || a.total_score === null) return false;
    if (Number(a.feedback?.score_version || 1) !== myScoreVersion) return false;
    const al = Array.isArray(a.feedback?.sentence_alignments) ? a.feedback.sentence_alignments.filter((x) => x.spoken) : [];
    const k = a.feedback?.is_partial_recording && al.length ? `partial:${al.map((x) => x.segment_index).join(',')}` : 'full';
    return k === myScopeKey;
  });
  const curIdx = sameScopeDone.findIndex((a) => a.id === attempt.id);
  const prev = curIdx >= 0 && sameScopeDone[curIdx + 1] ? sameScopeDone[curIdx + 1] : null;
  let deltaTextHtml = '<span>첫 평가</span>';
  if (isAcousticOnly) {
    deltaTextHtml = '<span>음향 비교</span>';
  } else if (verdict === 'script_mismatch' || verdict === 'no_speech') {
    deltaTextHtml = '';
  } else if (prev) {
    const d = totalNum - Number(prev.total_score);
    if (d > 0) deltaTextHtml = `<span class="meta-up">직전 대비 ▲${d}</span>`;
    else if (d < 0) deltaTextHtml = `<span class="meta-down">직전 대비 ▼${Math.abs(d)}</span>`;
    else deltaTextHtml = '<span>직전과 동일</span>';
  }
  const todayCount = state.attempts.filter((a) => isSameLocalDay(a.created_at, attempt.created_at || new Date().toISOString())).length || 1;
  const goalBtnHtml = !isAcousticOnly
    ? `<button id="btn-edit-target" type="button" class="inline-link-btn">목표 ${targetScore}점</button>`
    : '';
  const metaParts = [deltaTextHtml, goalBtnHtml, `<span>오늘 ${todayCount}회차</span>`].filter(Boolean);

  // ① 상단 대본 불일치·오독 카드 (오독이나 대본 불일치가 있을 때만 히어로 위에 배치)
  let cardOrder = 0;
  let misCardHtml = '';
  if (verdict === 'script_mismatch') {
    misCardHtml = `
      <section class="card mis-card" style="--i:${cardOrder++}" aria-labelledby="mis-title">
        <header class="mis-head">
          <h3 id="mis-title" class="mis-title">대본과 다른 내용으로 읽었어요</h3>
          <span class="mis-count">불일치</span>
        </header>
        ${heardTranscript ? `<p class="mis-heard-quote"><span class="mis-quote-lbl">들린 말</span>"${escapeHtml(heardTranscript)}"</p>` : ''}
      </section>
    `;
  } else if (misreadItems.length > 0) {
    const renderMisRow = (m) => {
      const noHtml = Number.isInteger(m.seg) ? `<span class="mis-no">${String(m.seg + 1).padStart(2, '0')}</span>` : '';
      const jumpAttr = Number.isInteger(m.seg) ? ` data-jump-seg="${m.seg}"` : '';
      return `<li><button type="button" class="mis-row"${jumpAttr} data-kind="${m.kind}">${noHtml}<span class="mis-pair">${renderMisreadPairHtml(m)}</span></button></li>`;
    };
    const visibleRows = misreadItems.slice(0, 3).map(renderMisRow).join('');
    const restItems = misreadItems.slice(3);
    const moreHtml = restItems.length
      ? `<details class="mis-more"><summary>외 ${restItems.length}건 더 보기</summary><ol class="mis-list">${restItems.map(renderMisRow).join('')}</ol></details>`
      : '';
    misCardHtml = `
      <section class="card mis-card" style="--i:${cardOrder++}" aria-labelledby="mis-title">
        <header class="mis-head">
          <h3 id="mis-title" class="mis-title">대본과 다르게 읽은 곳</h3>
          <span class="mis-count">${misreadItems.length}</span>
        </header>
        <ol class="mis-list">${visibleRows}</ol>
        ${moreHtml}
      </section>
    `;
  }

  // ② 7요소 컴팩트 레이더 + 3x2 공식 6항목 + 성량 1줄 참고 행
  const rubricByKey = new Map(rubricItems.map((r) => [r.key, r]));
  const sixKeys = ['pronunciation', 'intonation', 'stress', 'pause', 'tone', 'speed'];
  const factors = [];

  for (const key of sixKeys) {
    const meta = CATEGORY_META[key];
    const item = rubricByKey.get(key);
    if (item) {
      const sim = Number.isFinite(Number(item.similarity_pct))
        ? Math.max(0, Math.min(100, Math.round(Number(item.similarity_pct))))
        : Math.round((Number(item.score) / Math.max(1, Number(item.max_score))) * 100);
      let why = item.summary || '';
      if (key === 'speed' && rangeSpeedRatioPct !== null && verdict === 'ok') {
        why = `${rangeSpeedText} (${formatSecLabel(rangeUDur)} / 기준 ${formatSecLabel(rangeMDur)})${why ? ` · ${why}` : ''}`;
      }
      const scoreVal = Number(item.score);
      const scoreFmt = Number.isInteger(scoreVal) ? String(scoreVal) : scoreVal.toFixed(1);
      factors.push({
        key,
        name: meta.name,
        sub: meta.sub,
        sim,
        level: simToLevel(sim),
        grade: item.grade,
        scoreText: `${scoreFmt}/${Number(item.max_score)}`,
        why,
        isRef: false,
      });
    } else if (isAcousticOnly && (key === 'speed' || key === 'pause')) {
      const simVal = key === 'speed' ? (cmp.speedSimilarityPct ?? volInfo.similarityPct) : (cmp.pauseSimilarityPct ?? 70);
      const why = key === 'speed'
        ? `${rangeSpeedText} (${formatSecLabel(rangeUDur)} / 기준 ${formatSecLabel(rangeMDur)})`
        : `끊어읽기 ${Number(attempt.client_metrics?.pauseCount || 0)}회 · 평균 ${Number(attempt.client_metrics?.avgPauseSec || 0).toFixed(2)}초`;
      factors.push({
        key,
        name: meta.name,
        sub: meta.sub,
        sim: simVal,
        level: simToLevel(simVal),
        grade: '음향',
        scoreText: `${simVal}%`,
        why,
        isRef: false,
      });
    }
  }

  // 7th: 성량 (참고 · 총점 미포함)
  const volWhy = !cmp.hasSpeech
    ? '음성이 거의 감지되지 않았습니다.'
    : `기준 보이스 강약 흐름과 ${volInfo.similarityPct}% 유사 · ${volInfo.stabilityLabel} (총점 미포함)`;
  const volIdx = factors.length;
  factors.push({
    key: 'volume',
    name: CATEGORY_META.volume.name,
    sub: CATEGORY_META.volume.sub,
    sim: volInfo.similarityPct,
    level: simToLevel(volInfo.similarityPct),
    grade: '참고',
    scoreText: `${volInfo.similarityPct}%`,
    why: volWhy,
    isRef: true,
  });

  const sortedOfficial = factors
    .map((f, idx) => ({ ...f, idx }))
    .filter((f) => !f.isRef)
    .sort((a, b) => a.sim - b.sim);
  const weakList = sortedOfficial.filter((f) => f.sim < 78).slice(0, 2);
  const defaultFactorIdx = sortedOfficial.length ? sortedOfficial[0].idx : 0;
  const weakCalloutHtml = weakList.length
    ? `<span class="weak-pill is-low">약점 · ${weakList.map((w) => `${escapeHtml(w.name)} ${w.sim}%`).join(' / ')}</span>`
    : `<span class="weak-pill is-good">전 항목 양호</span>`;
  const radarSvgHtml = buildSevenFactorRadarSvg(factors, defaultFactorIdx);
  const officialChipsHtml = factors
    .map((f, idx) => {
      if (f.isRef) return '';
      return `
        <button type="button" class="fchip" data-factor-idx="${idx}" data-level="${f.level}" aria-pressed="${idx === defaultFactorIdx}">
          <span class="fchip-name">${escapeHtml(f.name)}</span>
          <span class="fchip-grade">${escapeHtml(f.grade)}</span>
          <span class="fchip-val">${escapeHtml(f.scoreText)}</span>
        </button>
      `;
    })
    .join('');
  const volFactor = factors[volIdx];
  const factorRefHtml = volFactor
    ? `
      <button type="button" class="factor-ref" data-factor-idx="${volIdx}" data-level="${volFactor.level}" aria-pressed="${volIdx === defaultFactorIdx}">
        <span class="factor-ref-main">성량 · 참고 <b>${volFactor.sim}%</b></span>
        <small>총점 미포함</small>
      </button>
    `
    : '';
  const initFactor = factors[defaultFactorIdx] || factors[0];

  const userAudioSrc =
    attempt.user_audio_url ||
    (state.lastUploadedDraft?.attemptId === attempt.id ? state.lastUploadedDraft.playbackUrl : '');

  const formatSpeedMeta = (c) => {
    const modelTag = `기준 ${c.refDur.toFixed(1)}초`;
    const mineTag = c.spoken ? `나 ${c.userDur.toFixed(1)}초` : '나';
    if (!c.spoken || c.confidence === 'low') {
      return { modelTag, mineTag, showDiff: false, shortSide: 'model', endFrac: 1, diffLabel: '' };
    }
    const diff = c.deltaSec;
    const absDiff = Math.abs(diff);
    const showDiff = absDiff >= 0.12;
    const shortSide = diff >= 0 ? 'model' : 'mine';
    const endFrac = Math.max(0.05, Math.min(1, Math.min(c.refDur, c.userDur) / Math.max(0.1, c.maxDur)));
    const diffLabel = `${diff > 0 ? '+' : '-'}${absDiff.toFixed(1)}초`;
    return { modelTag, mineTag, showDiff, shortSide, endFrac, diffLabel };
  };

  const buildMirrorSvgMarkup = (c, mEnv, uEnv) => {
    const maxAxis = Math.max(0.1, c.maxDur);
    const mPath = buildMirrorLaneData(mEnv, c.refOnset, c.refOffset, maxAxis, 'model');
    const uPath = c.spoken ? buildMirrorLaneData(uEnv, c.userOnset, c.userOffset, maxAxis, 'mine') : { area: '', edge: '' };
    const mPauseRects = (c.refPauses || [])
      .map((p) => {
        const x = ((p.startRel / maxAxis) * 1000).toFixed(1);
        const w = Math.max(2, (p.dur / maxAxis) * 1000).toFixed(1);
        return `<rect class="pause" x="${x}" y="4" width="${w}" height="40"/>`;
      })
      .join('');
    const uPauseRects = c.spoken
      ? (c.userPauses || [])
          .map((p) => {
            const x = ((p.startRel / maxAxis) * 1000).toFixed(1);
            const w = Math.max(2, (p.dur / maxAxis) * 1000).toFixed(1);
            return `<rect class="pause" x="${x}" y="52" width="${w}" height="40"/>`;
          })
          .join('')
      : '';
    return `
      <g class="lane lane--model">
        ${mPauseRects}
        <path class="area" d="${mPath.area}"/>
        <path class="edge" d="${mPath.edge}"/>
      </g>
      <line class="axis" x1="0" y1="48" x2="1000" y2="48"/>
      <g class="lane lane--mine">
        ${uPauseRects}
        <path class="area" d="${uPath.area}"/>
        <path class="edge" d="${uPath.edge}"/>
      </g>
    `;
  };

  const acousticRetryHtml = isAcousticOnly
    ? `<div class="inline-action-wrap"><button id="btn-reeval-inline" type="button" class="btn btn-primary btn-block">AI 정밀 채점 실행</button><p id="reeval-inline-msg" class="error-text"></p></div>`
    : '';
  const warnHtml = warnings.length
    ? `<p class="hero-warn">${escapeHtml(warnings[0])}</p>`
    : '';
  const targetOffset = (-(Math.max(50, Math.min(99, targetScore)) - 0.4)).toFixed(1);

  root.innerHTML = `
    ${misCardHtml}

    <!-- ① 총점 히어로 -->
    <article class="card result-hero" data-tone="${heroTone}" style="--i:${cardOrder++}">
      <div class="hero-top">
        <div id="hero-gauge" class="hero-gauge" style="--score:${displayScore}" role="img" aria-label="총점 ${displayScore}점, 목표 ${targetScore}점">
          <svg viewBox="0 0 120 120" width="124" height="124" aria-hidden="true">
            <path class="gauge-track" pathLength="100" d="M24.64 95.36A50 50 0 1 1 95.36 95.36"/>
            <path class="gauge-value" pathLength="100" d="M24.64 95.36A50 50 0 1 1 95.36 95.36"/>
            ${!isAcousticOnly ? `<path class="gauge-target" pathLength="100" d="M24.64 95.36A50 50 0 1 1 95.36 95.36" style="stroke-dashoffset:${targetOffset}"/>` : ''}
          </svg>
          <div class="gauge-center">
            <span id="hero-gauge-score" class="gauge-score">${displayScore}</span>
            <span class="gauge-scope${isPartial ? ' is-partial' : ''}">${escapeHtml(scopeText)}</span>
          </div>
          <span class="gauge-grade">${escapeHtml(gradeBadgeText)}</span>
        </div>
        <div class="hero-info">
          <p class="hero-verdict">${escapeHtml(heroVerdict)}</p>
          <p class="hero-summary">${escapeHtml(fb.overall_comment || '녹음 분석이 완료되었습니다.')}</p>
          <div class="hero-meta-line">${metaParts.join('<span class="meta-sep" aria-hidden="true">·</span>')}</div>
        </div>
      </div>
      ${warnHtml}
      ${acousticRetryHtml}
    </article>

    <!-- ② 세부 7요소 (7각형 레이더 + 3×2 공식 칩 + 성량 1줄 참고) -->
    <article class="card factor-card" style="--i:${cardOrder++}" aria-labelledby="factor-card-title">
      <header class="factor-head">
        <h3 id="factor-card-title" class="v3-card-title">세부 7요소</h3>
        ${weakCalloutHtml}
      </header>
      <div class="factor-layout">
        <div class="radar-wrap">${radarSvgHtml}</div>
        <div class="factor-side">
          <div class="factor-grid" role="group" aria-label="세부 항목 선택">${officialChipsHtml}</div>
          ${factorRefHtml}
        </div>
      </div>
      ${
        initFactor
          ? `<p id="factor-detail-bar" class="factor-detail" data-level="${initFactor.level}"><strong>${escapeHtml(initFactor.name)} ${escapeHtml(initFactor.grade)} (${escapeHtml(initFactor.scoreText)} · ${initFactor.sim}%)</strong><span>${escapeHtml(initFactor.why || initFactor.sub)}</span></p>`
          : ''
      }
    </article>

    <!-- ③ 문장별 1:1 비교 (초슬림 전체 듣기 + 시작점 정렬 2단 파형 + 3버튼) -->
    <article class="card cmp" style="--i:${cardOrder++}" aria-labelledby="cmp-title">
      <header class="cmp-head">
        <div class="cmp-head-main">
          <h3 id="cmp-title" class="cmp-title">문장별 1:1 비교</h3>
          <span class="v3-card-sub">${spokenCards.length && spokenCards.length < segments.length ? `${spokenCards.length}/${segments.length}문장` : `총 ${spokenCards.length || segments.length}문장`}</span>
        </div>
        <p class="cmp-sub">이어폰: 왼쪽 기준 · 오른쪽 나</p>
      </header>

      <div id="fullplay-box" class="fullplay" style="--p:0"${userAudioSrc ? '' : ' hidden'}>
        <div class="fullplay-row">
          <button id="btn-fullplay" type="button" class="fullplay-btn" aria-pressed="false" aria-label="내 녹음 전체 듣기">
            <span class="fullplay-ico">
              <svg class="ico ico-play" aria-hidden="true"><use href="#i-play"/></svg>
              <svg class="ico ico-pause" aria-hidden="true"><use href="#i-pause"/></svg>
            </span>
            <span class="fullplay-title">전체 듣기</span>
          </button>
          <span id="fullplay-time" class="fullplay-time"><b>0:00</b> / ${formatShortTime(fullUserDur)}</span>
          <button id="btn-auto-next" type="button" class="switch switch--compact" role="switch" aria-checked="${state.autoNextSentence}" aria-label="다음 문장 이어서 재생">
            <span class="switch-label">이어서</span>
            <span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span>
          </button>
        </div>
        <div class="fullplay-seek">
          <span class="fullplay-fill" aria-hidden="true"></span>
          <input id="fullplay-seek" type="range" min="0" max="1000" step="1" value="0" aria-label="내 녹음 전체 재생 위치">
        </div>
        <audio id="attempt-audio" preload="metadata" src="${escapeHtml(userAudioSrc)}" data-fallback-duration="${fullUserDur}" hidden></audio>
      </div>
      <p id="wp-status" class="wp-status-note" aria-live="polite"></p>

      <ol id="seg-compare-list" class="sent-list">
        ${
          spokenCards.length
            ? spokenCards
                .map((c) => {
                  const meta = formatSpeedMeta(c);
                  const segMis = misreadsBySeg.get(c.idx) || [];
                  const hasMis = segMis.length > 0;
                  const cardState = hasMis ? 'mismatch' : c.hasIssue ? 'weak' : 'good';
                  const flagHtml = hasMis
                    ? '<span class="seg-flag is-mis">대본 다름</span>'
                    : c.quality === 'improve'
                      ? '<span class="seg-flag is-warn">교정 추천</span>'
                      : '<span class="seg-flag is-good">양호</span>';
                  const sentMisHtml = hasMis
                    ? `<p class="sent-mis"><span class="sent-mis-lbl">들린 말</span>${segMis.map(renderMisreadPairHtml).join('<span class="meta-sep" aria-hidden="true">·</span>')}</p>`
                    : '';
                  const tipsHtml = c.segIssues.length
                    ? `<div class="seg-tips">${c.segIssues
                        .map(
                          (iss) => `
                      <p class="seg-tip">
                        <strong>${escapeHtml(CATEGORY_META[iss.category]?.name || iss.category)} · "${escapeHtml(iss.phrase)}"</strong>
                        <span>${escapeHtml(iss.issue)}${iss.tip ? ` → ${escapeHtml(iss.tip)}` : ''}</span>
                      </p>
                    `,
                        )
                        .join('')}</div>`
                    : '';

                  const noStr = String(c.idx + 1).padStart(2, '0');

                  return `
                <li id="seg-card-${c.idx}" class="sent"
                    data-idx="${c.idx}"
                    data-state="${cardState}"
                    data-spoken="true"
                    data-weak="${c.hasIssue || hasMis}">
                  <div class="sent-top">
                    <span class="sent-no">${noStr}</span>
                    ${flagHtml}
                  </div>
                  <p class="sent-text">${highlightMisreadsInScriptHtml(c.seg.text, segMis)}</p>
                  ${sentMisHtml}
                  <div class="mirror" role="slider" tabindex="0"
                       aria-label="${c.idx + 1}번 문장 비교 재생 위치"
                       aria-valuemin="0" aria-valuemax="${c.maxDur.toFixed(1)}" aria-valuenow="0" aria-valuetext="0초"
                       style="--pos:0; --end:${meta.endFrac.toFixed(4)}">
                    <svg class="mirror-svg" viewBox="0 0 1000 96" preserveAspectRatio="none" aria-hidden="true" focusable="false">
                      ${buildMirrorSvgMarkup(c, initModelEnv, initUserEnv)}
                    </svg>
                    <span class="mirror-tag mirror-tag--model">${escapeHtml(meta.modelTag)}</span>
                    <span class="mirror-tag mirror-tag--mine">${escapeHtml(meta.mineTag)}</span>
                    <div class="mirror-diff" data-short="${meta.shortSide}"${meta.showDiff ? '' : ' hidden'}>
                      <span class="mirror-diff-label">${escapeHtml(meta.diffLabel)}</span>
                    </div>
                    <div class="mirror-head" aria-hidden="true"></div>
                  </div>
                  <div class="sent-actions">
                    <button type="button" class="pbtn pbtn--both" data-seg-dual="${c.idx}" aria-pressed="false">
                      <svg class="ico ico-play" aria-hidden="true"><use href="#i-play"/></svg>
                      <svg class="ico ico-pause" aria-hidden="true"><use href="#i-pause"/></svg>
                      <span>동시 비교</span>
                    </button>
                    <button type="button" class="pbtn pbtn--model pbtn--mini" data-seg-model="${c.idx}" aria-pressed="false">
                      <svg class="ico ico-play" aria-hidden="true"><use href="#i-play"/></svg>
                      <svg class="ico ico-pause" aria-hidden="true"><use href="#i-pause"/></svg>
                      <span>기준</span>
                    </button>
                    <button type="button" class="pbtn pbtn--mine pbtn--mini" data-seg-mine="${c.idx}" aria-pressed="false">
                      <svg class="ico ico-play" aria-hidden="true"><use href="#i-play"/></svg>
                      <svg class="ico ico-pause" aria-hidden="true"><use href="#i-pause"/></svg>
                      <span>나</span>
                    </button>
                  </div>
                  ${tipsHtml}
                </li>
              `;
                })
                .join('')
            : `<li class="sent-empty">${verdict === 'script_mismatch' ? '대본과 일치하는 문장이 없어 1:1 비교를 표시하지 않았습니다.' : '녹음된 문장이 감지되지 않았습니다.'}</li>`
        }
      </ol>
    </article>
  `;

  animateScoreHero($('hero-gauge'), $('hero-gauge-score'), displayScore);

  // Update sticky bottom CTA
  const ctaBtn = $('btn-retry-practice');
  ctaBtn.disabled = false;
  ctaBtn.textContent = '다시 녹음하기';

  const statusEl = $('wp-status');
  const modelCacheKey = `model:${script.id}`;
  const userCacheKey = `user:${attempt.id}`;
  const cardByIdx = new Map(segCardsData.map((c) => [c.idx, c]));

  // Strict blob match for instant dual-play decode
  const userBlobForAttempt =
    state.lastUploadedDraft && state.lastUploadedDraft.attemptId === attempt.id
      ? state.lastUploadedDraft.wavBlob
      : null;

  // Pre-decode model & user audio, then upgrade all mirror SVGs & alignment bounds to 10ms PCM precision
  const renderGen = state.evalGen;
  preDecodeResultAudio(script, attempt, userBlobForAttempt);
  if (script.model_audio_url && (attempt.user_audio_url || userBlobForAttempt)) {
    Promise.all([
      getDecodedAudioBuffer(modelCacheKey, script.model_audio_url),
      getDecodedAudioBuffer(userCacheKey, attempt.user_audio_url, userBlobForAttempt),
    ])
      .then(([mBuf, uBuf]) => {
        if (renderGen !== state.evalGen || state.activeAttempt?.id !== attempt.id) return;
        const mEnv10 = get10msEnvelopeForBuffer(modelCacheKey, mBuf);
        const uEnv10 = get10msEnvelopeForBuffer(userCacheKey, uBuf);
        applyAlignmentToCards(mEnv10, uEnv10);
        for (const c of segCardsData) {
          const cardEl = $(`seg-card-${c.idx}`);
          if (!cardEl) continue;
          const meta = formatSpeedMeta(c);
          const mirrorEl = cardEl.querySelector('.mirror');
          if (mirrorEl) {
            const mTag = mirrorEl.querySelector('.mirror-tag--model');
            if (mTag) mTag.textContent = meta.modelTag;
            const uTag = mirrorEl.querySelector('.mirror-tag--mine');
            if (uTag) uTag.textContent = meta.mineTag;
            mirrorEl.style.setProperty('--end', meta.endFrac.toFixed(4));
            mirrorEl.setAttribute('aria-valuemax', c.maxDur.toFixed(1));
            const svgEl = mirrorEl.querySelector('.mirror-svg');
            if (svgEl) svgEl.innerHTML = buildMirrorSvgMarkup(c, mEnv10, uEnv10);
            const diffEl = mirrorEl.querySelector('.mirror-diff');
            if (diffEl) {
              diffEl.dataset.short = meta.shortSide;
              diffEl.hidden = !meta.showDiff;
              const lbl = diffEl.querySelector('.mirror-diff-label');
              if (lbl) lbl.textContent = meta.diffLabel;
            }
          }
        }
      })
      .catch(() => {});
  }

  // Bind ultra-slim full recording player (#attempt-audio) + active sentence highlight
  const attemptAudioEl = $('attempt-audio');
  const fullplayBox = $('fullplay-box');
  const fullplayBtn = $('btn-fullplay');
  const fullplaySeek = $('fullplay-seek');
  const fullplayTime = $('fullplay-time');
  if (attemptAudioEl && fullplayBox && fullplayBtn && fullplaySeek && fullplayTime) {
    let refreshedOnce = false;
    let pendingRatio = null;
    const getTotalDur = () => {
      if (Number.isFinite(attemptAudioEl.duration) && attemptAudioEl.duration > 0) return attemptAudioEl.duration;
      return Number(attemptAudioEl.dataset.fallbackDuration) || fullUserDur || 0;
    };
    const syncFullplay = () => {
      const total = getTotalDur();
      const cur = Number.isFinite(attemptAudioEl.currentTime) ? attemptAudioEl.currentTime : 0;
      const ratio = total > 0 ? Math.max(0, Math.min(1, cur / total)) : 0;
      fullplayBox.style.setProperty('--p', ratio.toFixed(4));
      fullplaySeek.value = String(Math.round(ratio * 1000));
      fullplayTime.innerHTML = `<b>${formatShortTime(cur)}</b> / ${formatShortTime(total)}`;
      const isPlaying = !attemptAudioEl.paused && !attemptAudioEl.ended;
      fullplayBtn.setAttribute('aria-pressed', String(isPlaying));
      if (isPlaying && !playCtrl.activeKey) {
        let activeIdx = -1;
        for (const c of spokenCards) {
          if (cur >= c.userOnset - 0.12 && cur <= c.userOffset + 0.18) {
            activeIdx = c.idx;
            break;
          }
        }
        for (const li of root.querySelectorAll('#seg-compare-list > .sent')) {
          const isCur = Number(li.dataset.idx) === activeIdx;
          if (isCur) li.setAttribute('aria-current', 'true');
          else li.removeAttribute('aria-current');
        }
      }
    };
    attemptAudioEl.addEventListener('error', async () => {
      if (refreshedOnce) return;
      refreshedOnce = true;
      try {
        const res = await api.getAttempt(attempt.id);
        if (res?.attempt?.user_audio_url) {
          attempt.user_audio_url = res.attempt.user_audio_url;
          attemptAudioEl.src = res.attempt.user_audio_url;
        }
      } catch { /* ignore */ }
    });
    attemptAudioEl.addEventListener('loadedmetadata', () => {
      if (pendingRatio !== null && Number.isFinite(attemptAudioEl.duration) && attemptAudioEl.duration > 0) {
        try { attemptAudioEl.currentTime = pendingRatio * attemptAudioEl.duration; } catch { /* ignore */ }
        pendingRatio = null;
      }
      syncFullplay();
    });
    attemptAudioEl.addEventListener('timeupdate', syncFullplay);
    attemptAudioEl.addEventListener('play', () => {
      stopPlayback({ keepAttemptAudio: true });
      syncFullplay();
    });
    attemptAudioEl.addEventListener('pause', () => {
      syncFullplay();
      for (const li of root.querySelectorAll('#seg-compare-list > .sent:not([data-playing="true"])')) {
        li.removeAttribute('aria-current');
      }
    });
    attemptAudioEl.addEventListener('ended', () => {
      syncFullplay();
      for (const li of root.querySelectorAll('#seg-compare-list > .sent')) li.removeAttribute('aria-current');
    });
    fullplayBtn.addEventListener('click', () => {
      if (attemptAudioEl.paused || attemptAudioEl.ended) {
        stopPlayback({ keepAttemptAudio: true });
        setPlaybackAudioSession();
        attemptAudioEl.play().catch(() => {});
      } else {
        attemptAudioEl.pause();
      }
    });
    fullplaySeek.addEventListener('input', () => {
      const ratio = Math.max(0, Math.min(1, Number(fullplaySeek.value) / 1000));
      fullplayBox.style.setProperty('--p', ratio.toFixed(4));
      if (Number.isFinite(attemptAudioEl.duration) && attemptAudioEl.duration > 0) {
        try { attemptAudioEl.currentTime = ratio * attemptAudioEl.duration; } catch { /* ignore */ }
        pendingRatio = null;
      } else {
        pendingRatio = ratio;
      }
      syncFullplay();
    });
    syncFullplay();
  }

  // Edit target score
  $('btn-edit-target')?.addEventListener('click', async () => {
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

  // Inline re-evaluate (if acoustic_only)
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

  // Auto-next switch
  const autoNextBtn = $('btn-auto-next');
  autoNextBtn?.addEventListener('click', () => {
    state.autoNextSentence = !state.autoNextSentence;
    autoNextBtn.setAttribute('aria-checked', String(state.autoNextSentence));
    if (!state.autoNextSentence && playCtrl.autoNextTimer) {
      clearTimeout(playCtrl.autoNextTimer);
      playCtrl.autoNextTimer = 0;
    }
    try { localStorage.setItem('pa:auto-next', state.autoNextSentence ? 'true' : 'false'); } catch { /* ignore */ }
  });

  // Top misread row click -> scroll to matching sentence card & flash mis-mark
  for (const row of root.querySelectorAll('.mis-row[data-jump-seg]')) {
    row.addEventListener('click', () => {
      const targetIdx = Number(row.dataset.jumpSeg);
      const cardEl = $(`seg-card-${targetIdx}`);
      if (!cardEl) return;
      cardEl.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'center' });
      cardEl.classList.remove('is-target');
      void cardEl.offsetWidth;
      cardEl.classList.add('is-target');
      setTimeout(() => cardEl.classList.remove('is-target'), 1800);
    });
  }

  // Compact 7-factor interactive chips + reference row -> update 1-line detail strip & radar active vertex
  const detailBar = $('factor-detail-bar');
  const factorBtns = Array.from(root.querySelectorAll('[data-factor-idx]'));
  const radarDots = Array.from(root.querySelectorAll('.radar-dot[data-i]'));
  const radarLbls = Array.from(root.querySelectorAll('.radar-lbl[data-i]'));
  for (const chip of factorBtns) {
    chip.addEventListener('click', () => {
      const idx = Number(chip.dataset.factorIdx);
      const f = factors[idx];
      if (!f) return;
      for (const c of factorBtns) c.setAttribute('aria-pressed', String(c === chip));
      for (const d of radarDots) {
        const isAct = Number(d.dataset.i) === idx;
        d.classList.toggle('is-active', isAct);
        d.setAttribute('r', isAct ? '5.2' : d.classList.contains('is-low') ? '4.2' : '3.4');
      }
      for (const l of radarLbls) {
        l.classList.toggle('is-active', Number(l.dataset.i) === idx);
      }
      if (detailBar) {
        detailBar.dataset.level = f.level;
        detailBar.innerHTML = `<strong>${escapeHtml(f.name)} ${escapeHtml(f.grade)} (${escapeHtml(f.scoreText)} · ${f.sim}%)</strong><span>${escapeHtml(f.why || f.sub)}</span>`;
      }
    });
  }

  // Launch aligned playback for a specific card & mode (with auto-next support)
  const launchSentencePlay = (idx, mode, seekSec = 0, isSeek = false) => {
    const c = cardByIdx.get(idx);
    const cardEl = $(`seg-card-${idx}`);
    if (!c || !cardEl) return;
    const mirrorEl = cardEl.querySelector('.mirror');
    const btnSelector = mode === 'both' ? '[data-seg-dual]' : mode === 'mine' ? '[data-seg-mine]' : '[data-seg-model]';
    const btnEl = cardEl.querySelector(btnSelector);

    const findNextVisibleSpokenIdx = () => {
      const visibleSpoken = Array.from(root.querySelectorAll('#seg-compare-list > .sent'))
        .filter((li) => !li.hidden && li.dataset.spoken === 'true')
        .map((li) => Number(li.dataset.idx));
      const pos = visibleSpoken.indexOf(idx);
      return pos >= 0 && pos + 1 < visibleSpoken.length ? visibleSpoken[pos + 1] : null;
    };

    playAlignedSentence({
      mode,
      cardData: c,
      modelCacheKey,
      userCacheKey,
      modelUrl: script.model_audio_url,
      userUrl: c.spoken ? attempt.user_audio_url : '',
      userBlob: c.spoken ? userBlobForAttempt : null,
      seekSec,
      isSeek,
      cardEl,
      btnEl,
      mirrorEl,
      statusEl,
      onAutoNext: mode === 'both'
        ? () => {
            const nextIdx = findNextVisibleSpokenIdx();
            if (nextIdx === null) return;
            const nextCard = $(`seg-card-${nextIdx}`);
            if (nextCard) {
              nextCard.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
            }
            launchSentencePlay(nextIdx, 'both', 0, false);
          }
        : null,
    });
  };

  // Wire per-sentence 3 buttons & mirror seek slider (click prevents scroll misfire & unlocks mobile AudioContext)
  for (const card of root.querySelectorAll('#seg-compare-list > .sent')) {
    const idx = Number(card.dataset.idx);
    const c = cardByIdx.get(idx);
    if (!c) continue;
    const mirrorEl = card.querySelector('.mirror');
    card.querySelector('[data-seg-model]')?.addEventListener('click', () => launchSentencePlay(idx, 'model', 0, false));
    card.querySelector('[data-seg-mine]')?.addEventListener('click', () => launchSentencePlay(idx, 'mine', 0, false));
    card.querySelector('[data-seg-dual]')?.addEventListener('click', () => launchSentencePlay(idx, 'both', 0, false));

    const getSeekMode = () => {
      if (playCtrl.activeKey === `seg-${idx}-model`) return 'model';
      if (playCtrl.activeKey === `seg-${idx}-mine`) return 'mine';
      return c.spoken ? 'both' : 'model';
    };

    mirrorEl?.addEventListener('click', (ev) => {
      const rect = mirrorEl.getBoundingClientRect();
      if (!rect.width) return;
      const pos = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
      const seekSec = pos * Math.max(0.1, c.maxDur);
      mirrorEl.style.setProperty('--pos', pos.toFixed(4));
      launchSentencePlay(idx, getSeekMode(), seekSec, true);
    });

    mirrorEl?.addEventListener('keydown', (ev) => {
      const cur = Number(mirrorEl.getAttribute('aria-valuenow')) || 0;
      let next = null;
      if (ev.key === 'ArrowRight') next = Math.min(c.maxDur, cur + 0.5);
      else if (ev.key === 'ArrowLeft') next = Math.max(0, cur - 0.5);
      else if (ev.key === 'Home') next = 0;
      else if (ev.key === 'End') next = Math.max(0, c.maxDur - 0.2);
      if (next !== null) {
        ev.preventDefault();
        launchSentencePlay(idx, getSeekMode(), next, true);
      }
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

  const modelAudioEl = $('model-audio');
  modelAudioEl.addEventListener('play', () => setModelPlaying(true));
  modelAudioEl.addEventListener('pause', () => setModelPlaying(false));
  modelAudioEl.addEventListener('ended', () => setModelPlaying(false));
  modelAudioEl.addEventListener('emptied', () => setModelPlaying(false));
  state.syncModelPlayer = bindDuetPlayer(modelAudioEl, {
    playBtn: $('btn-model-play'),
    seekInput: $('model-seek'),
    fillEl: $('model-progress'),
    timeEl: $('model-time'),
    labelName: '기준 보이스',
    onBeforePlay: () => {
      if (state.segmentStopAt && state.segmentStopAt.el === modelAudioEl) {
        state.segmentStopAt = null;
      }
      modelAudioEl.defaultPlaybackRate = 1.0;
      modelAudioEl.playbackRate = 1.0;
    },
  });

  document.addEventListener(
    'seeking',
    (ev) => {
      if (!state.programmaticSeek && state.segmentStopAt && state.segmentStopAt.el === ev.target) {
        state.segmentStopAt = null;
        if (ev.target === $('model-audio')) clearSegmentPlayingUi();
      }
    },
    true,
  );

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPlayback();
  });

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
    showView('list');
    try {
      await loadScripts();
    } catch (err) {
      alert(err.message || '목록을 새로고침하지 못했습니다.');
    }
  });

  // Result view navigation
  const returnToPractice = () => {
    state.evalGen += 1;
    stopPolling();
    stopLoadTimer();
    disposeCompareAudio();
    if (state.activeScript) {
      const modelAudio = $('model-audio');
      modelAudio.defaultPlaybackRate = 1.0;
      modelAudio.playbackRate = 1.0;
      renderSegments(state.activeScript);
      showView('practice');
    } else {
      showView('list');
    }
  };

  $('btn-result-back').addEventListener('click', () => returnToPractice());
  $('btn-retry-practice').addEventListener('click', () => returnToPractice());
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
    showView('list');
    await loadScripts().catch(() => {});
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

  // Shadowing sheet close & background safety teardown
  $('btn-close-shadow')?.addEventListener('click', () => closeShadowSheet());
  $('dialog-shadow')?.addEventListener('close', () => {
    if (shadowCtrl.open) closeShadowSheet();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && shadowCtrl.open) closeShadowSheet();
  });
  window.addEventListener('pagehide', () => {
    if (shadowCtrl.open) closeShadowSheet();
  });

  // History full sheet close
  $('btn-close-history')?.addEventListener('click', () => $('dialog-history')?.close());

  // Record button (scroll-independent bottom dock)
  $('btn-record').addEventListener('click', async () => {
    const btn = $('btn-record');
    if (!recorder.isRecording()) {
      if (shadowCtrl.open) closeShadowSheet();
      state.evalGen += 1;
      state.recTapHintShown = false;
      disposeCompareAudio();
      pauseAllAudio(false);
      for (const it of document.querySelectorAll('#script-segments .seg-item')) {
        it.classList.remove('active', 'is-reading');
      }
      for (const b of document.querySelectorAll('#script-segments .seg-btn')) {
        b.classList.remove('active', 'is-playing', 'is-reading');
      }
      btn.disabled = true;
      try {
        await recorder.start({
          onLevel(rms) {
            setRecLevelBars(rms);
            btn.style.setProperty('--rec-level', rms.toFixed(3));
          },
          onTick(sec) {
            const txt = formatTime(sec);
            $('rec-timer').textContent = txt;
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

  // Upload existing Voice Memo file -> auto-evaluate (blocked while recording)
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

  // Practice overflow menu sheet (Edit / Delete)
  const dialogMenu = $('dialog-script-menu');
  const dialogEdit = $('dialog-edit');
  $('btn-script-menu').addEventListener('click', () => {
    if (!state.activeScript || recorder.isRecording() || state.stoppingRecord) return;
    dialogMenu.showModal();
  });
  $('btn-menu-close').addEventListener('click', () => dialogMenu.close());
  $('btn-menu-edit').addEventListener('click', () => {
    dialogMenu.close();
    if (!state.activeScript) return;
    $('edit-title').value = state.activeScript.title || '';
    $('edit-category').value = state.activeScript.category || '';
    $('edit-script-text').value = state.activeScript.script_text || '';
    $('edit-error').textContent = '';
    dialogEdit.showModal();
  });
  $('btn-menu-delete').addEventListener('click', async () => {
    dialogMenu.close();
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
      shadowCtrl.modelContourCache.clear();
      $('practice-title').textContent = state.activeScript.title;
      renderSegments(state.activeScript);
      dialogEdit.close();
    } catch (err) {
      errEl.textContent = err.message;
    } finally {
      btn.disabled = false;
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

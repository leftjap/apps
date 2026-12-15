import { buildSegmentsFromPauses, compareMetrics } from './audio.js';
import { escapeHtml, renderScriptHtml } from './markup.js';
import { clearSavedToken, createApiClient, getSavedToken, PA_STORAGE_KEYS, saveToken } from './api.js';
import { createVoiceRecorder, decodeBlobToWavAndMetrics, MAX_RECORD_SEC } from './recorder.js';

function safeGet(key, fallback) {
  try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
}
function safeSet(key, val) {
  try { localStorage.setItem(key, val); } catch { /* ignore */ }
}

const state = {
  lang: safeGet(PA_STORAGE_KEYS.lang, 'en'),
  mode: safeGet(PA_STORAGE_KEYS.mode, 'pro'),
  aiEnabled: false,
  rubrics: {},
  scripts: [],
  activeScript: null,
  attempts: [],
  activeAttempt: null,
  draft: null,
  pollTimer: 0,
  pollGen: 0,
  segmentStopAt: null,
  programmaticSeek: false,
  playbackRate: 1.0,
  returnToPracticeAfterUnlock: false,
  stoppingRecord: false,
  recordDoneTimer: 0,
};

const $ = (id) => document.getElementById(id);
const recorder = createVoiceRecorder();

const api = createApiClient({
  onUnauthorized(msg) {
    stopPolling();
    const keepDraft = Boolean(state.activeScript && state.draft);
    if (keepDraft) {
      state.returnToPracticeAfterUnlock = true;
      pauseAllAudio();
      showView('lock');
      $('lock-error').textContent = `${msg} (재인증 후 방금 녹음한 화면으로 바로 돌아갑니다)`;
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

function formatDate(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    return `${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

function showView(name) {
  $('view-lock').hidden = name !== 'lock';
  $('view-list').hidden = name !== 'list';
  $('view-practice').hidden = name !== 'practice';
}

function stopPolling() {
  state.pollGen += 1;
  if (state.pollTimer) {
    clearTimeout(state.pollTimer);
    state.pollTimer = 0;
  }
}

function pauseAllAudio(clearSrc = false) {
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

function revokeDraftUrl() {
  if (state.draft?.playbackUrl) {
    URL.revokeObjectURL(state.draft.playbackUrl);
  }
  state.draft = null;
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
    }, 1800);
  }
}

function resetRecordButtonUi() {
  const btn = $('btn-record');
  if (!btn) return;
  setRecordState('idle', '녹음 시작');
  btn.disabled = false;
}

function resetSession() {
  stopPolling();
  recorder.cancel().catch(() => {});
  resetRecordButtonUi();
  pauseAllAudio(true);
  revokeDraftUrl();
  state.scripts = [];
  state.attempts = [];
  state.activeScript = null;
  state.activeAttempt = null;
  state.rubrics = {};
  state.returnToPracticeAfterUnlock = false;
  $('script-list').innerHTML = '';
  $('script-segments').innerHTML = '';
  $('history-list').innerHTML = '';
  $('result-content').innerHTML = '';
  $('draft-acoustic').innerHTML = '';
  $('draft-card').hidden = true;
  $('result-card').hidden = true;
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

function describeDurationRatio(ratioPct) {
  if (ratioPct === null || ratioPct === undefined) return '비교 불가';
  const diff = ratioPct - 100;
  if (Math.abs(diff) <= 4) return '모델과 거의 동일';
  return diff > 0 ? `모델보다 ${diff}% 느림` : `모델보다 ${Math.abs(diff)}% 빠름`;
}

function renderWaveBars(timeline, isUser) {
  const arr = Array.isArray(timeline) && timeline.length ? timeline : new Array(60).fill(0);
  const bars = [];
  const step = Math.max(1, Math.floor(arr.length / 60));
  for (let i = 0; i < 60; i++) {
    const v = Number(arr[Math.min(arr.length - 1, i * step)] || 0);
    const pct = Math.max(6, Math.round(v * 100));
    const cls = v < 0.14 ? 'wave-bar silent' : isUser ? 'wave-bar user' : 'wave-bar';
    bars.push(`<div class="${cls}" style="block-size:${pct}%"></div>`);
  }
  return `<div class="wave-bars" aria-hidden="true">${bars.join('')}</div>`;
}

function renderAcousticComparisonHtml(modelMetrics, userMetrics) {
  if (!userMetrics) return '';
  if (userMetrics.hasSpeech === false) {
    return `<div class="info-banner">음성이 거의 감지되지 않았습니다. 마이크 권한·입력 음량을 확인해 주세요.</div>`;
  }
  const cmp = compareMetrics(modelMetrics, userMetrics);
  const speedText = describeDurationRatio(cmp.durationRatioPct);
  const mTrim = Number(modelMetrics?.trimmedDurationSec || modelMetrics?.durationSec || 0).toFixed(1);
  const uTrim = Number(userMetrics?.trimmedDurationSec || userMetrics?.durationSec || 0).toFixed(1);
  const mPause = Number(modelMetrics?.avgPauseSec || 0).toFixed(2);
  const uPause = Number(userMetrics?.avgPauseSec || 0).toFixed(2);
  const uMaxPause = Number(userMetrics?.maxPauseSec || 0).toFixed(2);
  const dropDb = Number(userMetrics?.endingDropDb || 0).toFixed(1);

  return `
    <div class="metric-grid">
      <div class="metric-tile">
        <div class="metric-label">순수 발화 속도</div>
        <div class="metric-val">${escapeHtml(speedText)}</div>
        <div class="metric-sub">모델 ${mTrim}초 / 나 ${uTrim}초</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">평균 휴지 (0.35초+)</div>
        <div class="metric-val">${uPause}초</div>
        <div class="metric-sub">모델 ${mPause}초 · 최장 ${uMaxPause}초</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">휴지 횟수</div>
        <div class="metric-val">${Number(userMetrics.pauseCount || 0)}회</div>
        <div class="metric-sub">모델 ${Number(modelMetrics?.pauseCount || 0)}회</div>
      </div>
      <div class="metric-tile">
        <div class="metric-label">후반 음량 변화</div>
        <div class="metric-val">${dropDb} dB</div>
        <div class="metric-sub">${Number(dropDb) < -3 ? '후반 음량이 다소 작아짐' : '안정적'}</div>
      </div>
    </div>
    <div class="wave-compare">
      <div class="wave-row-label"><span>모델 에너지 · 휴지(분홍)</span><span>${mTrim}초</span></div>
      ${renderWaveBars(modelMetrics?.rmsTimeline, false)}
      <div class="wave-row-label"><span>내 녹음 에너지 · 휴지(분홍)</span><span>${uTrim}초</span></div>
      ${renderWaveBars(userMetrics?.rmsTimeline, true)}
    </div>
  `;
}

function updateAiPill() {
  const pill = $('ai-status-pill');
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
  for (const btn of document.querySelectorAll('.seg-tab')) {
    const active = btn.dataset.lang === state.lang;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  }
  const banner = $('list-banner');
  if (!state.aiEnabled) {
    banner.hidden = false;
    banner.textContent = '현재 AI API 키 연결 전입니다. 모델 보이스 청취·문장 구간 재생·녹음·속도/휴지 비교·녹음 저장은 모두 바로 사용 가능하며, 키 연결 후 저장된 녹음도 바로 6항목 채점할 수 있습니다.';
  } else {
    banner.hidden = true;
  }

  const list = state.scripts.filter((s) => s.lang === state.lang);
  const el = $('script-list');
  if (!list.length) {
    el.innerHTML = `<div class="card"><p class="muted">등록된 ${state.lang === 'ko' ? '한국어' : '영어'} 방송문이 아직 없습니다. 상단의 <strong>+ 방송문 추가</strong>로 모델 보이스와 대본을 올려보세요.</p></div>`;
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
        badge = '<span class="pill pill-warn">채점 중</span>';
      }
      return `
        <button type="button" class="script-item" data-id="${escapeHtml(s.id)}">
          <div class="script-item-top">
            <span class="script-item-title">${escapeHtml(s.title)}</span>
            ${badge}
          </div>
          <div class="script-item-meta">
            <span>${escapeHtml(s.category || '일반')}</span>
            <span>모델 ${formatTime(s.model_duration_sec)}</span>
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

function renderSegments(script) {
  const segs = Array.isArray(script.segments) && script.segments.length
    ? script.segments
    : String(script.script_text || '')
        .split(/\r?\n/)
        .filter((l) => l.trim())
        .map((text, index) => ({ index, text, start_sec: null, end_sec: null }));

  const el = $('script-segments');
  el.innerHTML = segs
    .map((s, i) => {
      const startAttr = Number.isFinite(Number(s.start_sec)) ? String(Number(s.start_sec)) : '';
      const endAttr = Number.isFinite(Number(s.end_sec)) ? String(Number(s.end_sec)) : '';
      return `
        <button type="button" class="seg-btn" data-idx="${i}" data-start="${startAttr}" data-end="${endAttr}">
          <span class="seg-idx">${i + 1}</span>
          <span class="seg-text">${renderScriptHtml(s.text)}</span>
        </button>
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

async function openPractice(script) {
  stopPolling();
  revokeDraftUrl();
  state.activeScript = script;
  state.activeAttempt = null;
  state.attempts = [];
  state.playbackRate = 1.0;

  $('practice-title').textContent = script.title;
  const m = script.model_metrics || {};
  $('model-meta').textContent = `길이 ${formatTime(script.model_duration_sec)} · 휴지 ${Number(m.pauseCount || 0)}회 (평균 ${Number(m.avgPauseSec || 0).toFixed(2)}초)`;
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
  $('draft-card').hidden = true;
  $('result-card').hidden = true;
  $('draft-error').textContent = '';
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
        badge = '<span class="pill pill-warn">AI 채점 중</span>';
      } else if (a.status === 'error') {
        badge = '<span class="pill pill-muted">오류</span>';
      }
      return `
        <div class="history-row">
          <button type="button" class="history-main" data-id="${escapeHtml(a.id)}">
            <div><strong>${formatDate(a.created_at)}</strong> · ${formatTime(a.duration_sec)}</div>
            <div class="small muted">${badge} ${a.ai_model ? escapeHtml(a.ai_model) : ''}</div>
          </button>
          <button type="button" class="btn btn-ghost btn-sm btn-danger-text" data-del="${escapeHtml(a.id)}">삭제</button>
        </div>
      `;
    })
    .join('');

  for (const btn of el.querySelectorAll('.history-main')) {
    btn.addEventListener('click', () => {
      const found = state.attempts.find((x) => x.id === btn.dataset.id);
      if (found) showAttemptResult(found);
    });
  }
  for (const btn of el.querySelectorAll('[data-del]')) {
    btn.addEventListener('click', async () => {
      if (!confirm('이 연습 기록을 삭제할까요?')) return;
      try {
        await api.deleteAttempt(btn.dataset.del);
        if (state.activeAttempt?.id === btn.dataset.del) {
          stopPolling();
          state.activeAttempt = null;
          $('result-card').hidden = true;
        }
        await loadAttemptsForActiveScript();
      } catch (err) {
        alert(err.message || '기록 삭제에 실패했습니다.');
      }
    });
  }
}

function showAttemptResult(attempt) {
  stopPolling();
  state.activeAttempt = attempt;
  const card = $('result-card');
  const box = $('result-content');
  card.hidden = false;

  const script = state.activeScript;
  if (!script) return;
  const rubricMeta = state.rubrics[script.lang] || { target_score: 90 };
  const targetScore = Number(rubricMeta.target_score || 90);
  const acousticHtml = renderAcousticComparisonHtml(script.model_metrics, attempt.client_metrics);
  const userAudioHtml = attempt.user_audio_url
    ? `<audio id="attempt-audio" controls preload="metadata" src="${escapeHtml(attempt.user_audio_url)}" class="audio-native"></audio>`
    : '';

  if (attempt.status === 'pending') {
    box.innerHTML = `
      <div class="card-head">
        <span class="eyebrow">AI 정밀 분석 중 (30~90초)</span>
        <span class="pill pill-warn">${escapeHtml(attempt.ai_model || 'Gemini')}</span>
      </div>
      <p class="small muted">화면이 꺼져도 백그라운드에서 계속 분석됩니다. 먼저 측정된 음향 비교를 확인해 보세요.</p>
      ${userAudioHtml}
      ${acousticHtml}
    `;
    startPollingAttempt(attempt.id);
    return;
  }

  if (attempt.status === 'acoustic_only') {
    box.innerHTML = `
      <div class="card-head">
        <span class="eyebrow">음향 비교 및 녹음 저장 완료</span>
        <span class="pill pill-warn">AI 키 연결 대기</span>
      </div>
      <p class="small muted">녹음과 속도·휴지 비교가 저장되었습니다. 나중에 AI API 키를 연결하면 아래 버튼으로 이 녹음 그대로 6항목 채점을 받을 수 있습니다.</p>
      ${userAudioHtml}
      ${acousticHtml}
      <div class="dialog-actions">
        <button id="btn-reeval" type="button" class="btn btn-primary btn-sm">AI 정밀 평가 실행</button>
      </div>
      <p id="reeval-msg" class="error-text"></p>
    `;
    bindReevalButton(attempt.id);
    return;
  }

  if (attempt.status === 'error') {
    box.innerHTML = `
      <div class="card-head">
        <span class="eyebrow">AI 평가 오류</span>
        <span class="pill pill-muted">재시도 가능</span>
      </div>
      <p class="error-text">${escapeHtml(attempt.error_message || '알 수 없는 오류가 발생했습니다.')}</p>
      ${userAudioHtml}
      ${acousticHtml}
      <div class="dialog-actions">
        <button id="btn-reeval" type="button" class="btn btn-primary btn-sm">다시 평가 실행</button>
      </div>
      <p id="reeval-msg" class="error-text"></p>
    `;
    bindReevalButton(attempt.id);
    return;
  }

  // status === 'done'
  const fb = attempt.feedback || {};
  const priorities = Array.isArray(fb.top_priorities) ? fb.top_priorities.slice(0, 3) : [];
  const rubricItems = Array.isArray(attempt.rubric) ? attempt.rubric : [];
  const issues = Array.isArray(fb.phrase_issues) ? fb.phrase_issues : [];
  const omissions = Array.isArray(fb.script_omissions) ? fb.script_omissions : [];
  const totalNum = Number(attempt.total_score || 0);

  const doneAttempts = state.attempts.filter((a) => a.status === 'done' && a.total_score !== null);
  const idx = doneAttempts.findIndex((a) => a.id === attempt.id);
  const prev = idx >= 0 && doneAttempts[idx + 1] ? doneAttempts[idx + 1] : null;
  const deltaText = prev
    ? (() => {
        const d = totalNum - Number(prev.total_score);
        return d === 0 ? '직전과 동일' : d > 0 ? `직전 대비 +${d}점` : `직전 대비 ${d}점`;
      })()
    : '첫 AI 채점';

  const gap = totalNum - targetScore;
  const targetText = gap >= 0 ? `개인 목표(${targetScore}점) 달성 (+${gap})` : `개인 목표(${targetScore}점)까지 ${Math.abs(gap)}점`;

  box.innerHTML = `
    ${
      priorities.length
        ? `<div class="top-priorities">
            <h3>핵심 개선 포인트 TOP ${priorities.length}</h3>
            <ol>${priorities.map((p) => `<li>${escapeHtml(p)}</li>`).join('')}</ol>
          </div>`
        : ''
    }
    <div class="score-hero">
      <div>
        <div class="score-big">${totalNum}<span> / 100</span></div>
        <div class="small muted">${escapeHtml(targetText)} · ${escapeHtml(deltaText)}</div>
      </div>
      <button id="btn-edit-target" type="button" class="btn btn-soft btn-sm">목표선 ${targetScore}점</button>
    </div>
    <p class="tiny-tip">AI 채점은 ±2점 정도 차이가 날 수 있습니다. 실제 시험의 공식 합불 판정을 대신하지 않습니다.</p>
    ${fb.overall_comment ? `<p class="small">${escapeHtml(fb.overall_comment)}</p>` : ''}

    <div class="rubric-grid">
      ${rubricItems
        .map(
          (r) => `
        <div class="rubric-tile">
          <div class="rubric-tile-head">
            <strong class="small">${escapeHtml(r.label)}</strong>
            <span class="grade-badge grade-${escapeHtml(r.grade)}">${escapeHtml(r.grade)} · ${Number(r.score)}/${Number(r.max_score)}</span>
          </div>
          <p class="tiny-tip">${escapeHtml(r.summary || '')}</p>
        </div>
      `,
        )
        .join('')}
    </div>

    ${userAudioHtml}
    ${acousticHtml}

    ${
      omissions.length
        ? `<div class="info-banner"><strong>대본 오독/누락 의심:</strong> ${omissions.map(escapeHtml).join(', ')}</div>`
        : ''
    }

    ${
      issues.length
        ? `<div>
            <span class="eyebrow">구절별 교정 포인트</span>
            ${issues
              .map(
                (iss) => `
              <div class="issue-card sev-${escapeHtml(iss.severity || 'medium')}">
                <div class="card-head" style="margin-bottom:0">
                  <strong>"${escapeHtml(iss.phrase)}"</strong>
                  <span class="pill pill-muted">${escapeHtml(iss.category)}</span>
                </div>
                <div class="small">${escapeHtml(iss.issue)}</div>
                <div class="small muted">교정 팁: ${escapeHtml(iss.tip)}</div>
                <div class="issue-actions">
                  <button type="button" class="btn btn-soft btn-sm" data-play-model="${Number(iss.segment_index || 0)}">모델 구간 듣기</button>
                  <button type="button" class="btn btn-ghost btn-sm" data-play-user-start="${Number(iss.user_start_sec || 0)}" data-play-user-end="${Number(iss.user_end_sec || 0)}">내 녹음 듣기</button>
                </div>
              </div>
            `,
              )
              .join('')}
          </div>`
        : ''
    }
  `;

  const targetBtn = $('btn-edit-target');
  if (targetBtn) {
    targetBtn.addEventListener('click', async () => {
      const next = Number(prompt('개인 목표 점수를 입력하세요 (50~100):', String(targetScore)));
      if (!Number.isFinite(next) || next < 50 || next > 100) return;
      try {
        const res = await api.updateRubricTarget(script.lang, next);
        state.rubrics[script.lang] = res.rubric;
        showAttemptResult(attempt);
      } catch (err) {
        alert(err.message || '목표 점수 변경에 실패했습니다.');
      }
    });
  }

  for (const btn of box.querySelectorAll('[data-play-model]')) {
    btn.addEventListener('click', () => {
      const segIdx = Number(btn.dataset.playModel);
      const seg = (script.segments || [])[segIdx];
      const audio = $('model-audio');
      if (seg && Number.isFinite(Number(seg.start_sec)) && Number.isFinite(Number(seg.end_sec))) {
        playAudioSlice(audio, Math.max(0, Number(seg.start_sec) - 0.5), Number(seg.end_sec) + 0.5);
      }
    });
  }

  for (const btn of box.querySelectorAll('[data-play-user-start]')) {
    btn.addEventListener('click', () => {
      const audio = $('attempt-audio');
      if (!audio) return;
      const s = Math.max(0, Number(btn.dataset.playUserStart) - 0.7);
      const e = Math.max(s + 1.5, Number(btn.dataset.playUserEnd) + 0.7);
      playAudioSlice(audio, s, e);
    });
  }
}

function bindReevalButton(attemptId) {
  const btn = $('btn-reeval');
  if (!btn) return;
  btn.addEventListener('click', async () => {
    btn.disabled = true;
    const msg = $('reeval-msg');
    msg.textContent = '';
    try {
      await api.reEvaluateAttempt(attemptId, state.mode);
      const latest = await api.getAttempt(attemptId);
      showAttemptResult(latest.attempt);
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
    }
  });
}

function startPollingAttempt(attemptId) {
  stopPolling();
  const gen = state.pollGen;
  let count = 0;
  const maxPolls = 50; // ~2.5 minutes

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
        showAttemptResult(att);
        return;
      }
      if (count >= maxPolls) {
        stopPolling();
        const box = $('result-content');
        if (box) {
          box.insertAdjacentHTML(
            'beforeend',
            '<p class="error-text">AI 분석이 예상보다 오래 걸리고 있습니다. 잠시 후 기록 목록에서 다시 열어 확인해 주세요.</p>',
          );
        }
        return;
      }
      state.pollTimer = setTimeout(poll, 3000);
    } catch (err) {
      if (gen !== state.pollGen) return;
      if (err && err.status >= 400 && err.status < 500) {
        stopPolling();
        return;
      }
      if (count >= maxPolls) {
        stopPolling();
        const box = $('result-content');
        if (box) {
          box.insertAdjacentHTML(
            'beforeend',
            '<p class="error-text">AI 분석이 예상보다 오래 걸리고 있습니다. 잠시 후 기록 목록에서 다시 열어 확인해 주세요.</p>',
          );
        }
        return;
      }
      state.pollTimer = setTimeout(poll, 4500);
    }
  };
  state.pollTimer = setTimeout(poll, 2500);
}

function showDraft(draft) {
  revokeDraftUrl();
  state.draft = draft;
  $('draft-card').hidden = false;
  $('draft-audio').src = draft.playbackUrl;
  $('draft-acoustic').innerHTML = renderAcousticComparisonHtml(state.activeScript?.model_metrics, draft.metrics);
  $('draft-error').textContent = draft.truncated
    ? `최대 길이(${MAX_RECORD_SEC / 60}분)를 넘어 앞 ${MAX_RECORD_SEC / 60}분 구간만 보존했습니다.`
    : '';
  $('btn-submit-eval').disabled = false;
  $('btn-submit-eval').textContent = '저장 및 평가 받기';
  $('draft-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function finishRecording() {
  if (state.stoppingRecord) return;
  state.stoppingRecord = true;
  const btn = $('btn-record');
  btn.disabled = true;
  setRecordState('converting', 'WAV 변환 중...');
  let succeeded = false;
  try {
    const draft = await recorder.stop();
    showDraft(draft);
    succeeded = true;
  } catch (err) {
    alert(err.message || '녹음 처리 중 오류가 발생했습니다.');
  } finally {
    state.stoppingRecord = false;
    btn.disabled = false;
    if (succeeded) {
      setRecordState('done', '녹음 완료');
    } else {
      setRecordState('idle', '녹음 시작');
    }
  }
}

function wireEvents() {
  // Single capture listener for slice stop on all audio elements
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

  // Clear segment stop when user manually scrubs native audio controls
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
      if (state.returnToPracticeAfterUnlock && state.activeScript && state.draft) {
        state.returnToPracticeAfterUnlock = false;
        showView('practice');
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

  $('btn-logout').addEventListener('click', () => {
    clearSavedToken();
    resetSession();
    showView('lock');
  });

  // Language tabs
  for (const tab of document.querySelectorAll('.seg-tab')) {
    tab.addEventListener('click', () => {
      state.lang = tab.dataset.lang;
      safeSet(PA_STORAGE_KEYS.lang, state.lang);
      renderScriptList();
    });
  }

  // Mode toggle
  for (const btn of document.querySelectorAll('.mode-btn')) {
    btn.classList.toggle('active', btn.dataset.mode === state.mode);
    btn.addEventListener('click', () => {
      state.mode = btn.dataset.mode;
      safeSet(PA_STORAGE_KEYS.mode, state.mode);
      for (const b of document.querySelectorAll('.mode-btn')) {
        b.classList.toggle('active', b.dataset.mode === state.mode);
      }
    });
  }

  // Back to list
  $('btn-back').addEventListener('click', async () => {
    stopPolling();
    if (recorder.isRecording()) await recorder.cancel();
    resetRecordButtonUi();
    pauseAllAudio(true);
    revokeDraftUrl();
    state.activeScript = null;
    state.activeAttempt = null;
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

  // Record button
  $('btn-record').addEventListener('click', async () => {
    const btn = $('btn-record');
    if (!recorder.isRecording()) {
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
              showDraft(draft);
              setRecordState('done', '녹음 복구됨');
              $('draft-error').textContent = '외부 요인으로 녹음이 중단되어 지금까지의 녹음을 복구했습니다.';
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

  // Upload existing Voice Memo file
  $('file-upload-input').addEventListener('change', async (ev) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const btn = $('btn-record');
    btn.disabled = true;
    setRecordState('converting', '파일 분석 중...');
    let ok = false;
    try {
      const draft = await decodeBlobToWavAndMetrics(file);
      showDraft(draft);
      ok = true;
    } catch (err) {
      alert(err.message || '음성 파일을 읽을 수 없습니다.');
    } finally {
      btn.disabled = false;
      if (ok) setRecordState('done', '파일 준비 완료');
      else setRecordState('idle', '녹음 시작');
    }
  });

  // Save draft WAV locally (Web Share API for iOS standalone PWA + anchor fallback)
  $('btn-download-wav').addEventListener('click', async () => {
    if (!state.draft?.wavBlob) return;
    const filename = `pa-recording-${Date.now()}.wav`;
    const file = new File([state.draft.wavBlob], filename, { type: 'audio/wav' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'PA Recording' });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
      }
    }
    const a = document.createElement('a');
    a.href = state.draft.playbackUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  });

  // Submit evaluation
  $('btn-submit-eval').addEventListener('click', async () => {
    if (!state.draft || !state.activeScript) return;
    const btn = $('btn-submit-eval');
    const errEl = $('draft-error');
    errEl.textContent = '';
    if (state.draft.wavBytes.byteLength > 6 * 1024 * 1024) {
      errEl.textContent = `WAV 파일이 6MB를 초과했습니다. ${MAX_RECORD_SEC / 60}분 이내로 녹음해 주세요.`;
      return;
    }
    btn.disabled = true;
    btn.textContent = '업로드 중...';
    try {
      const fd = new FormData();
      fd.set('script_id', state.activeScript.id);
      fd.set('mode', state.mode);
      fd.set('client_metrics', JSON.stringify(state.draft.metrics));
      fd.set('audio', new File([state.draft.wavBlob], 'recording.wav', { type: 'audio/wav' }));
      const res = await api.evaluateAudio(fd);
      // Clear draft after successful save to prevent duplicate submissions
      $('draft-card').hidden = true;
      revokeDraftUrl();
      await loadAttemptsForActiveScript().catch(() => {});
      showAttemptResult(res.attempt);
      $('result-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
    } catch (err) {
      errEl.textContent = `${err.message} (녹음 파일은 그대로 남아 있으니 [WAV 저장] 또는 다시 시도하세요)`;
      btn.disabled = false;
      btn.textContent = '저장 및 평가 받기';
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
      errEl.textContent = '모델 음원 파일을 선택해 주세요.';
      return;
    }
    saveBtn.disabled = true;
    saveBtn.textContent = 'WAV 변환 · 업로드 중...';
    let decoded = null;
    try {
      decoded = await decodeBlobToWavAndMetrics(file);
      if (decoded.wavBytes.byteLength > 6 * 1024 * 1024) {
        throw new Error('변환된 WAV가 6MB를 초과합니다. 2분 30초 이하 음원을 올려주세요.');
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
      state.lang = $('add-lang').value;
      safeSet(PA_STORAGE_KEYS.lang, state.lang);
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

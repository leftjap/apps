import { analyzePcm, encodeMono16kWav } from './audio.js';

export const MAX_RECORD_SEC = 180; // 3분 (16kHz mono PCM16 WAV = 5.76MB < 6MB 서버 상한)
export const MAX_COMPRESSED_UPLOAD_BYTES = 8 * 1024 * 1024;
export const MAX_WAV_UPLOAD_BYTES = 25 * 1024 * 1024;

export function getAudioConstraints() {
  return {
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      channelCount: 1,
    },
  };
}

function isSafariUserAgent(ua) {
  const s = typeof ua === 'string' ? ua : (typeof navigator !== 'undefined' ? navigator.userAgent || '' : '');
  return /Safari/i.test(s) && !/Chrome|Chromium|CriOS|Edg|OPR|FxiOS/i.test(s);
}

export function pickRecorderMime(isTypeSupported, userAgent) {
  const fn =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m);
  const candidates = isSafariUserAgent(userAgent)
    ? ['audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/webm;codecs=opus', 'audio/webm']
    : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4'];
  for (const c of candidates) {
    try {
      if (fn(c)) return c;
    } catch {
      // ignore unsupported check errors
    }
  }
  return '';
}

function setIosAudioSession(type) {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession && 'type' in navigator.audioSession) {
      navigator.audioSession.type = type;
    }
  } catch {
    // ignore unsupported browsers
  }
}

function mixToMono(audioBuffer, maxSamples) {
  const channels = audioBuffer.numberOfChannels;
  const len = Math.min(audioBuffer.length, maxSamples || audioBuffer.length);
  if (channels === 1) return new Float32Array(audioBuffer.getChannelData(0).subarray(0, len));
  const out = new Float32Array(len);
  for (let c = 0; c < channels; c++) {
    const ch = audioBuffer.getChannelData(c);
    for (let i = 0; i < len; i++) out[i] += ch[i] / channels;
  }
  return out;
}

export async function decodeBlobToWavAndMetrics(blob) {
  if (!blob || blob.size === 0) {
    throw new Error('오디오 파일이 비어 있습니다.');
  }
  const isWav = /wav/i.test(blob.type || '') || /\.wav$/i.test(blob.name || '');
  const sizeCap = isWav ? MAX_WAV_UPLOAD_BYTES : MAX_COMPRESSED_UPLOAD_BYTES;
  if (blob.size > sizeCap) {
    const mb = Math.round(sizeCap / (1024 * 1024));
    throw new Error(`파일 크기가 너무 큽니다(${mb}MB 초과). ${MAX_RECORD_SEC / 60}분 이내 녹음 파일을 올려주세요.`);
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) throw new Error('이 브라우저는 Web Audio API를 지원하지 않습니다.');
  const ctx = new Ctx();
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    const truncated = decoded.duration > MAX_RECORD_SEC;
    const effectiveDur = Math.min(decoded.duration, MAX_RECORD_SEC);
    const maxInputSamples = Math.min(decoded.length, Math.ceil(effectiveDur * decoded.sampleRate));

    let wavBytes;
    let metrics;
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    let resampled16k = null;

    if (decoded.sampleRate === 16000) {
      resampled16k = mixToMono(decoded, maxInputSamples);
    } else if (OfflineCtx) {
      try {
        const targetLen = Math.max(1, Math.ceil(effectiveDur * 16000));
        const offline = new OfflineCtx(1, targetLen, 16000);
        const src = offline.createBufferSource();
        src.buffer = decoded;
        src.connect(offline.destination);
        src.start(0, 0, effectiveDur);
        const rendered = await offline.startRendering();
        resampled16k = new Float32Array(rendered.getChannelData(0));
      } catch {
        resampled16k = null;
      }
    }

    if (resampled16k) {
      metrics = analyzePcm(resampled16k, 16000);
      wavBytes = encodeMono16kWav(resampled16k, 16000);
    } else {
      const mono = mixToMono(decoded, maxInputSamples);
      metrics = analyzePcm(mono, decoded.sampleRate);
      wavBytes = encodeMono16kWav(mono, decoded.sampleRate);
    }

    const wavBlob = new Blob([wavBytes], { type: 'audio/wav' });
    const playbackUrl = URL.createObjectURL(wavBlob);
    return { wavBytes, wavBlob, playbackUrl, metrics, truncated };
  } finally {
    await ctx.close().catch(() => {});
  }
}

export function createVoiceRecorder() {
  let mediaRecorder = null;
  let stream = null;
  let chunks = [];
  let audioCtx = null;
  let rafId = 0;
  let timerId = 0;
  let wakeLock = null;
  let startedAt = 0;
  let stoppingManually = false;
  let recordedMime = 'audio/mp4';

  async function releaseResources() {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = 0;
    }
    if (timerId) {
      clearInterval(timerId);
      timerId = 0;
    }
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      stream = null;
    }
    if (audioCtx) {
      const c = audioCtx;
      audioCtx = null;
      await c.close().catch(() => {});
    }
    if (wakeLock) {
      const wl = wakeLock;
      wakeLock = null;
      await wl.release().catch(() => {});
    }
    setIosAudioSession('playback');
  }

  return {
    isRecording() {
      return mediaRecorder !== null;
    },
    async start({ onLevel, onTick, onInterrupting, onInterrupted } = {}) {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('이 브라우저에서는 마이크 녹음을 지원하지 않습니다. 음성 파일 올리기를 이용해 주세요.');
      }
      await releaseResources();
      mediaRecorder = null;
      chunks = [];
      stoppingManually = false;

      try {
        setIosAudioSession('play-and-record');
        stream = await navigator.mediaDevices.getUserMedia(getAudioConstraints());
        if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function') {
          wakeLock = await navigator.wakeLock.request('screen').catch(() => null);
        }
        const mimeType = pickRecorderMime();
        recordedMime = mimeType || 'audio/mp4';
        mediaRecorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
        let unexpectedReason = '';
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const handleUnexpectedStop = async () => {
          if (stoppingManually || !mediaRecorder) return;
          stoppingManually = true;
          const elapsedMs = startedAt ? Date.now() - startedAt : 0;
          if (typeof onInterrupting === 'function') onInterrupting();
          const savedChunks = chunks.slice();
          const type = mediaRecorder?.mimeType || recordedMime;
          mediaRecorder = null;
          chunks = [];
          await releaseResources();
          if (typeof onInterrupted === 'function') {
            if (savedChunks.length > 0) {
              try {
                const draft = await decodeBlobToWavAndMetrics(new Blob(savedChunks, { type }));
                onInterrupted({ draft });
              } catch (err) {
                onInterrupted({ error: err instanceof Error ? err.message : '녹음이 중단되었습니다.' });
              }
            } else if (unexpectedReason === 'recorder_error') {
              onInterrupted({ error: '녹음 코덱 오류가 발생했습니다. 페이지를 새로고침하거나 Chrome·Safari에서 다시 시도해 주세요.' });
            } else if (elapsedMs < 1500) {
              onInterrupted({ error: '마이크 연결이 시작 직후 끊어졌습니다. 내장 브라우저에서는 마이크가 제한될 수 있으니 Safari나 Chrome에서 열어 시도해 주세요.' });
            } else {
              onInterrupted({ error: '외부 요인(전화·화면 잠금·오디오 기기 전환 등)으로 녹음이 중단되었습니다.' });
            }
          }
        };

        mediaRecorder.onerror = () => {
          unexpectedReason = 'recorder_error';
          if (!stoppingManually) handleUnexpectedStop();
        };
        mediaRecorder.onstop = () => {
          if (!stoppingManually) handleUnexpectedStop();
        };
        for (const track of stream.getTracks()) {
          track.onended = () => {
            if (!stoppingManually && mediaRecorder) {
              if (!unexpectedReason) unexpectedReason = 'track_ended';
              if (mediaRecorder.state === 'recording') {
                try { mediaRecorder.stop(); } catch { handleUnexpectedStop(); }
              } else {
                handleUnexpectedStop();
              }
            }
          };
        }

        const Ctx = window.AudioContext || window.webkitAudioContext;
        if (Ctx) {
          audioCtx = new Ctx();
          if (audioCtx.state === 'suspended') {
            await audioCtx.resume().catch(() => {});
          }
          const src = audioCtx.createMediaStreamSource(stream);
          const analyser = audioCtx.createAnalyser();
          analyser.fftSize = 512;
          src.connect(analyser);
          const buf = new Uint8Array(analyser.fftSize);
          const loop = () => {
            if (!audioCtx) return;
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.min(1, Math.sqrt(sum / buf.length) * 4);
            if (typeof onLevel === 'function') onLevel(rms);
            rafId = requestAnimationFrame(loop);
          };
          rafId = requestAnimationFrame(loop);
        }

        startedAt = Date.now();
        timerId = setInterval(() => {
          if (typeof onTick === 'function') onTick((Date.now() - startedAt) / 1000);
        }, 200);

        if (/webm/i.test(recordedMime)) {
          mediaRecorder.start(1000);
        } else {
          mediaRecorder.start();
        }
      } catch (err) {
        mediaRecorder = null;
        chunks = [];
        await releaseResources();
        throw err;
      }
    },
    async stop() {
      if (!mediaRecorder) {
        await releaseResources();
        throw new Error('진행 중인 녹음이 없습니다.');
      }
      stoppingManually = true;
      const rec = mediaRecorder;
      mediaRecorder = null;
      const mime = rec.mimeType || recordedMime;

      let blob;
      try {
        if (rec.state === 'inactive') {
          blob = new Blob(chunks, { type: mime });
        } else {
          blob = await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => {
              resolve(new Blob(chunks, { type: mime }));
            }, 5000);
            rec.onstop = () => {
              clearTimeout(timeout);
              resolve(new Blob(chunks, { type: mime }));
            };
            rec.onerror = (ev) => {
              clearTimeout(timeout);
              reject(ev.error || new Error('녹음 중 오류가 발생했습니다.'));
            };
            try {
              rec.stop();
            } catch (err) {
              clearTimeout(timeout);
              reject(err);
            }
          });
        }
      } finally {
        chunks = [];
        await releaseResources();
      }
      if (!blob || blob.size === 0) {
        throw new Error('녹음된 소리가 비어 있습니다. 다시 시도해 주세요.');
      }
      return await decodeBlobToWavAndMetrics(blob);
    },
    async cancel() {
      stoppingManually = true;
      if (mediaRecorder && mediaRecorder.state === 'recording') {
        try {
          mediaRecorder.onstop = null;
          mediaRecorder.stop();
        } catch {
          // ignore
        }
      }
      mediaRecorder = null;
      chunks = [];
      await releaseResources();
    },
  };
}

import { analyzePcm, encodeMono16kWav } from './audio.js';

export const MAX_UPLOAD_RAW_BYTES = 25 * 1024 * 1024;
export const MAX_DECODE_DURATION_SEC = 200;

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

export function pickRecorderMime(isTypeSupported) {
  const fn =
    typeof isTypeSupported === 'function'
      ? isTypeSupported
      : (m) => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m);
  const candidates = [
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/webm;codecs=opus',
    'audio/webm',
  ];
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

function mixToMono(audioBuffer) {
  const channels = audioBuffer.numberOfChannels;
  const len = audioBuffer.length;
  if (channels === 1) return new Float32Array(audioBuffer.getChannelData(0));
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
  if (blob.size > MAX_UPLOAD_RAW_BYTES) {
    throw new Error('파일 크기가 너무 큽니다(25MB 초과). 3분 이내 녹음 파일을 올려주세요.');
  }
  const Ctx = window.AudioContext || window.webkitAudioContext;
  if (!Ctx) throw new Error('이 브라우저는 Web Audio API를 지원하지 않습니다.');
  const ctx = new Ctx();
  try {
    const arr = await blob.arrayBuffer();
    const decoded = await ctx.decodeAudioData(arr.slice(0));
    if (decoded.duration > MAX_DECODE_DURATION_SEC) {
      throw new Error(`음성 길이가 너무 깁니다(${Math.round(decoded.duration)}초). 3분 이내로 녹음해 주세요.`);
    }

    let wavBytes;
    let metrics;
    const OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    let resampled16k = null;

    if (decoded.sampleRate === 16000) {
      resampled16k = mixToMono(decoded);
    } else if (OfflineCtx) {
      try {
        const targetLen = Math.max(1, Math.ceil(decoded.duration * 16000));
        const offline = new OfflineCtx(1, targetLen, 16000);
        const src = offline.createBufferSource();
        src.buffer = decoded;
        src.connect(offline.destination);
        src.start(0);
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
      const mono = mixToMono(decoded);
      metrics = analyzePcm(mono, decoded.sampleRate);
      wavBytes = encodeMono16kWav(mono, decoded.sampleRate);
    }

    const wavBlob = new Blob([wavBytes], { type: 'audio/wav' });
    const playbackUrl = URL.createObjectURL(wavBlob);
    return { wavBytes, wavBlob, playbackUrl, metrics };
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
    async start({ onLevel, onTick, onInterrupted } = {}) {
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
        mediaRecorder.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) chunks.push(ev.data);
        };

        const handleUnexpectedStop = async () => {
          if (stoppingManually || !mediaRecorder) return;
          stoppingManually = true;
          const savedChunks = chunks.slice();
          const type = mediaRecorder?.mimeType || recordedMime;
          mediaRecorder = null;
          await releaseResources();
          if (typeof onInterrupted === 'function') {
            if (savedChunks.length > 0) {
              try {
                const draft = await decodeBlobToWavAndMetrics(new Blob(savedChunks, { type }));
                onInterrupted({ draft });
              } catch (err) {
                onInterrupted({ error: err instanceof Error ? err.message : '녹음이 중단되었습니다.' });
              }
            } else {
              onInterrupted({ error: '외부 요인(전화·화면 잠금 등)으로 녹음이 중단되었습니다.' });
            }
          }
        };

        mediaRecorder.onstop = () => {
          if (!stoppingManually) handleUnexpectedStop();
        };
        for (const track of stream.getTracks()) {
          track.onended = () => {
            if (!stoppingManually && mediaRecorder) {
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

        mediaRecorder.start();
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
      chunks = [];
      await releaseResources();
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

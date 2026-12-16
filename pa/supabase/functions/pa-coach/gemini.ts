import { encodeBase64 } from 'jsr:@std/encoding@1/base64';

export const MAX_SINGLE_AUDIO_BYTES = 6 * 1024 * 1024;
export const MAX_COMBINED_AUDIO_BYTES = 12 * 1024 * 1024;
export const TOTAL_EVAL_DEADLINE_MS = 135_000;
const MIN_RETRY_REMAINING_MS = 25_000;

export class NonRetryableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NonRetryableError';
  }
}

export class GeminiFileUriError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GeminiFileUriError';
  }
}

export async function hashApiKeyShort(apiKey: string): Promise<string> {
  const bytes = new TextEncoder().encode(apiKey);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest).slice(0, 6))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function uploadGeminiFile(
  params: {
    apiKey: string;
    bytes: Uint8Array;
    mimeType?: string;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ uri: string; expiresAt: number; state: string }> {
  const mimeType = params.mimeType || 'audio/wav';
  const url = 'https://generativelanguage.googleapis.com/upload/v1beta/files?uploadType=media';
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const bodyBytes = new Uint8Array(
      params.bytes.buffer.slice(params.bytes.byteOffset, params.bytes.byteOffset + params.bytes.byteLength) as ArrayBuffer,
    );
    const res = await fetchFn(url, {
      method: 'POST',
      headers: {
        'x-goog-api-key': params.apiKey,
        'Content-Type': mimeType,
        'X-Goog-Upload-Protocol': 'raw',
      },
      body: bodyBytes,
      signal: controller.signal,
    });
    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      throw new Error(`Gemini Files upload HTTP ${res.status}: ${txt.slice(0, 200)}`);
    }
    const data = await res.json();
    const fileObj = data?.file ?? data;
    const uri = String(fileObj?.uri ?? '').trim();
    if (!uri) throw new Error('Gemini Files upload returned no uri');
    const parsedExp = fileObj?.expirationTime ? Date.parse(String(fileObj.expirationTime)) : NaN;
    const expiresAt = Number.isFinite(parsedExp) ? parsedExp : Date.now() + 47 * 3600_000;
    const state = String(fileObj?.state ?? 'ACTIVE').toUpperCase();
    return { uri, expiresAt, state };
  } finally {
    clearTimeout(timer);
  }
}

export interface RubricCriterion {
  key: string;
  label: string;
  max_score: number;
  scores: number[];
  grades: Record<string, { score: number; desc: string }>;
}

export interface RubricSpec {
  lang: 'en' | 'ko';
  target_score: number;
  rules_note: string;
  criteria: RubricCriterion[];
}

export interface RubricItemResult {
  key: string;
  label: string;
  grade: 'S' | 'A' | 'B' | 'C' | 'D' | 'F';
  score: number;
  max_score: number;
  similarity_pct: number;
  summary: string;
}

export interface SpeechGate {
  ok: boolean;
  reason?: 'no_speech' | 'too_short';
  peakDbfs: number;
  activeSec: number;
  medianActiveDbfs: number;
  lowVolume: boolean;
}

export interface MisreadItem {
  segment_index: number | null;
  expected: string;
  heard: string;
  kind: 'sub' | 'omit' | 'insert' | 'repeat' | 'note';
}

export interface TranscriptAlignmentResult {
  heardWords: string[];
  spokenIndices: number[];
  skippedIndices: number[];
  matchCount: number;
  nearCount: number;
  spanWords: number;
  insertCount: number;
  acc: number;
  scriptMatch: number;
  verdict: 'ok' | 'script_mismatch' | 'no_speech';
  misreadItems: MisreadItem[];
}

export interface SegmentItem {
  index: number;
  text: string;
  start_sec: number;
  end_sec: number;
}

export interface SanitizedPhraseIssue {
  segment_index: number;
  phrase: string;
  category: string;
  severity: 'high' | 'medium' | 'low';
  issue: string;
  tip: string;
  user_start_sec: number;
  user_end_sec: number;
}

export interface SanitizedSentenceAlignment {
  segment_index: number;
  spoken: boolean;
  skipped?: boolean;
  quality: 'good' | 'improve' | 'missed';
  user_start_sec: number;
  user_end_sec: number;
}

export interface SanitizedPriority {
  segment_index: number | null;
  text: string;
}

export function isValidWavHeader(bytes: Uint8Array): boolean {
  if (bytes.byteLength < 44) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const wave = bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;
  if (!riff || !wave) return false;
  // Walk chunks to verify PCM fmt (audioFormat === 1)
  let off = 12;
  while (off + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ' && off + 8 + 16 <= bytes.byteLength) {
      const audioFormat = view.getUint16(off + 8, true);
      const channels = view.getUint16(off + 10, true);
      const sampleRate = view.getUint32(off + 12, true);
      return audioFormat === 1 && channels >= 1 && channels <= 2 && sampleRate >= 8000 && sampleRate <= 48000;
    }
    off += 8 + size + (size % 2);
  }
  return false;
}

export function getWavDurationSec(bytes: Uint8Array): number {
  if (bytes.byteLength < 44) return 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let byteRate = 0;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ' && off + 8 + 16 <= bytes.byteLength) {
      byteRate = view.getUint32(off + 16, true);
    } else if (id === 'data') {
      dataSize = Math.min(size, bytes.byteLength - (off + 8));
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (byteRate <= 0 || dataSize <= 0) return 0;
  return Number((dataSize / byteRate).toFixed(2));
}

export function analyzeSpeechPresence(bytes: Uint8Array): SpeechGate {
  const failOpen: SpeechGate = { ok: true, peakDbfs: 0, activeSec: 1, medianActiveDbfs: -20, lowVolume: false };
  if (bytes.byteLength < 44) return { ok: false, reason: 'no_speech', peakDbfs: -120, activeSec: 0, medianActiveDbfs: -120, lowVolume: true };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataOffset = -1;
  let dataSize = 0;
  let off = 12;
  while (off + 8 <= bytes.byteLength) {
    const id = String.fromCharCode(bytes[off], bytes[off + 1], bytes[off + 2], bytes[off + 3]);
    const size = view.getUint32(off + 4, true);
    if (id === 'fmt ' && off + 8 + 16 <= bytes.byteLength) {
      audioFormat = view.getUint16(off + 8, true);
      channels = view.getUint16(off + 10, true);
      sampleRate = view.getUint32(off + 12, true);
      bitsPerSample = view.getUint16(off + 22, true);
    } else if (id === 'data') {
      dataOffset = off + 8;
      dataSize = Math.min(size, bytes.byteLength - dataOffset);
      break;
    }
    off += 8 + size + (size % 2);
  }
  if (audioFormat !== 1 || bitsPerSample !== 16 || channels < 1 || channels > 2 || sampleRate < 8000 || sampleRate > 48000 || dataOffset < 0) {
    console.warn('analyzeSpeechPresence: non-PCM16 WAV skipped gate', { audioFormat, bitsPerSample, channels, sampleRate });
    return failOpen;
  }
  const bytesPerSampleFrame = 2 * channels;
  const totalSamples = Math.floor(dataSize / bytesPerSampleFrame);
  if (totalSamples <= 0) {
    return { ok: false, reason: 'no_speech', peakDbfs: -120, activeSec: 0, medianActiveDbfs: -120, lowVolume: true };
  }
  const frameSamples = Math.max(80, Math.round(sampleRate * 0.02)); // 20ms
  const dbs: number[] = [];
  let peakAbs = 0;
  for (let start = 0; start + frameSamples <= totalSamples; start += frameSamples) {
    let sumSq = 0;
    for (let j = 0; j < frameSamples; j++) {
      const bytePos = dataOffset + (start + j) * bytesPerSampleFrame;
      let val = view.getInt16(bytePos, true);
      if (channels === 2) {
        val = (val + view.getInt16(bytePos + 2, true)) * 0.5;
      }
      const absV = Math.abs(val);
      if (absV > peakAbs) peakAbs = absV;
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / frameSamples) / 32768;
    dbs.push(rms > 0 ? 20 * Math.log10(rms) : -120);
  }
  if (!dbs.length) {
    return { ok: false, reason: 'no_speech', peakDbfs: -120, activeSec: 0, medianActiveDbfs: -120, lowVolume: true };
  }
  const sorted = [...dbs].sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)] ?? -120;
  // Cap threshold at -30 dBFS so continuous speech with zero silent margin is never rejected
  const thr = Math.min(-30, Math.max(-50, noiseFloor + 10));
  const active = dbs.filter((d) => d > thr).sort((a, b) => a - b);
  const activeSec = Number((active.length * 0.02).toFixed(2));
  const peakDbfs = Number((peakAbs > 0 ? 20 * Math.log10(peakAbs / 32768) : -120).toFixed(1));
  const medianActiveDbfs = Number((active.length ? active[active.length >> 1] : -120).toFixed(1));
  const lowVolume = medianActiveDbfs < -35;
  if (peakDbfs < -45 || activeSec < 0.35) {
    return { ok: false, reason: 'no_speech', peakDbfs, activeSec, medianActiveDbfs, lowVolume };
  }
  if (activeSec < 0.55) {
    return { ok: false, reason: 'too_short', peakDbfs, activeSec, medianActiveDbfs, lowVolume };
  }
  return { ok: true, peakDbfs, activeSec, medianActiveDbfs, lowVolume };
}

const CONTRACTION_MAP: Record<string, string[]> = {
  "it's": ['it', 'is'],
  "we're": ['we', 'are'],
  "you're": ['you', 'are'],
  "they're": ['they', 'are'],
  "that's": ['that', 'is'],
  "there's": ['there', 'is'],
  "what's": ['what', 'is'],
  "let's": ['let', 'us'],
  "i'm": ['i', 'am'],
  "i'll": ['i', 'will'],
  "we'll": ['we', 'will'],
  "you'll": ['you', 'will'],
  "don't": ['do', 'not'],
  "doesn't": ['does', 'not'],
  "didn't": ['did', 'not'],
  "can't": ['cannot'],
  "won't": ['will', 'not'],
  "wouldn't": ['would', 'not'],
  "shouldn't": ['should', 'not'],
  "isn't": ['is', 'not'],
  "aren't": ['are', 'not'],
  "haven't": ['have', 'not'],
  "hasn't": ['has', 'not'],
  "you've": ['you', 'have'],
  "we've": ['we', 'have'],
  "they've": ['they', 'have'],
  "he's": ['he', 'is'],
  "she's": ['she', 'is'],
};

interface NormToken {
  w: string;
  raw: string;
  seg: number;
}

export function tokenizeForAlign(text: string, segIdx = 0): NormToken[] {
  const cleaned = stripMarkup(text)
    .replace(/[’‘`]/g, "'")
    .replace(/[-–—/]/g, ' ')
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .trim();
  if (!cleaned) return [];
  const out: NormToken[] = [];
  for (const rawTok of cleaned.split(/\s+/)) {
    const trimmed = rawTok.replace(/^'+|'+$/g, '');
    if (!trimmed) continue;
    const low = trimmed.toLowerCase();
    const exp = CONTRACTION_MAP[low];
    if (exp) {
      for (let k = 0; k < exp.length; k++) {
        out.push({ w: exp[k], raw: k === 0 ? trimmed : '', seg: segIdx });
      }
    } else {
      const w = low.replace(/'/g, '');
      if (w) out.push({ w, raw: trimmed, seg: segIdx });
    }
  }
  return out;
}

function levenshteinDist(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Uint16Array(n + 1);
  const curr = new Uint16Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    prev.set(curr);
  }
  return prev[n];
}

function isNearWord(a: string, b: string): boolean {
  if (a === b) return true;
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen < 4 || maxLen === 0) return false;
  const sim = 1 - levenshteinDist(a, b) / maxLen;
  return sim >= 0.72;
}

export const JUNK_MISREAD_RE = /미녹음|녹음\s*(안|하지)|이후|이전|not\s+recorded|unspoken|segment\s*\d+|#\d+|대본\s*불일치|임의\s*발화|스크립트\s*미이행|다른\s*대본/i;

export function alignTranscriptToScript(
  segments: SegmentItem[],
  heardTranscript: string,
  lang: 'en' | 'ko',
  heardLang: string = 'en',
  speechPresent = true,
): TranscriptAlignmentResult {
  const heardTokens = tokenizeForAlign(heardTranscript, 0);
  const heardWords = heardTokens.map((t) => t.w);

  if (!speechPresent || heardWords.length === 0) {
    return {
      heardWords: [],
      spokenIndices: [],
      skippedIndices: [],
      matchCount: 0,
      nearCount: 0,
      spanWords: 0,
      insertCount: 0,
      acc: 0,
      scriptMatch: 0,
      verdict: 'no_speech',
      misreadItems: [],
    };
  }

  const scriptTokens: NormToken[] = [];
  const segWordRanges = new Map<number, { start: number; end: number; total: number }>();
  for (const seg of segments) {
    const start = scriptTokens.length;
    const toks = tokenizeForAlign(seg.text, seg.index);
    for (const t of toks) scriptTokens.push(t);
    segWordRanges.set(seg.index, { start, end: scriptTokens.length, total: toks.length });
  }

  const N = scriptTokens.length;
  const M = heardTokens.length;
  if (N === 0) {
    return {
      heardWords,
      spokenIndices: [],
      skippedIndices: [],
      matchCount: 0,
      nearCount: 0,
      spanWords: 0,
      insertCount: 0,
      acc: 1,
      scriptMatch: 1,
      verdict: 'ok',
      misreadItems: [],
    };
  }

  // Semi-global DP: small leading-skip cost (0.08/word) prevents false jumps to distant short segments (e.g. #12 "Thank you."),
  // free trailing skip supports partial recordings from the start, sub=0.98 prefers substitution over ins+del at sentence tail.
  const W = M + 1;
  const D = new Float64Array((N + 1) * W);
  const P = new Uint8Array((N + 1) * W); // 1=diag(match/near/sub), 2=up(del), 3=left(ins)
  for (let i = 0; i <= N; i++) {
    D[i * W] = i * 0.08;
    P[i * W] = 0;
  }
  for (let j = 1; j <= M; j++) {
    D[j] = j * 1.0;
    P[j] = 3;
  }
  for (let i = 1; i <= N; i++) {
    const sw = scriptTokens[i - 1].w;
    const row = i * W;
    const prevRow = (i - 1) * W;
    for (let j = 1; j <= M; j++) {
      const hw = heardTokens[j - 1].w;
      const diagCost = sw === hw ? 0 : isNearWord(sw, hw) ? 0.25 : 1.35;
      const cDiag = D[prevRow + j - 1] + diagCost;
      const cDel = D[prevRow + j] + 0.85;
      const cIns = D[row + j - 1] + 1.0;
      if (cDiag <= cDel && cDiag <= cIns) {
        D[row + j] = cDiag;
        P[row + j] = 1;
      } else if (cDel <= cIns) {
        D[row + j] = cDel;
        P[row + j] = 2;
      } else {
        D[row + j] = cIns;
        P[row + j] = 3;
      }
    }
  }

  let bestI = 0;
  let bestCost = Infinity;
  for (let i = 0; i <= N; i++) {
    const c = D[i * W + M];
    if (c < bestCost - 1e-6) {
      bestCost = c;
      bestI = i;
    }
  }

  interface AlignOp {
    type: 'match' | 'near' | 'sub' | 'del' | 'ins';
    sTok?: NormToken;
    hTok?: NormToken;
    sIdx: number;
  }
  const ops: AlignOp[] = [];
  let ci = bestI;
  let cj = M;
  while (cj > 0) {
    const dir = P[ci * W + cj];
    if (dir === 1 && ci > 0) {
      const sTok = scriptTokens[ci - 1];
      const hTok = heardTokens[cj - 1];
      const type = sTok.w === hTok.w ? 'match' : isNearWord(sTok.w, hTok.w) ? 'near' : 'sub';
      ops.push({ type, sTok, hTok, sIdx: ci - 1 });
      ci--;
      cj--;
    } else if (dir === 2 && ci > 0) {
      ops.push({ type: 'del', sTok: scriptTokens[ci - 1], sIdx: ci - 1 });
      ci--;
    } else {
      ops.push({ type: 'ins', hTok: heardTokens[cj - 1], sIdx: Math.max(0, ci - 1) });
      cj--;
    }
  }
  ops.reverse();

  let matchCount = 0;
  let nearCount = 0;
  let insertCount = 0;
  const segHitCount = new Map<number, number>();
  const segNonDelCount = new Map<number, number>();
  let firstMatchedIdx = -1;
  let lastMatchedIdx = -1;

  for (const op of ops) {
    if (op.type === 'match') {
      matchCount++;
      if (op.sTok) {
        segHitCount.set(op.sTok.seg, (segHitCount.get(op.sTok.seg) ?? 0) + 1);
        segNonDelCount.set(op.sTok.seg, (segNonDelCount.get(op.sTok.seg) ?? 0) + 1);
      }
      if (firstMatchedIdx < 0) firstMatchedIdx = op.sIdx;
      lastMatchedIdx = op.sIdx;
    } else if (op.type === 'near') {
      nearCount++;
      if (op.sTok) {
        segHitCount.set(op.sTok.seg, (segHitCount.get(op.sTok.seg) ?? 0) + 1);
        segNonDelCount.set(op.sTok.seg, (segNonDelCount.get(op.sTok.seg) ?? 0) + 1);
      }
      if (firstMatchedIdx < 0) firstMatchedIdx = op.sIdx;
      lastMatchedIdx = op.sIdx;
    } else if (op.type === 'sub') {
      if (op.sTok) {
        segNonDelCount.set(op.sTok.seg, (segNonDelCount.get(op.sTok.seg) ?? 0) + 1);
      }
      if (firstMatchedIdx >= 0) lastMatchedIdx = op.sIdx;
    } else if (op.type === 'ins') {
      insertCount++;
    }
  }

  const goodHits = matchCount + nearCount;
  const scriptMatch = Number((goodHits / Math.max(1, M)).toFixed(4));
  const isWrongLang = heardLang === 'ko' && lang === 'en' && scriptMatch < 0.5;
  const isMismatch =
    isWrongLang ||
    (M >= 4 && scriptMatch < 0.35) ||
    (M > 0 && goodHits < 2 && !(M <= 2 && goodHits === M));

  if (isMismatch) {
    return {
      heardWords,
      spokenIndices: [],
      skippedIndices: [],
      matchCount,
      nearCount,
      spanWords: 0,
      insertCount,
      acc: 0,
      scriptMatch,
      verdict: 'script_mismatch',
      misreadItems: [],
    };
  }

  // Determine spoken segments: a segment is spoken if >= 40% of its words were matched/near/subbed AND at least 1 word matched/near (or >=50% non-del)
  const spokenSet = new Set<number>();
  for (const seg of segments) {
    const rng = segWordRanges.get(seg.index);
    if (!rng || rng.total === 0) continue;
    const hits = segHitCount.get(seg.index) ?? 0;
    const nonDel = segNonDelCount.get(seg.index) ?? 0;
    const minHits = rng.total <= 2 ? 1 : Math.max(2, Math.ceil(rng.total * 0.3));
    if (hits >= minHits || (hits >= 1 && nonDel / rng.total >= 0.5)) {
      spokenSet.add(seg.index);
    }
  }
  const spokenIndices = Array.from(spokenSet).sort((a, b) => a - b);
  const minSeg = spokenIndices.length ? spokenIndices[0] : -1;
  const maxSeg = spokenIndices.length ? spokenIndices[spokenIndices.length - 1] : -1;
  const skippedIndices: number[] = [];
  if (minSeg >= 0 && maxSeg > minSeg) {
    for (const seg of segments) {
      if (seg.index > minSeg && seg.index < maxSeg && !spokenSet.has(seg.index)) {
        skippedIndices.push(seg.index);
      }
    }
  }

  // Include tail words of the last spoken segment if user cut off early or replaced end of sentence
  const lastSegRng = maxSeg >= 0 ? segWordRanges.get(maxSeg) : undefined;
  const firstSegRng = minSeg >= 0 ? segWordRanges.get(minSeg) : undefined;
  // Re-attach any trailing extra heard words that spilled onto an unspoken next segment as insertions on maxSeg
  const normalizedOps: AlignOp[] = ops.map((op) => {
    if (maxSeg >= 0 && op.type === 'sub' && op.sTok && !spokenSet.has(op.sTok.seg) && op.sTok.seg > maxSeg && op.hTok) {
      return { type: 'ins', hTok: op.hTok, sIdx: (lastSegRng?.end ?? 1) - 1 };
    }
    return op;
  });
  const effectiveInsertCount = normalizedOps.filter((op) => op.type === 'ins').length;

  const tailOps: AlignOp[] = [...normalizedOps];
  if (lastSegRng && bestI < lastSegRng.end && spokenSet.has(maxSeg)) {
    for (let k = bestI; k < lastSegRng.end; k++) {
      tailOps.push({ type: 'del', sTok: scriptTokens[k], sIdx: k });
    }
  }
  // Include omitted leading words of the first spoken segment if user skipped its opening words
  if (firstSegRng && ci > firstSegRng.start && spokenSet.has(minSeg)) {
    const leadDels: AlignOp[] = [];
    for (let k = firstSegRng.start; k < ci; k++) {
      leadDels.push({ type: 'del', sTok: scriptTokens[k], sIdx: k });
    }
    tailOps.unshift(...leadDels);
  }

  const effectiveStart = firstSegRng ? firstSegRng.start : Math.max(0, firstMatchedIdx);
  const effectiveEnd = lastSegRng ? lastSegRng.end : Math.max(effectiveStart, lastMatchedIdx + 1);
  const spanWords = Math.max(1, effectiveEnd - effectiveStart);
  const acc = Number(Math.max(0, Math.min(1, goodHits / Math.max(spanWords + effectiveInsertCount, M))).toFixed(4));

  // Group consecutive non-match ops into crisp MisreadItems
  const misreadItems: MisreadItem[] = [];
  let bufExp: string[] = [];
  let bufHeard: string[] = [];
  let bufSeg: number | null = null;
  let lastMatchedWord = '';

  const flushBuf = () => {
    const expStr = bufExp.filter(Boolean).join(' ').trim();
    const heardStr = bufHeard.filter(Boolean).join(' ').trim();
    if (expStr || heardStr) {
      let kind: MisreadItem['kind'] = 'sub';
      if (expStr && heardStr) kind = 'sub';
      else if (expStr) kind = 'omit';
      else if (heardStr.toLowerCase() === lastMatchedWord) kind = 'repeat';
      else kind = 'insert';
      misreadItems.push({ segment_index: bufSeg, expected: expStr, heard: heardStr, kind });
    }
    bufExp = [];
    bufHeard = [];
    bufSeg = null;
  };

  for (const op of tailOps) {
    if (op.type === 'match' || op.type === 'near') {
      flushBuf();
      lastMatchedWord = op.sTok?.w ?? '';
      continue;
    }
    const opSeg: number | null = op.sTok ? op.sTok.seg : (scriptTokens[Math.min(N - 1, op.sIdx)]?.seg ?? bufSeg);
    if (bufSeg !== null && opSeg !== null && opSeg !== bufSeg) {
      flushBuf();
    }
    if (bufSeg === null) bufSeg = opSeg ?? null;
    if (op.sTok && op.sTok.raw) bufExp.push(op.sTok.raw);
    if (op.hTok && op.hTok.raw) bufHeard.push(op.hTok.raw);
  }
  flushBuf();

  // Only keep misreads belonging to spoken segments (or skipped inside range)
  const filteredMisreads = misreadItems
    .filter((m) => m.segment_index === null || spokenSet.has(m.segment_index))
    .slice(0, 8);

  return {
    heardWords,
    spokenIndices,
    skippedIndices,
    matchCount,
    nearCount,
    spanWords,
    insertCount,
    acc,
    scriptMatch,
    verdict: 'ok',
    misreadItems: filteredMisreads,
  };
}

export function formatMisreadText(m: MisreadItem): string {
  if (m.kind === 'sub' && m.expected && m.heard) return `${m.expected} → ${m.heard}`;
  if (m.kind === 'omit' && m.expected) return `${m.expected} 누락`;
  if (m.kind === 'insert' && m.heard) return `+${m.heard} 추가`;
  if (m.kind === 'repeat' && m.heard) return `${m.heard} 반복`;
  return m.heard || m.expected;
}

export function validateAudioSizes(
  modelBytes: number,
  userBytes: number,
): { ok: true } | { ok: false; error: string } {
  if (userBytes <= 0 || modelBytes <= 0) {
    return { ok: false, error: '오디오 파일이 비어 있습니다.' };
  }
  if (userBytes > MAX_SINGLE_AUDIO_BYTES || modelBytes > MAX_SINGLE_AUDIO_BYTES) {
    return { ok: false, error: '오디오 파일 크기는 6MB를 넘을 수 없습니다.' };
  }
  if (modelBytes + userBytes > MAX_COMBINED_AUDIO_BYTES) {
    return { ok: false, error: '모델 음원과 녹음 파일 합산 크기가 12MB를 초과했습니다.' };
  }
  return { ok: true };
}

export function stripMarkup(text: string): string {
  return String(text ?? '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\s*\/\/?\s*/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

export function sanitizeSegments(raw: unknown): SegmentItem[] {
  if (!Array.isArray(raw)) return [];
  const out: SegmentItem[] = [];
  for (let i = 0; i < Math.min(raw.length, 200); i++) {
    const item = raw[i];
    if (!item || typeof item !== 'object') continue;
    const text = typeof (item as any).text === 'string' ? (item as any).text.trim().slice(0, 500) : '';
    const start = Number((item as any).start_sec);
    const end = Number((item as any).end_sec);
    if (!text || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) continue;
    out.push({
      index: out.length,
      text,
      start_sec: Number(start.toFixed(2)),
      end_sec: Number(end.toFixed(2)),
    });
  }
  return out;
}

export function sanitizePhraseIssues(
  raw: unknown,
  segmentCount: number,
  userDurationSec: number,
  allowedCategories: string[],
): SanitizedPhraseIssue[] {
  if (!Array.isArray(raw)) return [];
  const maxDur = Number.isFinite(userDurationSec) && userDurationSec > 0 ? userDurationSec + 2 : 600;
  const catSet = new Set(allowedCategories);
  const out: SanitizedPhraseIssue[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as any;
    const rawIdx = Number(r.segment_index);
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || (segmentCount > 0 && rawIdx >= segmentCount)) continue;
    const segIdx = rawIdx;
    const startRaw = Number(r.user_start_sec);
    const endRaw = Number(r.user_end_sec);
    const start = Number.isFinite(startRaw) ? Math.max(0, Math.min(maxDur, startRaw)) : 0;
    const end = Number.isFinite(endRaw) ? Math.max(start, Math.min(maxDur, endRaw)) : start;
    const sev = r.severity === 'high' || r.severity === 'medium' || r.severity === 'low' ? r.severity : 'medium';
    const cat = typeof r.category === 'string' && catSet.has(r.category) ? r.category : (allowedCategories[0] ?? 'pronunciation');
    out.push({
      segment_index: segIdx,
      phrase: String(r.phrase ?? '').slice(0, 240),
      category: cat,
      severity: sev,
      issue: String(r.issue ?? '').slice(0, 400),
      tip: String(r.tip ?? '').slice(0, 400),
      user_start_sec: Number(start.toFixed(2)),
      user_end_sec: Number(end.toFixed(2)),
    });
  }
  return out;
}

export function sanitizeSentenceAlignments(
  raw: unknown,
  segmentCount: number,
  userDurationSec: number,
): SanitizedSentenceAlignment[] {
  if (!Array.isArray(raw) || segmentCount <= 0) return [];
  const maxDur = Number.isFinite(userDurationSec) && userDurationSec > 0 ? userDurationSec + 1 : 600;
  const byIdx = new Map<number, SanitizedSentenceAlignment>();
  for (const item of raw.slice(0, 200)) {
    if (!item || typeof item !== 'object') continue;
    const r = item as any;
    const segIdx = Number(r.segment_index);
    if (!Number.isInteger(segIdx) || segIdx < 0 || segIdx >= segmentCount) continue;
    const spoken = r.spoken !== false;
    const startRaw = Number(r.user_start_sec);
    const endRaw = Number(r.user_end_sec);
    const start = spoken && Number.isFinite(startRaw) ? Math.max(0, Math.min(maxDur, startRaw)) : 0;
    const end = spoken && Number.isFinite(endRaw) ? Math.max(start, Math.min(maxDur, endRaw)) : start;
    const hasSpan = spoken && end > start + 0.05;
    const rawQuality = r.quality === 'good' || r.quality === 'improve' || r.quality === 'missed'
      ? r.quality
      : hasSpan
        ? 'good'
        : 'missed';
    byIdx.set(segIdx, {
      segment_index: segIdx,
      spoken: hasSpan,
      quality: hasSpan ? (rawQuality === 'missed' ? 'improve' : rawQuality) : 'missed',
      user_start_sec: Number(start.toFixed(2)),
      user_end_sec: Number(end.toFixed(2)),
    });
  }
  const spokenIndices = Array.from(byIdx.values())
    .filter((a) => a.spoken)
    .map((a) => a.segment_index)
    .sort((a, b) => a - b);
  const minSpoken = spokenIndices.length ? spokenIndices[0] : -1;
  const maxSpoken = spokenIndices.length ? spokenIndices[spokenIndices.length - 1] : -1;

  // Normalize full list so UI knows spoken vs skipped-inside-range vs unspoken-outside-range
  const full: SanitizedSentenceAlignment[] = [];
  for (let i = 0; i < segmentCount; i++) {
    const existing = byIdx.get(i);
    if (existing && existing.spoken) {
      full.push(existing);
    } else {
      const skipped = minSpoken >= 0 && i > minSpoken && i < maxSpoken;
      full.push({
        segment_index: i,
        spoken: false,
        skipped,
        quality: 'missed',
        user_start_sec: 0,
        user_end_sec: 0,
      });
    }
  }
  return full;
}

export function sanitizeTopPriorities(raw: unknown, segmentCount: number): SanitizedPriority[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedPriority[] = [];
  for (const item of raw.slice(0, 3)) {
    if (typeof item === 'string' && item.trim()) {
      out.push({ segment_index: null, text: item.trim().slice(0, 200) });
    } else if (item && typeof item === 'object') {
      const text = String((item as any).text ?? '').trim().slice(0, 200);
      if (!text) continue;
      const idxRaw = Number((item as any).segment_index);
      const segIdx = Number.isInteger(idxRaw) && idxRaw >= 0 && (segmentCount <= 0 || idxRaw < segmentCount)
        ? idxRaw
        : null;
      out.push({ segment_index: segIdx, text });
    }
  }
  return out;
}

const GRADE_BANDS: Array<['S' | 'A' | 'B' | 'C' | 'D' | 'F', number]> = [
  ['S', 90],
  ['A', 78],
  ['B', 62],
  ['C', 45],
  ['D', 25],
  ['F', 0],
];

export function gradeFromSimilarity(sim: number): 'S' | 'A' | 'B' | 'C' | 'D' | 'F' {
  const s = Math.max(0, Math.min(100, Math.round(Number(sim) || 0)));
  for (const [g, min] of GRADE_BANDS) {
    if (s >= min) return g;
  }
  return 'F';
}

export function sumRubricTotal(
  rubric: RubricItemResult[],
  acc: number,
  isFailed = false,
): number {
  if (isFailed) return 0;
  const clampedAcc = Number.isFinite(acc) ? Math.max(0, Math.min(1, acc)) : 1;
  let deliverySum = 0;
  for (const item of rubric) deliverySum += Number(item.score) || 0;
  const cap = clampedAcc >= 0.96 ? 100 : Math.round(100 * Math.pow(clampedAcc, 1.5));
  return Math.max(0, Math.min(100, Math.round(Math.min(deliverySum, cap))));
}

export function validateAndSumRubric(
  rawRubric: unknown,
  rubricSpec: RubricSpec,
  opts?: { acc?: number; verdict?: 'ok' | 'script_mismatch' | 'no_speech' },
): { totalScore: number; rubric: RubricItemResult[] } {
  if (!Array.isArray(rawRubric)) {
    throw new Error('rubric must be an array');
  }
  const byKey = new Map<string, any>();
  for (const item of rawRubric) {
    if (item && typeof item === 'object' && typeof item.key === 'string') {
      byKey.set(item.key, item);
    }
  }

  const verdict = opts?.verdict ?? 'ok';
  const acc = typeof opts?.acc === 'number' && Number.isFinite(opts.acc) ? Math.max(0, Math.min(1, opts.acc)) : 1;
  const isFailed = verdict === 'script_mismatch' || verdict === 'no_speech';

  const rubric: RubricItemResult[] = [];
  for (const spec of rubricSpec.criteria) {
    const got = byKey.get(spec.key);
    if (!got) throw new Error(`Missing rubric item: ${spec.key}`);

    const rawSim = Number(got.similarity_pct);
    let sim: number;
    if (Number.isFinite(rawSim)) {
      sim = Math.max(0, Math.min(100, Math.round(rawSim)));
    } else if (got.score !== undefined && Number.isFinite(Number(got.score))) {
      sim = Math.max(0, Math.min(100, Math.round((Number(got.score) / Math.max(1, spec.max_score)) * 100)));
    } else {
      throw new Error(`Missing similarity_pct for ${spec.key}`);
    }

    // Cap pronunciation similarity by deterministic script-word accuracy
    if (spec.key === 'pronunciation' && !isFailed) {
      sim = Math.min(sim, Math.round(acc * 100));
    }

    const grade = isFailed ? 'F' : gradeFromSimilarity(sim);
    const score = isFailed ? 0 : Math.round(((spec.max_score * sim) / 100) * 10) / 10;
    rubric.push({
      key: spec.key,
      label: spec.label,
      grade,
      score,
      max_score: spec.max_score,
      similarity_pct: isFailed ? Math.min(sim, 20) : sim,
      summary: String(got.summary ?? '').slice(0, 300),
    });
  }

  const totalScore = sumRubricTotal(rubric, acc, isFailed);
  return { totalScore, rubric };
}

export function buildGeminiPayload(params: {
  modelWav?: Uint8Array;
  modelFileUri?: string;
  userWav: Uint8Array;
  modelMime?: string;
  userMime?: string;
  scriptText: string;
  segments: SegmentItem[];
  lang: 'en' | 'ko';
  rubricSpec: RubricSpec;
  modelMetrics: Record<string, unknown>;
  clientMetrics: Record<string, unknown>;
  lowVolume?: boolean;
  thinkingLevel?: string;
  thinkingBudget?: number;
}) {
  const rubricText = params.rubricSpec.criteria
    .map((c) => {
      const g = Object.entries(c.grades)
        .map(([k, v]) => `${k}(${v.score}): ${v.desc}`)
        .join(' | ');
      return `* ${c.key} (${c.label}, weight ${c.max_score}%): ${g}`;
    })
    .join('\n');

  const segmentLines = (params.segments ?? [])
    .map((s) => {
      const span =
        Number.isFinite(s.start_sec) && Number.isFinite(s.end_sec)
          ? ` ${s.start_sec.toFixed(1)}-${s.end_sec.toFixed(1)}s`
          : '';
      return `[#${s.index}${span}] ${stripMarkup(s.text)}`;
    })
    .join('\n');

  const staticModelAcoustic = {
    trimmedSec: params.modelMetrics?.trimmedDurationSec,
    pauses: params.modelMetrics?.pauseCount,
    avgPauseSec: params.modelMetrics?.avgPauseSec,
  };
  const dynamicUserAcoustic: Record<string, unknown> = {
    durationSec: params.clientMetrics?.durationSec,
    trimmedSec: params.clientMetrics?.trimmedDurationSec,
    pauses: params.clientMetrics?.pauseCount,
    avgPauseSec: params.clientMetrics?.avgPauseSec,
    endingDropDb: params.clientMetrics?.endingDropDb,
  };
  if (params.lowVolume) dynamicUserAcoustic.lowVolume = true;

  // Keep systemInstruction + AUDIO A prefix 100% static so Gemini Implicit Prefix Caching caches rules + rubric + AUDIO A!
  const systemText = [
    'You are a strict, honest Grade-1 cabin PA broadcast certification examiner.',
    'AUDIO A is the MODEL (100pt S baseline reference). AUDIO B is a completely separate USER recording.',
    'CRITICAL INDEPENDENCE RULE: NEVER assume AUDIO B matches the script or resembles AUDIO A! If AUDIO B is silent, noise-only, or unintelligible, set speech_present=false and heard_transcript="".',
    '',
    'FOLLOW THIS EXACT 4-STEP ORDER:',
    'STEP 1 (VERBATIM TRANSCRIPT FIRST): Listen to AUDIO B from 0.0s ALL THE WAY to UserAcoustic.durationSec and transcribe EVERY spoken word literally into heard_transcript.',
    '  - Write EXACTLY what the speaker actually said — including wrong words (e.g. "hello world" instead of "good morning"), omitted words, extra words, stutters/repeats, or completely unrelated speech.',
    '  - NEVER silently auto-correct AUDIO B toward the script!',
    'STEP 2 (SPOKEN SEGMENTS): List ONLY the script segments AUDIO B actually attempted in spoken_segments, with user_start_sec at the first syllable (skip leading silence) and user_end_sec at the last syllable.',
    '  - PARTIAL RECORDING: If AUDIO B reads only the first N sentences, evaluate ONLY those spoken segments. NEVER penalize for unread trailing segments, and NEVER put "미녹음/이후" notes in misreads.',
    '  - NEVER force unrelated words onto a distant segment (e.g. do NOT map an opening sentence with wrong ending words onto a short closing segment at the end of the script).',
    'STEP 3 (WORD-BY-WORD MISREAD AUDIT): Compare heard_transcript against the attempted script segments. List up to 8 concrete word errors in misreads (e.g. "good morning → hello world", "blue 누락", "apples → apple", "ticket → ticketing"). Empty array ONLY if zero word errors.',
    'STEP 4 (STRICT DELIVERY SCORING 0-100): Score AUDIO B strictly against AUDIO A using similarity_pct (0–100) for each of the 6 distinct categories, writing short concrete evidence BEFORE similarity_pct:',
    '  * 90–100 (S): matches AUDIO A professional broadcast standard. Identical/near-identical AUDIO B MUST score 95–100.',
    '  * 78–89 (A): clearly near broadcast standard with only minor flaws.',
    '  * 62–77 (B): intelligible but noticeable flat pitch, weak stress, uneven pauses, or minor slips.',
    '  * 45–61 (C): clear Korean-accented pitch, monotone, mumbled/unclear words, awkward pauses/hesitations, or casual non-broadcast tone.',
    '  * 25–44 (D): heavy pronunciation distortion, broken pacing, robotic/flat delivery, or frequent word errors.',
    '  * 0–24 (F): unintelligible, completely wrong script, or no speech.',
    '- Keep 6 categories strictly distinct: pronunciation(발음: 자음·모음 정확도), intonation(억양: 문장 높낮이 흐름), stress(강세: 단어·음절 세기), pause(끊어읽기: 쉬는 위치·길이), tone(톤: 음색·안정감·명료함), speed(속도: 말하는 빠르기).',
    '- Output ultra-concise everyday Korean (use "끊어읽기", never "휴지"):',
    '  * rubric[].summary: 1 crisp phrase, max 24 Korean chars.',
    '  * overall_comment: 1 honest sentence, max 60 Korean chars.',
    '  * phrase_issues: up to 5 highest-impact issues within spoken segments only (issue <= 28 chars, tip <= 30 chars).',
    '',
    `Lang: ${params.lang === 'ko' ? 'Korean' : 'English'}`,
    'Rubric:',
    rubricText,
  ].join('\n');

  const scriptStaticText = [
    'Segments (index & AUDIO A time):',
    segmentLines || stripMarkup(params.scriptText),
    `ModelAcoustic: ${JSON.stringify(staticModelAcoustic)}`,
  ].join('\n');

  const genConfig: Record<string, unknown> = {
    temperature: 1.0,
    maxOutputTokens: 8192,
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      propertyOrdering: [
        'speech_present',
        'heard_transcript',
        'heard_lang',
        'spoken_segments',
        'misreads',
        'phrase_issues',
        'rubric',
        'overall_comment',
        'is_partial_recording',
      ],
      required: [
        'speech_present',
        'heard_transcript',
        'heard_lang',
        'spoken_segments',
        'misreads',
        'phrase_issues',
        'rubric',
        'overall_comment',
        'is_partial_recording',
      ],
      properties: {
        speech_present: { type: 'BOOLEAN', description: 'AUDIO B에 실제 알아들을 수 있는 사람 음성이 있는지 여부' },
        heard_transcript: {
          type: 'STRING',
          description: 'AUDIO B에서 실제로 들린 발화를 그대로 받아쓴 원문(오독·누락·엉뚱한 말 포함, 절대 대본대로 고쳐 쓰지 말 것)',
        },
        heard_lang: { type: 'STRING', enum: ['en', 'ko', 'mixed', 'none'] },
        spoken_segments: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            propertyOrdering: ['segment_index', 'quality', 'user_start_sec', 'user_end_sec'],
            required: ['segment_index', 'quality', 'user_start_sec', 'user_end_sec'],
            properties: {
              segment_index: { type: 'INTEGER' },
              quality: { type: 'STRING', enum: ['good', 'improve'] },
              user_start_sec: { type: 'NUMBER' },
              user_end_sec: { type: 'NUMBER' },
            },
          },
        },
        misreads: { type: 'ARRAY', maxItems: 8, items: { type: 'STRING' } },
        phrase_issues: {
          type: 'ARRAY',
          maxItems: 5,
          items: {
            type: 'OBJECT',
            propertyOrdering: ['segment_index', 'phrase', 'category', 'severity', 'issue', 'tip'],
            required: ['segment_index', 'phrase', 'category', 'severity', 'issue', 'tip'],
            properties: {
              segment_index: { type: 'INTEGER' },
              phrase: { type: 'STRING', description: '문제가 나타난 짧은 구절(2~5단어)' },
              category: { type: 'STRING', enum: params.rubricSpec.criteria.map((c) => c.key) },
              severity: { type: 'STRING', enum: ['high', 'medium', 'low'] },
              issue: { type: 'STRING', description: '한국어 28자 이내 문제 요약' },
              tip: { type: 'STRING', description: '한국어 30자 이내 교정 방법' },
            },
          },
        },
        rubric: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            propertyOrdering: ['key', 'evidence', 'similarity_pct', 'summary'],
            required: ['key', 'evidence', 'similarity_pct', 'summary'],
            properties: {
              key: { type: 'STRING', enum: params.rubricSpec.criteria.map((c) => c.key) },
              evidence: { type: 'STRING', description: 'AUDIO A 대비 AUDIO B의 구체적 관찰 근거 (짧게)' },
              similarity_pct: { type: 'INTEGER', description: 'AUDIO A 대비 유사도 0~100 정수' },
              summary: { type: 'STRING', description: '한국어 24자 이내 솔직한 한 줄 평' },
            },
          },
        },
        overall_comment: { type: 'STRING', description: '한국어 60자 이내 핵심 1문장 총평' },
        is_partial_recording: { type: 'BOOLEAN' },
      },
    },
  };

  if (params.thinkingLevel && params.thinkingLevel !== 'none') {
    genConfig.thinkingConfig = { thinkingLevel: params.thinkingLevel };
  } else if (typeof params.thinkingBudget === 'number' && Number.isFinite(params.thinkingBudget) && params.thinkingBudget >= 0) {
    genConfig.thinkingConfig = { thinkingBudget: Math.round(params.thinkingBudget) };
  }

  const modelPart = params.modelFileUri
    ? { fileData: { mimeType: params.modelMime || 'audio/wav', fileUri: params.modelFileUri } }
    : { inlineData: { mimeType: params.modelMime || 'audio/wav', data: encodeBase64(params.modelWav ?? new Uint8Array(0)) } };

  return {
    systemInstruction: {
      parts: [{ text: systemText }],
    },
    contents: [
      {
        role: 'user',
        parts: [
          { text: scriptStaticText },
          { text: 'AUDIO A = MODEL (100-point S baseline reference voice)' },
          modelPart,
          { text: `AUDIO B = USER (recording to evaluate against AUDIO A)\nUserAcoustic: ${JSON.stringify(dynamicUserAcoustic)}` },
          { inlineData: { mimeType: params.userMime || 'audio/wav', data: encodeBase64(params.userWav) } },
        ],
      },
    ],
    generationConfig: genConfig,
  };
}

export async function callGeminiEvaluation(
  params: {
    apiKey: string;
    modelId: string;
    payload: Record<string, unknown>;
    rubricSpec: RubricSpec;
    segments?: SegmentItem[];
    segmentCount: number;
    lang?: 'en' | 'ko';
    userDurationSec: number;
    lowVolume?: boolean;
    deadlineMs?: number;
    retryDelayMs?: number;
    usedFileUri?: boolean;
    signal?: AbortSignal;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{
  totalScore: number;
  rubric: RubricItemResult[];
  feedback: Record<string, unknown>;
  rawSpokenTimings: Map<number, { start: number; end: number; fallback: boolean }>;
}> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.modelId)}:generateContent`;
  const bodyStr = JSON.stringify(params.payload);
  const deadline = Date.now() + (params.deadlineMs ?? TOTAL_EVAL_DEADLINE_MS);
  const defaultDelay = params.retryDelayMs ?? 2500;

  const tStart = Date.now();
  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (params.signal?.aborted) {
      throw new NonRetryableError('Evaluation cancelled');
    }
    const remaining = deadline - Date.now();
    if (attempt > 0 && remaining < MIN_RETRY_REMAINING_MS) break;
    const timeoutMs = Math.max(5_000, Math.min(60_000, remaining));
    const controller = new AbortController();
    const onExternalAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onExternalAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let backoffMs = defaultDelay;
    try {
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': params.apiKey,
        },
        body: bodyStr,
        signal: controller.signal,
      });
      if (!res.ok) {
        const text = await res.text();
        const msg = `Gemini HTTP ${res.status}: ${text.slice(0, 300)}`;
        if (
          params.usedFileUri &&
          (res.status === 400 || res.status === 403 || res.status === 404) &&
          /files\/|file_uri|fileUri|file not found|file state/i.test(text)
        ) {
          throw new GeminiFileUriError(msg);
        }
        if (res.status >= 400 && res.status < 500 && res.status !== 429) {
          throw new NonRetryableError(msg);
        }
        const retryAfter = Number(res.headers.get('retry-after'));
        if (Number.isFinite(retryAfter) && retryAfter > 0) {
          backoffMs = Math.min(5_000, retryAfter * 1000);
        }
        throw new Error(msg);
      }
      const data = await res.json();
      const blockReason = data?.promptFeedback?.blockReason;
      if (blockReason) {
        throw new NonRetryableError(`Gemini blocked request: ${blockReason}`);
      }
      const candidate = data?.candidates?.[0];
      const parts = Array.isArray(candidate?.content?.parts) ? candidate.content.parts : [];
      const rawText = parts
        .filter((p: any) => p && !p.thought && typeof p.text === 'string')
        .map((p: any) => p.text)
        .join('')
        .trim();
      if (!rawText) {
        const reason = candidate?.finishReason ?? 'UNKNOWN';
        throw new Error(`Gemini returned empty response (finishReason=${reason})`);
      }
      const parsed = JSON.parse(rawText);
      const speechPresent = parsed.speech_present !== false;
      const heardTranscript = typeof parsed.heard_transcript === 'string' ? parsed.heard_transcript.trim().slice(0, 4000) : '';
      const heardLang = typeof parsed.heard_lang === 'string' ? parsed.heard_lang : (params.lang ?? 'en');
      const segs = Array.isArray(params.segments) ? params.segments : [];
      const hasTranscriptAlignment = segs.length > 0 && ('heard_transcript' in parsed || 'speech_present' in parsed);

      const dp = hasTranscriptAlignment
        ? alignTranscriptToScript(segs, heardTranscript, params.lang ?? params.rubricSpec.lang, heardLang, speechPresent)
        : null;

      const verdict: 'ok' | 'script_mismatch' | 'no_speech' = dp
        ? dp.verdict
        : !speechPresent
          ? 'no_speech'
          : 'ok';
      const acc = dp ? dp.acc : 1;

      const { totalScore, rubric } = validateAndSumRubric(parsed.rubric, params.rubricSpec, { acc, verdict });
      const allowedCats = params.rubricSpec.criteria.map((c) => c.key);

      const rawAligns = Array.isArray(parsed.spoken_segments)
        ? parsed.spoken_segments.map((s: any) => ({ ...s, spoken: true }))
        : parsed.sentence_alignments;
      let alignments = sanitizeSentenceAlignments(rawAligns, params.segmentCount, params.userDurationSec);
      const rawSpokenTimings = new Map<number, { start: number; end: number; fallback: boolean }>();
      for (const a of alignments) {
        if (a.spoken) {
          rawSpokenTimings.set(a.segment_index, {
            start: a.user_start_sec,
            end: a.user_end_sec,
            fallback: false,
          });
        }
      }

      // Reconcile spoken segments with deterministic server DP alignment
      if (dp) {
        rawSpokenTimings.clear();
        if (verdict !== 'ok') {
          alignments = sanitizeSentenceAlignments([], params.segmentCount, params.userDurationSec);
        } else if (dp.spokenIndices.length > 0) {
          const modelSpoken = alignments
            .filter((a) => a.spoken)
            .sort((a, b) => a.user_start_sec - b.user_start_sec);
          const modelByIdx = new Map(modelSpoken.map((a) => [a.segment_index, a]));
          const dpSpokenSet = new Set(dp.spokenIndices);
          const dpSkippedSet = new Set(dp.skippedIndices);
          const sameCount = modelSpoken.length === dp.spokenIndices.length;

          const reconciled: SanitizedSentenceAlignment[] = [];
          let pos = 0;
          for (let i = 0; i < params.segmentCount; i++) {
            if (dpSpokenSet.has(i)) {
              const direct = modelByIdx.get(i);
              const remapped = !direct && sameCount ? modelSpoken[pos] : undefined;
              const src = direct ?? remapped;
              const fallbackStart = Number(((pos / dp.spokenIndices.length) * Math.max(0.5, params.userDurationSec)).toFixed(2));
              const fallbackEnd = Number((((pos + 1) / dp.spokenIndices.length) * Math.max(0.5, params.userDurationSec)).toFixed(2));
              const hasMisreadInSeg = dp.misreadItems.some((m) => m.segment_index === i);
              const uStart = src ? src.user_start_sec : fallbackStart;
              const uEnd = src ? src.user_end_sec : fallbackEnd;
              rawSpokenTimings.set(i, { start: uStart, end: uEnd, fallback: !src });
              reconciled.push({
                segment_index: i,
                spoken: true,
                quality: hasMisreadInSeg ? 'improve' : (src?.quality === 'good' ? 'good' : 'improve'),
                user_start_sec: uStart,
                user_end_sec: uEnd,
              });
              pos++;
            } else {
              reconciled.push({
                segment_index: i,
                spoken: false,
                skipped: dpSkippedSet.has(i),
                quality: 'missed',
                user_start_sec: 0,
                user_end_sec: 0,
              });
            }
          }
          alignments = reconciled;
        }
      }

      const spokenAligns = alignments.filter((a) => a.spoken);
      const spokenSet = new Set(spokenAligns.map((a) => a.segment_index));
      const computedPartial =
        verdict === 'ok' &&
        (Boolean(parsed.is_partial_recording) ||
          (params.segmentCount > 1 && spokenAligns.length > 0 && spokenAligns.length < params.segmentCount));

      const allIssues = sanitizePhraseIssues(
        parsed.phrase_issues,
        params.segmentCount,
        params.userDurationSec,
        allowedCats,
      );
      const filteredIssues = verdict !== 'ok'
        ? []
        : spokenSet.size > 0
          ? allIssues.filter((iss) => spokenSet.has(iss.segment_index)).slice(0, 6)
          : allIssues.slice(0, 6);

      // Merge deterministic server misreadItems + filtered model misreads (deduplicated)
      const serverItems: MisreadItem[] = verdict === 'ok' && dp ? [...dp.misreadItems] : [];
      const rawModelMisreads = Array.isArray(parsed.misreads)
        ? parsed.misreads
        : Array.isArray(parsed.script_omissions)
          ? parsed.script_omissions
          : [];
      const seenKeys = new Set(
        serverItems.map((m) => `${m.expected.toLowerCase()}|${m.heard.toLowerCase()}`),
      );
      const mergedItems: MisreadItem[] = [...serverItems];
      if (verdict === 'ok') {
        for (const rawM of rawModelMisreads.slice(0, 8)) {
          if (mergedItems.length >= 8) break;
          const s = String(rawM ?? '').trim().slice(0, 140);
          if (!s || JUNK_MISREAD_RE.test(s)) continue;
          const pair = s.split(/\s*(?:→|->)\s*/);
          let item: MisreadItem;
          if (pair.length === 2 && pair[0].trim() && pair[1].trim()) {
            const exp = pair[0].trim();
            const hrd = pair[1].trim();
            const hitSeg = segs.find((sg) => spokenSet.has(sg.index) && stripMarkup(sg.text).toLowerCase().includes(exp.toLowerCase()));
            item = { segment_index: hitSeg ? hitSeg.index : null, expected: exp, heard: hrd, kind: 'sub' };
          } else {
            const omitM = s.match(/^(.+?)\s*누락$/);
            if (omitM && omitM[1].trim()) {
              const exp = omitM[1].trim();
              const hitSeg = segs.find((sg) => spokenSet.has(sg.index) && stripMarkup(sg.text).toLowerCase().includes(exp.toLowerCase()));
              item = { segment_index: hitSeg ? hitSeg.index : null, expected: exp, heard: '', kind: 'omit' };
            } else {
              item = { segment_index: null, expected: '', heard: s, kind: 'note' };
            }
          }
          const k = `${item.expected.toLowerCase()}|${item.heard.toLowerCase()}`;
          const expLow = item.expected.toLowerCase();
          const hrdLow = item.heard.toLowerCase();
          const alreadyCovered =
            seenKeys.has(k) ||
            (expLow.length >= 2 && mergedItems.some((ex) => ex.expected && (ex.expected.toLowerCase().includes(expLow) || expLow.includes(ex.expected.toLowerCase())))) ||
            (hrdLow.length >= 3 && mergedItems.some((ex) => ex.heard && (ex.heard.toLowerCase().includes(hrdLow) || hrdLow.includes(ex.heard.toLowerCase()))));
          if (alreadyCovered) continue;
          seenKeys.add(k);
          mergedItems.push(item);
        }
      }
      const misreads = mergedItems.map(formatMisreadText).filter((s) => s.length > 0);

      let overallComment = String(parsed.overall_comment ?? '').slice(0, 600);
      if (verdict === 'no_speech') {
        overallComment = '녹음된 음성이 확인되지 않아 채점할 수 없습니다. 마이크를 확인하고 다시 녹음해 주세요.';
      } else if (verdict === 'script_mismatch') {
        overallComment = '방송문 대본과 다른 내용으로 녹음되어 채점하지 못했습니다. 대본에 맞춰 다시 읽어 주세요.';
      }

      const warnings: string[] = [];
      if (params.lowVolume) warnings.push('녹음 음량이 다소 작습니다. 마이크에 조금 더 가까이 대고 읽어 보세요.');

      const usage = data?.usageMetadata || {};
      const geminiMs = Date.now() - tStart;
      console.log(
        `pa-coach gemini ok: model=${params.modelId} finish=${candidate?.finishReason ?? 'UNKNOWN'} ms=${geminiMs} tok=${usage.promptTokenCount ?? 0}(cached:${usage.cachedContentTokenCount ?? 0})/${usage.candidatesTokenCount ?? 0}/${usage.thoughtsTokenCount ?? 0} usageKeys=${Object.keys(usage).join(',')} verdict=${verdict} acc=${acc} spoken=${spokenAligns.length}/${params.segmentCount}`,
      );

      return {
        totalScore,
        rubric,
        rawSpokenTimings,
        feedback: {
          score_version: 2,
          verdict,
          overall_comment: overallComment,
          top_priorities: [],
          is_partial_recording: computedPartial,
          spoken_count: spokenAligns.length,
          total_segments: params.segmentCount,
          sentence_alignments: alignments,
          phrase_issues: filteredIssues,
          misreads,
          misread_items: mergedItems,
          script_omissions: misreads,
          warnings,
          content: {
            heard_transcript: heardTranscript,
            heard_lang: heardLang,
            acc,
            script_match: dp ? dp.scriptMatch : 1,
            verdict,
          },
          timing: {
            gemini_ms: geminiMs,
            prompt_tokens: Number(usage.promptTokenCount ?? 0),
            cached_tokens: Number(usage.cachedContentTokenCount ?? 0),
            output_tokens: Number(usage.candidatesTokenCount ?? 0),
            thought_tokens: Number(usage.thoughtsTokenCount ?? 0),
          },
        },
      };
    } catch (e) {
      if (e instanceof NonRetryableError || e instanceof GeminiFileUriError) throw e;
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (attempt === 0 && deadline - Date.now() >= MIN_RETRY_REMAINING_MS) {
        if (backoffMs > 0) await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onExternalAbort);
    }
  }
  throw lastErr ?? new Error('Gemini evaluation failed');
}

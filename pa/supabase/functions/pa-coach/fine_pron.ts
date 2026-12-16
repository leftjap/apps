import { encodeBase64 } from 'jsr:@std/encoding@1/base64';
import {
  gradeFromSimilarity,
  type MisreadItem,
  type RubricItemResult,
  type RubricSpec,
  type SanitizedPhraseIssue,
  type SanitizedSentenceAlignment,
  type SegmentItem,
  stripMarkup,
  sumRubricTotal,
} from './gemini.ts';

export type FineRuleCode =
  | 'r_to_l'
  | 'l_to_r'
  | 'er_to_l'
  | 'f_to_p'
  | 'v_to_b'
  | 'th_to_s'
  | 'dh_to_d'
  | 'z_to_dj'
  | 'sh_to_s'
  | 'the_before_vowel'
  | 'mumble';

export interface PronRefWord {
  a: number;
  f?: FineRuleCode[];
  tv?: 'i' | 'ə';
}

export interface ModelPronRef {
  v: 1;
  src: string;
  words: Record<string, PronRefWord>;
}

export interface FinePronFinding {
  segment_index: number;
  pos: number;
  word: string;
  rule: FineRuleCode;
  severity: 'high' | 'medium';
  phonemeScore: number;
  wordScore: number;
  user_start_sec: number;
  user_end_sec: number;
}

export interface FinePronDiagnostic {
  checked: number;
  flagged: number;
  penalty: number;
  ms: number;
  chunks: number;
}

export interface FinePronResult {
  findings: FinePronFinding[];
  evaluatedContentWords: number;
  chunks: number;
  ms: number;
  usedRef: boolean;
}

export interface RawSpokenTiming {
  start: number;
  end: number;
  fallback: boolean;
}

export interface ParsedPcm16MonoWav {
  sampleRate: number;
  dataOffset: number;
  dataSize: number;
  totalSamples: number;
  durationSec: number;
}

export interface AudioChunkPlan {
  startSec: number;
  endSec: number;
  segments: SegmentItem[];
  isSlicedStart: boolean;
  isSlicedEnd: boolean;
}

export const AZURE_SINGLE_SHOT_MAX_SEC = 26.0;
export const AZURE_CHUNK_MAX_SEC = 24.0;
export const AZURE_CHUNK_TIMEOUT_MS = 8_000;
export const AZURE_TOTAL_BUDGET_MS = 16_000;
export const AZURE_BOUNDARY_GUARD_SEC = 0.15;

const FUNCTION_WORDS = new Set([
  'the', 'a', 'an', 'to', 'of', 'and', 'in', 'on', 'at', 'for', 'is', 'are', 'was', 'were',
  'be', 'been', 'being', 'as', 'it', 'its', 'you', 'your', 'we', 'our', 'us', 'they', 'their',
  'them', 'this', 'that', 'these', 'those', 'with', 'by', 'from', 'or', 'but', 'if', 'so',
  'do', 'does', 'did', 'can', 'will', 'would', 'may', 'might', 'not', 'have', 'has', 'had',
  'all', 'any', 'my', 'me', 'he', 'his', 'him', 'she', 'her', 'who', 'which', 'into', 'onto',
]);

const CONFUSION_RULES: Array<{
  code: FineRuleCode;
  expected: string[];
  confused: string[];
}> = [
  { code: 'r_to_l', expected: ['ɹ', 'r'], confused: ['l'] },
  { code: 'l_to_r', expected: ['l'], confused: ['ɹ', 'r'] },
  { code: 'er_to_l', expected: ['ɝ', 'ɚ'], confused: ['l'] },
  { code: 'f_to_p', expected: ['f'], confused: ['p', 'h'] },
  { code: 'v_to_b', expected: ['v'], confused: ['b'] },
  { code: 'th_to_s', expected: ['θ'], confused: ['s', 't'] },
  { code: 'dh_to_d', expected: ['ð'], confused: ['d'] },
  { code: 'z_to_dj', expected: ['z'], confused: ['dʒ', 'd͡ʒ'] },
  { code: 'sh_to_s', expected: ['ʃ'], confused: ['s'] },
];

const RULE_TEMPLATES: Record<FineRuleCode, { issue: string; tip: string; label: string }> = {
  r_to_l: {
    issue: 'r 소리가 l처럼 들립니다',
    tip: '혀끝을 입천장에 대지 말고 말아 주세요',
    label: 'r',
  },
  l_to_r: {
    issue: 'l 소리가 r처럼 흐려집니다',
    tip: '혀끝을 윗잇몸에 확실히 붙여 주세요',
    label: 'l',
  },
  er_to_l: {
    issue: 'er 소리가 l처럼 들립니다',
    tip: '혀끝을 띄운 채 혀를 말아 주세요',
    label: 'er',
  },
  f_to_p: {
    issue: 'f 소리가 ㅍ처럼 들립니다',
    tip: '윗니를 아랫입술에 대고 바람을 내세요',
    label: 'f',
  },
  v_to_b: {
    issue: 'v 소리가 ㅂ처럼 들립니다',
    tip: '윗니를 아랫입술에 대고 목을 울리세요',
    label: 'v',
  },
  th_to_s: {
    issue: 'th 소리가 ㅆ(ㅌ)처럼 들립니다',
    tip: '혀끝을 윗니 사이로 살짝 내미세요',
    label: 'th',
  },
  dh_to_d: {
    issue: 'th 소리가 ㄷ처럼 들립니다',
    tip: '혀끝을 윗니에 대고 목을 울리세요',
    label: 'th',
  },
  z_to_dj: {
    issue: 'z 소리가 ㅈ처럼 들립니다',
    tip: "혀를 떼지 말고 '즈' 진동을 이어 주세요",
    label: 'z',
  },
  sh_to_s: {
    issue: 'sh 소리가 s처럼 들립니다',
    tip: "입술을 내밀고 '쉬' 소리를 내세요",
    label: 'sh',
  },
  the_before_vowel: {
    issue: "모음 앞 the가 '더'로 들립니다",
    tip: "모음 앞에서는 '디'로 읽어 주세요",
    label: 'the',
  },
  mumble: {
    issue: '단어가 뭉개져 들립니다',
    tip: '음절을 또렷하게 나눠 읽어 보세요',
    label: '발음',
  },
};

const IPA_VOWEL_START_RE = /^[aeiouæɑɒɔəɚɛɜɝɪʊʌy]/;
const SILENT_H_RE = /^(hour|hours|hourly|honest|honestly|honor|honour|honored|honourable|honorable|heir|herb)/i;
const GLIDE_VOWEL_LETTER_RE = /^(use|used|user|users|using|useful|usual|usually|unit|units|united|uniform|unique|universal|university|union|utility|europe|european|one|once|ones)/i;

export function isVowelSoundFallback(word: string): boolean {
  const clean = word.toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
  if (!clean) return false;
  if (SILENT_H_RE.test(clean)) return true;
  if (GLIDE_VOWEL_LETTER_RE.test(clean)) return false;
  return /^[aeiou]/.test(clean);
}

export function isIpaVowelStart(phoneme: string): boolean {
  const p = String(phoneme ?? '').trim().replace(/^[ˈˌ]/, '');
  if (!p) return false;
  if (p.startsWith('j') || p.startsWith('w')) return false;
  return IPA_VOWEL_START_RE.test(p);
}

export function parsePcm16Mono16kWav(bytes: Uint8Array): ParsedPcm16MonoWav | null {
  if (bytes.byteLength < 44) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riff = bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46;
  const wave = bytes[8] === 0x57 && bytes[9] === 0x41 && bytes[10] === 0x56 && bytes[11] === 0x45;
  if (!riff || !wave) return null;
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
  if (audioFormat !== 1 || channels !== 1 || sampleRate !== 16000 || bitsPerSample !== 16 || dataOffset < 0 || dataSize <= 0) {
    return null;
  }
  const totalSamples = Math.floor(dataSize / 2);
  return {
    sampleRate,
    dataOffset,
    dataSize: totalSamples * 2,
    totalSamples,
    durationSec: Number((totalSamples / sampleRate).toFixed(3)),
  };
}

export function slicePcm16Mono16kWav(bytes: Uint8Array, parsed: ParsedPcm16MonoWav, startSec: number, endSec: number): Uint8Array {
  const sIdx = Math.max(0, Math.min(parsed.totalSamples, Math.floor(startSec * parsed.sampleRate)));
  const eIdx = Math.max(sIdx, Math.min(parsed.totalSamples, Math.ceil(endSec * parsed.sampleRate)));
  const pcmLen = (eIdx - sIdx) * 2;
  const out = new Uint8Array(44 + pcmLen);
  const v = new DataView(out.buffer);
  // RIFF header
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 36 + pcmLen, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  // fmt chunk
  out.set([0x66, 0x6d, 0x74, 0x20], 12);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, parsed.sampleRate, true);
  v.setUint32(28, parsed.sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  // data chunk
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  v.setUint32(40, pcmLen, true);
  const srcStart = parsed.dataOffset + sIdx * 2;
  out.set(bytes.subarray(srcStart, srcStart + pcmLen), 44);
  return out;
}

export function compute20msRmsDbfs(bytes: Uint8Array, parsed: ParsedPcm16MonoWav): { dbs: number[]; medianActiveDb: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frameSamples = Math.round(parsed.sampleRate * 0.02); // 320 samples
  const dbs: number[] = [];
  for (let start = 0; start + frameSamples <= parsed.totalSamples; start += frameSamples) {
    let sumSq = 0;
    for (let j = 0; j < frameSamples; j++) {
      const val = view.getInt16(parsed.dataOffset + (start + j) * 2, true);
      sumSq += val * val;
    }
    const rms = Math.sqrt(sumSq / frameSamples) / 32768;
    dbs.push(rms > 0 ? 20 * Math.log10(rms) : -120);
  }
  if (!dbs.length) return { dbs: [], medianActiveDb: -120 };
  const sorted = [...dbs].sort((a, b) => a - b);
  const noiseFloor = sorted[Math.floor(sorted.length * 0.1)] ?? -120;
  const thr = Math.min(-30, Math.max(-50, noiseFloor + 10));
  const active = dbs.filter((d) => d > thr).sort((a, b) => a - b);
  const medianActiveDb = active.length ? active[active.length >> 1] : -120;
  return { dbs, medianActiveDb };
}

function findSilenceCutSec(
  dbs: number[],
  medianActiveDb: number,
  durSec: number,
  prevEnd: number,
  nextStart: number,
): number | null {
  if (!dbs.length) return null;
  const loRaw = Math.min(prevEnd, nextStart);
  const hiRaw = Math.max(prevEnd, nextStart);
  const mid = (loRaw + hiRaw) * 0.5;
  const lo = Math.max(0.02, Math.min(loRaw, mid - 0.6));
  const hi = Math.min(durSec - 0.02, Math.max(hiRaw, mid + 0.6));
  const fStart = Math.max(0, Math.floor(lo / 0.02));
  const fEnd = Math.min(dbs.length - 1, Math.ceil(hi / 0.02));
  if (fEnd < fStart) return null;
  let bestIdx = fStart;
  let bestDb = Infinity;
  for (let f = fStart; f <= fEnd; f++) {
    if (dbs[f] < bestDb) {
      bestDb = dbs[f];
      bestIdx = f;
    }
  }
  if (bestDb <= -40 || bestDb <= medianActiveDb - 20) {
    return Number(((bestIdx + 0.5) * 0.02).toFixed(3));
  }
  return null;
}

export function planUserAudioChunks(
  bytes: Uint8Array,
  parsed: ParsedPcm16MonoWav,
  spokenSegments: SegmentItem[],
  rawTimings: Map<number, RawSpokenTiming>,
): AudioChunkPlan[] {
  if (!spokenSegments.length) return [];
  if (parsed.durationSec <= AZURE_SINGLE_SHOT_MAX_SEC) {
    return [{
      startSec: 0,
      endSec: parsed.durationSec,
      segments: spokenSegments,
      isSlicedStart: false,
      isSlicedEnd: false,
    }];
  }

  // For >26s audio, abort Azure if any spoken segment used uniform fallback timing
  const timed: Array<{ seg: SegmentItem; start: number; end: number }> = [];
  for (const seg of spokenSegments) {
    const t = rawTimings.get(seg.index);
    if (!t || t.fallback || !Number.isFinite(t.start) || !Number.isFinite(t.end) || t.end <= t.start) {
      return [];
    }
    timed.push({ seg, start: t.start, end: t.end });
  }
  timed.sort((a, b) => a.start - b.start);

  const { dbs, medianActiveDb } = compute20msRmsDbfs(bytes, parsed);
  const n = timed.length;
  // boundary[k] = safe cut time between timed[k-1] and timed[k], for k=1..n-1; boundary[0]=0, boundary[n]=dur
  const boundaries: Array<number | null> = new Array(n + 1).fill(null);
  boundaries[0] = 0;
  boundaries[n] = parsed.durationSec;
  for (let k = 1; k < n; k++) {
    const cut = findSilenceCutSec(dbs, medianActiveDb, parsed.durationSec, timed[k - 1].end, timed[k].start);
    boundaries[k] = cut;
  }

  const plans: AudioChunkPlan[] = [];
  let i = 0;
  while (i < n) {
    const chunkStart = boundaries[i];
    if (chunkStart === null) {
      // Cannot safely start here; advance to next safe boundary
      i++;
      continue;
    }
    // Find furthest j > i where boundaries[j] !== null and boundaries[j] - chunkStart <= AZURE_CHUNK_MAX_SEC
    let bestJ = -1;
    for (let j = i + 1; j <= n; j++) {
      const b = boundaries[j];
      if (b === null) continue;
      if (b - chunkStart <= AZURE_CHUNK_MAX_SEC) {
        bestJ = j;
      } else {
        break;
      }
    }
    if (bestJ < 0) {
      // No safe boundary within 24s from boundaries[i] (either single segment > 24s or no silence); skip until next safe boundary
      let nextSafe = i + 1;
      while (nextSafe < n && boundaries[nextSafe] === null) nextSafe++;
      i = nextSafe;
      continue;
    }
    const chunkEnd = boundaries[bestJ]!;
    if (chunkEnd > chunkStart + 0.1) {
      plans.push({
        startSec: chunkStart,
        endSec: chunkEnd,
        segments: timed.slice(i, bestJ).map((x) => x.seg),
        isSlicedStart: chunkStart > 0.001,
        isSlicedEnd: chunkEnd < parsed.durationSec - 0.001,
      });
    }
    i = bestJ;
  }
  return plans;
}

export function planModelRefChunks(
  bytes: Uint8Array,
  parsed: ParsedPcm16MonoWav,
  segments: SegmentItem[],
): AudioChunkPlan[] {
  if (!segments.length) return [];
  if (parsed.durationSec <= AZURE_SINGLE_SHOT_MAX_SEC) {
    return [{
      startSec: 0,
      endSec: parsed.durationSec,
      segments,
      isSlicedStart: false,
      isSlicedEnd: false,
    }];
  }
  const rawTimings = new Map<number, RawSpokenTiming>();
  for (const s of segments) {
    rawTimings.set(s.index, { start: s.start_sec, end: s.end_sec, fallback: false });
  }
  return planUserAudioChunks(bytes, parsed, segments, rawTimings);
}

interface AzureNBestPhoneme {
  Phoneme?: string;
  Score?: number;
}

interface AzurePhoneme {
  Phoneme?: string;
  AccuracyScore?: number;
  NBestPhonemes?: AzureNBestPhoneme[];
  Offset?: number;
  Duration?: number;
}

interface AzureWord {
  Word?: string;
  Offset?: number;
  Duration?: number;
  AccuracyScore?: number;
  ErrorType?: string;
  Phonemes?: AzurePhoneme[];
}

export interface AzureChunkResponse {
  words: AzureWord[];
  accuracyScore?: number;
}

export async function callAzurePronunciationChunk(
  params: {
    key: string;
    region: string;
    wavBytes: Uint8Array;
    referenceText: string;
    timeoutMs?: number;
    retryDelayMs?: number;
    signal?: AbortSignal;
  },
  fetchFn: typeof fetch = fetch,
): Promise<AzureChunkResponse | null> {
  const refText = params.referenceText.trim();
  if (!refText || !params.key || !params.region) return null;
  const paCfg = {
    ReferenceText: refText,
    GradingSystem: 'HundredMark',
    Granularity: 'Phoneme',
    Dimension: 'Comprehensive',
    EnableMiscue: true,
    EnableProsodyAssessment: true,
    PhonemeAlphabet: 'IPA',
    NBestPhonemeCount: 5,
  };
  const paHeader = encodeBase64(new TextEncoder().encode(JSON.stringify(paCfg)));
  const url = `https://${params.region}.stt.speech.microsoft.com/speech/recognition/conversation/cognitiveservices/v1?language=en-US&format=detailed`;
  const timeoutMs = params.timeoutMs ?? AZURE_CHUNK_TIMEOUT_MS;
  const retryDelayMs = params.retryDelayMs ?? 1000;

  for (let attempt = 0; attempt < 2; attempt++) {
    if (params.signal?.aborted) return null;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    params.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const bodyBytes = new Uint8Array(
        params.wavBytes.buffer.slice(params.wavBytes.byteOffset, params.wavBytes.byteOffset + params.wavBytes.byteLength) as ArrayBuffer,
      );
      const res = await fetchFn(url, {
        method: 'POST',
        headers: {
          'Ocp-Apim-Subscription-Key': params.key,
          'Content-Type': 'audio/wav; codecs=audio/pcm; samplerate=16000',
          'Accept': 'application/json',
          'Pronunciation-Assessment': paHeader,
        },
        body: bodyBytes,
        signal: controller.signal,
      });
      if (res.status === 429 && attempt === 0) {
        if (retryDelayMs > 0) await new Promise((r) => setTimeout(r, retryDelayMs));
        continue;
      }
      if (!res.ok) return null;
      const data = await res.json();
      const nb = Array.isArray(data?.NBest) ? data.NBest[0] : null;
      if (!nb || !Array.isArray(nb.Words)) return null;
      return {
        words: nb.Words as AzureWord[],
        accuracyScore: typeof nb.AccuracyScore === 'number' ? nb.AccuracyScore : undefined,
      };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      params.signal?.removeEventListener('abort', onAbort);
    }
  }
  return null;
}

interface ScriptWordSlot {
  segIdx: number;
  pos: number;
  raw: string;
  norm: string;
}

function normalizeSimpleWord(w: string): string {
  return String(w ?? '')
    .toLowerCase()
    .replace(/[’‘`]/g, "'")
    .replace(/^[^a-z0-9']+|[^a-z0-9']+$/g, '')
    .replace(/'/g, '');
}

export function tokenizeSegmentWords(segments: SegmentItem[]): ScriptWordSlot[] {
  const out: ScriptWordSlot[] = [];
  for (const seg of segments) {
    const clean = stripMarkup(seg.text).replace(/[—–]/g, ' ');
    let pos = 0;
    for (const part of clean.split(/\s+/)) {
      const raw = part.replace(/^[^A-Za-z0-9'-]+|[^A-Za-z0-9'-]+$/g, '');
      const norm = normalizeSimpleWord(raw.replace(/-/g, ''));
      if (!raw || !norm) continue;
      out.push({ segIdx: seg.index, pos, raw, norm });
      pos++;
    }
  }
  return out;
}

function mapAzureWordsToSlots(
  azWords: AzureWord[],
  slots: ScriptWordSlot[],
): Array<{ slot: ScriptWordSlot; az: AzureWord; nextAz?: AzureWord; nextSlot?: ScriptWordSlot }> {
  const nonIns = azWords.filter((w) => w && w.ErrorType !== 'Insertion');
  const mapped: Array<{ slot: ScriptWordSlot; az: AzureWord; nextAz?: AzureWord; nextSlot?: ScriptWordSlot }> = [];
  let sPtr = 0;
  for (let i = 0; i < nonIns.length && sPtr < slots.length; i++) {
    const az = nonIns[i];
    const azNorm = normalizeSimpleWord(String(az.Word ?? '').replace(/-/g, ''));
    if (!azNorm) continue;
    let found = -1;
    for (let look = 0; look <= 3 && sPtr + look < slots.length; look++) {
      if (slots[sPtr + look].norm === azNorm) {
        found = sPtr + look;
        break;
      }
    }
    if (found < 0) continue;
    mapped.push({
      slot: slots[found],
      az,
      nextAz: nonIns[i + 1],
      nextSlot: slots[found + 1],
    });
    sPtr = found + 1;
  }
  return mapped;
}

function normalizeIpaPhoneme(p: string): string {
  return String(p ?? '').trim().replace(/^[ˈˌ]/, '').replace(/ː$/, '');
}

function detectWordRules(params: {
  slot: ScriptWordSlot;
  az: AzureWord;
  nextAz?: AzureWord;
  nextSlot?: ScriptWordSlot;
  mediumThreshold: number;
  allowTheRule: boolean;
  allowMumble: boolean;
  highOnly: boolean;
}): {
  hits: Array<{ rule: FineRuleCode; severity: 'high' | 'medium'; phonemeScore: number }>;
  theVowel?: 'i' | 'ə';
} {
  const { slot, az, nextAz, nextSlot, mediumThreshold, allowTheRule, allowMumble, highOnly } = params;
  const errType = String(az.ErrorType ?? 'None');
  if (errType !== 'None' && errType !== 'Mispronunciation') {
    return { hits: [] };
  }
  const wordScore = Number(az.AccuracyScore ?? 100);
  const phons = Array.isArray(az.Phonemes) ? az.Phonemes : [];
  const hits: Array<{ rule: FineRuleCode; severity: 'high' | 'medium'; phonemeScore: number }> = [];
  let theVowel: 'i' | 'ə' | undefined;

  // 1. Vowel-initial 'the' detection
  if (slot.norm === 'the') {
    let nextIsVowel = false;
    if (nextSlot && nextSlot.segIdx === slot.segIdx) {
      const nextPhons = Array.isArray(nextAz?.Phonemes) ? nextAz!.Phonemes : [];
      if (nextPhons.length > 0 && nextPhons[0]?.Phoneme) {
        nextIsVowel = isIpaVowelStart(nextPhons[0].Phoneme);
      } else {
        nextIsVowel = isVowelSoundFallback(nextSlot.raw);
      }
    }
    if (nextIsVowel) {
      const vPhon = phons.find((p) => {
        const n = normalizeIpaPhoneme(p.Phoneme ?? '');
        return n === 'i' || n === 'ɪ' || n === 'ə' || n === 'ʌ';
      });
      if (vPhon) {
        const vNorm = normalizeIpaPhoneme(vPhon.Phoneme ?? '');
        const vScore = Number(vPhon.AccuracyScore ?? 100);
        const top1 = normalizeIpaPhoneme(vPhon.NBestPhonemes?.[0]?.Phoneme ?? '');
        const isSchwaRef = vNorm === 'ə' || vNorm === 'ʌ';
        const isSchwaTop1 = (vNorm === 'i' || vNorm === 'ɪ') && vScore < 60 && (top1 === 'ə' || top1 === 'ʌ');
        if (isSchwaRef || isSchwaTop1) {
          theVowel = 'ə';
          if (allowTheRule && !highOnly) {
            hits.push({ rule: 'the_before_vowel', severity: 'medium', phonemeScore: vScore });
          }
        } else {
          theVowel = 'i';
        }
      }
    }
    return { hits, theVowel };
  }

  // 2. Skip function words for consonant & mumble rules
  if (FUNCTION_WORDS.has(slot.norm)) {
    return { hits: [] };
  }

  // 3. Consonant confusion rules (requires NBestPhonemes top-1 to match confused sound!)
  const seenRule = new Set<FineRuleCode>();
  for (const ph of phons) {
    const exp = normalizeIpaPhoneme(ph.Phoneme ?? '');
    const score = Number(ph.AccuracyScore ?? 100);
    if (!exp || score >= mediumThreshold) continue;
    const top1 = normalizeIpaPhoneme(ph.NBestPhonemes?.[0]?.Phoneme ?? '');
    if (!top1 || top1 === exp) continue;
    for (const rule of CONFUSION_RULES) {
      if (seenRule.has(rule.code)) continue;
      if (rule.expected.includes(exp) && rule.confused.includes(top1)) {
        const sev: 'high' | 'medium' = score < 30 ? 'high' : 'medium';
        if (highOnly && sev !== 'high') continue;
        seenRule.add(rule.code);
        hits.push({ rule: rule.code, severity: sev, phonemeScore: score });
      }
    }
  }

  // 4. Whole-word mumble rule (content word, len>=4, Mispronunciation, score<40, no consonant hit)
  if (
    allowMumble &&
    !highOnly &&
    hits.length === 0 &&
    slot.norm.length >= 4 &&
    errType === 'Mispronunciation' &&
    wordScore < 40
  ) {
    hits.push({ rule: 'mumble', severity: 'medium', phonemeScore: wordScore });
  }

  return { hits, theVowel };
}

function buildMisreadWordSet(misreadItems: MisreadItem[]): Map<number, Set<string>> {
  const bySeg = new Map<number, Set<string>>();
  for (const m of misreadItems) {
    if (m.segment_index === null || !Number.isInteger(m.segment_index)) continue;
    if (!bySeg.has(m.segment_index)) bySeg.set(m.segment_index, new Set());
    const s = bySeg.get(m.segment_index)!;
    for (const field of [m.expected, m.heard]) {
      for (const tok of String(field ?? '').split(/\s+/)) {
        const n = normalizeSimpleWord(tok.replace(/-/g, ''));
        if (n) s.add(n);
      }
    }
  }
  return bySeg;
}

export async function evaluateFinePronunciation(
  params: {
    key: string;
    region: string;
    userWav: Uint8Array;
    segments: SegmentItem[];
    spokenIndices: number[];
    rawTimings: Map<number, RawSpokenTiming>;
    misreadItems: MisreadItem[];
    modelPronRef?: ModelPronRef | null;
    mediumThreshold?: number;
    chunkTimeoutMs?: number;
    totalBudgetMs?: number;
    retryDelayMs?: number;
    signal?: AbortSignal;
  },
  fetchFn: typeof fetch = fetch,
): Promise<FinePronResult | null> {
  if (!params.key || !params.region || !params.spokenIndices.length) return null;
  const parsed = parsePcm16Mono16kWav(params.userWav);
  if (!parsed) return null;

  const spokenSet = new Set(params.spokenIndices);
  const spokenSegments = params.segments.filter((s) => spokenSet.has(s.index));
  const chunks = planUserAudioChunks(params.userWav, parsed, spokenSegments, params.rawTimings);
  if (!chunks.length) return null;

  const tStart = Date.now();
  const totalBudgetMs = params.totalBudgetMs ?? AZURE_TOTAL_BUDGET_MS;
  const mediumThreshold = params.mediumThreshold ?? 60;
  const ref = params.modelPronRef && params.modelPronRef.v === 1 ? params.modelPronRef : null;
  const highOnly = !ref;
  const misreadBySeg = buildMisreadWordSet(params.misreadItems);

  const findings: FinePronFinding[] = [];
  let evaluatedContentWords = 0;
  let completedChunks = 0;

  for (const ch of chunks) {
    if (params.signal?.aborted) break;
    const elapsed = Date.now() - tStart;
    if (elapsed >= totalBudgetMs) break;

    const wavSlice =
      ch.startSec <= 0.001 && ch.endSec >= parsed.durationSec - 0.001
        ? params.userWav
        : slicePcm16Mono16kWav(params.userWav, parsed, ch.startSec, ch.endSec);
    const refText = ch.segments.map((s) => stripMarkup(s.text)).join(' ');
    const remainingBudget = Math.max(1000, totalBudgetMs - elapsed);
    const res = await callAzurePronunciationChunk(
      {
        key: params.key,
        region: params.region,
        wavBytes: wavSlice,
        referenceText: refText,
        timeoutMs: Math.min(params.chunkTimeoutMs ?? AZURE_CHUNK_TIMEOUT_MS, remainingBudget),
        retryDelayMs: params.retryDelayMs,
        signal: params.signal,
      },
      fetchFn,
    );
    if (!res) continue;
    completedChunks++;

    const chunkDur = ch.endSec - ch.startSec;
    const slots = tokenizeSegmentWords(ch.segments);
    const mapped = mapAzureWordsToSlots(res.words, slots);

    for (const item of mapped) {
      const { slot, az, nextAz, nextSlot } = item;
      const errType = String(az.ErrorType ?? 'None');
      if (errType !== 'None' && errType !== 'Mispronunciation') continue;

      // Boundary guard (0.15s) on sliced internal cuts
      const offsetSec = Number(az.Offset ?? 0) / 10_000_000;
      const durSec = Number(az.Duration ?? 0) / 10_000_000;
      if (ch.isSlicedStart && offsetSec < AZURE_BOUNDARY_GUARD_SEC) continue;
      if (ch.isSlicedEnd && chunkDur - (offsetSec + durSec) < AZURE_BOUNDARY_GUARD_SEC) continue;

      // Skip words already flagged as misreads in the same segment
      if (misreadBySeg.get(slot.segIdx)?.has(slot.norm)) continue;

      if (!FUNCTION_WORDS.has(slot.norm)) {
        evaluatedContentWords++;
      }

      const refKey = `${slot.segIdx}:${slot.pos}`;
      const refWord = ref?.words?.[refKey];
      if (refWord && refWord.a < 60) continue; // model itself scored <60 here -> suppress all rules

      const allowTheRule = Boolean(ref && refWord?.tv === 'i');
      const { hits } = detectWordRules({
        slot,
        az,
        nextAz,
        nextSlot,
        mediumThreshold,
        allowTheRule,
        allowMumble: Boolean(ref),
        highOnly,
      });

      const refFlags = new Set(refWord?.f ?? []);
      const wordScore = Number(az.AccuracyScore ?? 100);
      const absStart = Number((ch.startSec + offsetSec).toFixed(2));
      const absEnd = Number((ch.startSec + offsetSec + durSec).toFixed(2));

      for (const h of hits) {
        if (refFlags.has(h.rule)) continue; // model had the exact same rule here -> suppress
        findings.push({
          segment_index: slot.segIdx,
          pos: slot.pos,
          word: slot.raw,
          rule: h.rule,
          severity: h.severity,
          phonemeScore: Math.round(h.phonemeScore),
          wordScore: Math.round(wordScore),
          user_start_sec: absStart,
          user_end_sec: absEnd,
        });
      }
    }
  }

  if (completedChunks === 0) return null;
  return {
    findings,
    evaluatedContentWords,
    chunks: completedChunks,
    ms: Date.now() - tStart,
    usedRef: Boolean(ref),
  };
}

export async function buildModelPronRef(
  params: {
    key: string;
    region: string;
    modelWav: Uint8Array;
    modelWavPath: string;
    segments: SegmentItem[];
    mediumThreshold?: number;
    chunkTimeoutMs?: number;
    retryDelayMs?: number;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ ref: ModelPronRef; preSuppressionFlagCount: number; chunks: number; ms: number } | null> {
  if (!params.key || !params.region || !params.segments.length) return null;
  const parsed = parsePcm16Mono16kWav(params.modelWav);
  if (!parsed) return null;
  const chunks = planModelRefChunks(params.modelWav, parsed, params.segments);
  if (!chunks.length) return null;

  const tStart = Date.now();
  const mediumThreshold = params.mediumThreshold ?? 60;
  const words: Record<string, PronRefWord> = {};
  let preSuppressionFlagCount = 0;
  let completedChunks = 0;

  for (const ch of chunks) {
    const wavSlice =
      ch.startSec <= 0.001 && ch.endSec >= parsed.durationSec - 0.001
        ? params.modelWav
        : slicePcm16Mono16kWav(params.modelWav, parsed, ch.startSec, ch.endSec);
    const refText = ch.segments.map((s) => stripMarkup(s.text)).join(' ');
    const res = await callAzurePronunciationChunk(
      {
        key: params.key,
        region: params.region,
        wavBytes: wavSlice,
        referenceText: refText,
        timeoutMs: params.chunkTimeoutMs ?? AZURE_CHUNK_TIMEOUT_MS,
        retryDelayMs: params.retryDelayMs,
      },
      fetchFn,
    );
    if (!res) continue;
    completedChunks++;

    const slots = tokenizeSegmentWords(ch.segments);
    const mapped = mapAzureWordsToSlots(res.words, slots);
    for (const item of mapped) {
      const { slot, az, nextAz, nextSlot } = item;
      const errType = String(az.ErrorType ?? 'None');
      if (errType !== 'None' && errType !== 'Mispronunciation') continue;
      const wordScore = Math.round(Number(az.AccuracyScore ?? 100));
      const { hits, theVowel } = detectWordRules({
        slot,
        az,
        nextAz,
        nextSlot,
        mediumThreshold,
        allowTheRule: false,
        allowMumble: true,
        highOnly: false,
      });
      const rules = hits.map((h) => h.rule);
      preSuppressionFlagCount += rules.length;
      if (rules.length > 0 || wordScore < 80 || theVowel) {
        const entry: PronRefWord = { a: wordScore };
        if (rules.length > 0) entry.f = rules;
        if (theVowel) entry.tv = theVowel;
        words[`${slot.segIdx}:${slot.pos}`] = entry;
      }
    }
  }

  if (completedChunks === 0) return null;
  return {
    ref: { v: 1, src: params.modelWavPath, words },
    preSuppressionFlagCount,
    chunks: completedChunks,
    ms: Date.now() - tStart,
  };
}

function findingWeight(f: FinePronFinding): number {
  if (f.rule === 'the_before_vowel') return 3;
  if (f.rule === 'mumble') return 5;
  return f.severity === 'high' ? 8 : 5;
}

function buildPronSummary(findings: FinePronFinding[]): string {
  const uniqueWords = new Set(findings.map((f) => `${f.segment_index}:${f.pos}`)).size;
  const labels: string[] = [];
  let onlyThe = true;
  for (const f of findings) {
    if (f.rule !== 'the_before_vowel') onlyThe = false;
    const lbl = RULE_TEMPLATES[f.rule].label;
    if (lbl !== '발음' && !labels.includes(lbl)) labels.push(lbl);
  }
  if (onlyThe) {
    return `모음 앞 the ${uniqueWords}곳 보완 필요`.slice(0, 24);
  }
  const topLabels = labels.filter((l) => l !== 'the').slice(0, 2);
  if (topLabels.length > 0) {
    return `${topLabels.join('·')} 소리 ${uniqueWords}곳 보완 필요`.slice(0, 24);
  }
  return `세부 발음 ${uniqueWords}곳 보완 필요`.slice(0, 24);
}

export function applyFinePron(
  evalResult: { totalScore: number; rubric: RubricItemResult[]; feedback: Record<string, unknown> },
  fine: FinePronResult | null,
  rubricSpec: RubricSpec,
): { totalScore: number; rubric: RubricItemResult[]; feedback: Record<string, unknown> } {
  if (!fine) return evalResult;

  const feedback = { ...evalResult.feedback };
  const content = { ...((feedback.content as Record<string, unknown>) ?? {}) };
  const acc = typeof content.acc === 'number' && Number.isFinite(content.acc) ? content.acc : 1;
  const verdict = String(feedback.verdict ?? 'ok');
  if (verdict !== 'ok') return evalResult;

  // 1. Word-level max weight penalty (deduplicated per word position)
  const wordMaxWeight = new Map<string, number>();
  for (const f of fine.findings) {
    const key = `${f.segment_index}:${f.pos}`;
    const w = findingWeight(f);
    wordMaxWeight.set(key, Math.max(wordMaxWeight.get(key) ?? 0, w));
  }
  let penaltyRaw = 0;
  for (const w of wordMaxWeight.values()) penaltyRaw += w;
  const density = Math.max(0.4, Math.min(1.0, Math.sqrt(10 / Math.max(1, fine.evaluatedContentWords))));
  const penalty = Math.min(30, Math.round(penaltyRaw * density));
  const fineCap = 100 - penalty;

  // 2. Recompute pronunciation rubric item & integrated total score
  const pronSpec = rubricSpec.criteria.find((c) => c.key === 'pronunciation');
  const nextRubric = evalResult.rubric.map((item) => {
    if (item.key !== 'pronunciation' || !pronSpec) return item;
    if (penalty <= 0) return item;
    const prevSim = item.similarity_pct;
    const nextSim = Math.min(prevSim, Math.round(acc * 100), fineCap);
    const nextGrade = gradeFromSimilarity(nextSim);
    const nextScore = Math.round(((pronSpec.max_score * nextSim) / 100) * 10) / 10;
    const nextSummary = fineCap < prevSim ? buildPronSummary(fine.findings) : item.summary;
    return {
      ...item,
      similarity_pct: nextSim,
      grade: nextGrade,
      score: nextScore,
      summary: nextSummary,
    };
  });
  const nextTotal = penalty > 0 ? sumRubricTotal(nextRubric, acc, false) : evalResult.totalScore;

  // 3. Select up to 2 per segment, max 6 added issues, dedup against Gemini pronunciation issues, max 12 total
  const existingIssues: SanitizedPhraseIssue[] = Array.isArray(feedback.phrase_issues)
    ? [...(feedback.phrase_issues as SanitizedPhraseIssue[])]
    : [];

  // Deduplicate findings per (segment_index, pos) keeping strongest severity then lowest phonemeScore
  const bestPerWord = new Map<string, FinePronFinding>();
  const sortedFindings = [...fine.findings].sort((a, b) => {
    const sa = a.severity === 'high' ? 0 : 1;
    const sb = b.severity === 'high' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return a.phonemeScore - b.phonemeScore;
  });
  for (const f of sortedFindings) {
    const k = `${f.segment_index}:${f.pos}`;
    if (!bestPerWord.has(k)) bestPerWord.set(k, f);
  }

  const dedupedCandidates = Array.from(bestPerWord.values()).sort((a, b) => {
    const sa = a.severity === 'high' ? 0 : 1;
    const sb = b.severity === 'high' ? 0 : 1;
    if (sa !== sb) return sa - sb;
    return a.phonemeScore - b.phonemeScore;
  });

  const addedPerSeg = new Map<number, number>();
  const addedIssues: SanitizedPhraseIssue[] = [];
  for (const f of dedupedCandidates) {
    if (addedIssues.length >= 6) break;
    const segCount = addedPerSeg.get(f.segment_index) ?? 0;
    if (segCount >= 2) continue;

    // Skip if Gemini already has a pronunciation issue on this segment containing this word
    const wNorm = normalizeSimpleWord(f.word);
    const hasGeminiDup = existingIssues.some(
      (iss) =>
        iss.segment_index === f.segment_index &&
        iss.category === 'pronunciation' &&
        normalizeSimpleWord(iss.phrase).includes(wNorm),
    );
    if (hasGeminiDup) continue;

    const tpl = RULE_TEMPLATES[f.rule];
    addedIssues.push({
      segment_index: f.segment_index,
      phrase: f.word,
      category: 'pronunciation',
      severity: f.severity,
      issue: tpl.issue,
      tip: tpl.tip,
      user_start_sec: f.user_start_sec,
      user_end_sec: f.user_end_sec,
    });
    addedPerSeg.set(f.segment_index, segCount + 1);
  }

  const mergedIssues = [...existingIssues, ...addedIssues]
    .slice(0, 12)
    .sort((a, b) => a.segment_index - b.segment_index || a.user_start_sec - b.user_start_sec);

  // Mark spoken segments with newly added pronunciation tips as 'improve'
  const addedSegSet = new Set(addedIssues.map((iss) => iss.segment_index));
  const nextAlignments: SanitizedSentenceAlignment[] = Array.isArray(feedback.sentence_alignments)
    ? (feedback.sentence_alignments as SanitizedSentenceAlignment[]).map((al) =>
        al.spoken && addedSegSet.has(al.segment_index) ? { ...al, quality: 'improve' } : al,
      )
    : [];

  content.fine_pron = {
    checked: fine.evaluatedContentWords,
    flagged: wordMaxWeight.size,
    penalty,
    ms: fine.ms,
    chunks: fine.chunks,
  } satisfies FinePronDiagnostic;

  feedback.content = content;
  feedback.phrase_issues = mergedIssues;
  if (nextAlignments.length) feedback.sentence_alignments = nextAlignments;

  return {
    totalScore: nextTotal,
    rubric: nextRubric,
    feedback,
  };
}

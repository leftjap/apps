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
  grade: 'S' | 'A' | 'B' | 'C';
  score: number;
  max_score: number;
  similarity_pct: number;
  summary: string;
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

export function validateAndSumRubric(
  rawRubric: unknown,
  rubricSpec: RubricSpec,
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

  let totalScore = 0;
  const rubric: RubricItemResult[] = [];
  for (const spec of rubricSpec.criteria) {
    const got = byKey.get(spec.key);
    if (!got) throw new Error(`Missing rubric item: ${spec.key}`);
    const grade = String(got.grade ?? '').toUpperCase();
    if (!['S', 'A', 'B', 'C'].includes(grade)) {
      throw new Error(`Invalid grade for ${spec.key}: ${grade}`);
    }
    const score = Number(got.score);
    if (!spec.scores.includes(score)) {
      throw new Error(`Invalid score for ${spec.key}: ${score} not in [${spec.scores.join(',')}]`);
    }
    const expectedForGrade = spec.grades?.[grade]?.score;
    if (typeof expectedForGrade === 'number' && expectedForGrade !== score) {
      throw new Error(`Score/grade mismatch for ${spec.key}: grade=${grade} score=${score}`);
    }
    const gradeSimBounds: Record<string, [number, number]> = {
      S: [88, 100],
      A: [72, 92],
      B: [55, 80],
      C: [25, 68],
    };
    const [minSim, maxSim] = gradeSimBounds[grade] ?? [0, 100];
    const rawSim = Number(got.similarity_pct);
    const fallbackSim = Math.round((score / Math.max(1, spec.max_score)) * 100);
    const baseSim = Number.isFinite(rawSim) ? Math.round(rawSim) : fallbackSim;
    const similarityPct = Math.max(minSim, Math.min(maxSim, baseSim));

    totalScore += score;
    rubric.push({
      key: spec.key,
      label: spec.label,
      grade: grade as 'S' | 'A' | 'B' | 'C',
      score,
      max_score: spec.max_score,
      similarity_pct: similarityPct,
      summary: String(got.summary ?? '').slice(0, 300),
    });
  }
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
  thinkingLevel?: string;
  thinkingBudget?: number;
}) {
  const allowedScoreStrings = Array.from(
    new Set(params.rubricSpec.criteria.flatMap((c) => c.scores)),
  )
    .sort((a, b) => b - a)
    .map(String);

  const rubricText = params.rubricSpec.criteria
    .map((c) => {
      const g = Object.entries(c.grades)
        .map(([k, v]) => `${k}(${v.score}): ${v.desc}`)
        .join(' | ');
      return `* ${c.key} (${c.label}, max ${c.max_score}): ${g}`;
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
  const dynamicUserAcoustic = {
    durationSec: params.clientMetrics?.durationSec,
    trimmedSec: params.clientMetrics?.trimmedDurationSec,
    pauses: params.clientMetrics?.pauseCount,
    avgPauseSec: params.clientMetrics?.avgPauseSec,
    endingDropDb: params.clientMetrics?.endingDropDb,
  };

  // Keep systemInstruction + AUDIO A prefix 100% static so Gemini Implicit Prefix Caching caches rules + rubric + AUDIO A!
  const systemText = [
    'You are a strict, accurate Grade-1 cabin PA broadcast certification examiner.',
    'Evaluate AUDIO B (USER) strictly against AUDIO A (MODEL = 100pt S standard). Accuracy and honest discrimination matter far more than politeness.',
    'STRICT CALIBRATION RULES (NO LENIENCY BIAS):',
    '- AUDIO A pacing, clear articulation, natural English stress/intonation, deliberate pauses, and poised broadcast tone are the exact 100pt S target. Identical/near-identical AUDIO B must score 95-100 (S grades, similarity_pct 95-100).',
    '- Do NOT default to B out of politeness. Grade strictly by actual gap from AUDIO A:',
    '  * S (sim 90-100): matches AUDIO A professional broadcast standard.',
    '  * A (sim 78-89): clearly near broadcast standard with only minor flaws.',
    '  * B (sim 62-77): intelligible but noticeable flat pitch, weak stress, uneven pauses, or minor slips.',
    '  * C (sim 25-61): monotone/Korean-accented pitch, mumbled/unclear words, missing stress, awkward pauses/hesitations, casual non-broadcast tone, or word omissions/misreads. Assign C without hesitation when these appear.',
    '- COMPLETE AUDIO COVERAGE: Listen to AUDIO B from 0.0s ALL THE WAY to the very end (UserAcoustic.durationSec). NEVER drop or skip trailing spoken segments!',
    '- PARTIAL RECORDING: If AUDIO B reads only a subset of segments (e.g., 1-6 lines), evaluate ONLY the spoken segments. Do NOT penalize for unspoken trailing segments and NEVER list unspoken segments in misreads, phrase_issues, or spoken_segments.',
    '- WORD-BY-WORD MISREAD AUDIT: Compare every spoken word in AUDIO B against the script text. Report ALL omitted words (e.g. missing "way"), wrong word forms (e.g. "purchase->purchasing"), dropped plural "-s" (e.g. "movies->movie"), extra inserted words, and stutters/repeats (e.g. "to the to the") in misreads.',
    '- Keep 6 categories strictly distinct: pronunciation(발음: 자음·모음 정확도), intonation(억양: 문장 높낮이 흐름), stress(강세: 단어·음절 세기), pause(끊어읽기: 쉬는 위치·길이), tone(톤: 음색·안정감·명료함), speed(속도: 말하는 빠르기).',
    '- Output ultra-concise everyday Korean (use "끊어읽기", never "휴지"):',
    '  * rubric[].summary: 1 crisp phrase, max 24 Korean chars.',
    '  * overall_comment: 1 honest sentence, max 60 Korean chars.',
    '  * spoken_segments: ALL segments actually spoken in AUDIO B (check through the very end!), with user_start_sec set to the EXACT second the first syllable of that sentence starts (skip leading silence) and user_end_sec to when its last syllable ends.',
    '  * phrase_issues: up to 5 highest-impact issues within spoken segments only (issue <= 28 chars, tip <= 30 chars).',
    '  * misreads: up to 8 concrete word errors inside spoken segments (e.g. "way 누락", "purchase→purchasing", "movies→movie"); empty array only if truly zero word errors.',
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
    maxOutputTokens: 4096,
    responseMimeType: 'application/json',
    responseSchema: {
      type: 'OBJECT',
      required: [
        'rubric',
        'overall_comment',
        'is_partial_recording',
        'spoken_segments',
        'phrase_issues',
        'misreads',
      ],
      properties: {
        rubric: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['key', 'grade', 'score', 'similarity_pct', 'summary'],
            properties: {
              key: { type: 'STRING', enum: params.rubricSpec.criteria.map((c) => c.key) },
              grade: { type: 'STRING', enum: ['S', 'A', 'B', 'C'] },
              score: { type: 'STRING', enum: allowedScoreStrings },
              similarity_pct: { type: 'INTEGER' },
              summary: { type: 'STRING', description: '한국어 24자 이내 솔직한 한 줄 평' },
            },
          },
        },
        overall_comment: { type: 'STRING', description: '한국어 60자 이내 핵심 1문장 총평' },
        is_partial_recording: { type: 'BOOLEAN' },
        spoken_segments: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            required: ['segment_index', 'quality', 'user_start_sec', 'user_end_sec'],
            properties: {
              segment_index: { type: 'INTEGER' },
              quality: { type: 'STRING', enum: ['good', 'improve'] },
              user_start_sec: { type: 'NUMBER' },
              user_end_sec: { type: 'NUMBER' },
            },
          },
        },
        phrase_issues: {
          type: 'ARRAY',
          maxItems: 5,
          items: {
            type: 'OBJECT',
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
        misreads: { type: 'ARRAY', maxItems: 8, items: { type: 'STRING' } },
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
    segmentCount: number;
    userDurationSec: number;
    deadlineMs?: number;
    retryDelayMs?: number;
    usedFileUri?: boolean;
    signal?: AbortSignal;
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ totalScore: number; rubric: RubricItemResult[]; feedback: Record<string, unknown> }> {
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
      const { totalScore, rubric } = validateAndSumRubric(parsed.rubric, params.rubricSpec);
      const allowedCats = params.rubricSpec.criteria.map((c) => c.key);

      const rawAligns = Array.isArray(parsed.spoken_segments)
        ? parsed.spoken_segments.map((s: any) => ({ ...s, spoken: true }))
        : parsed.sentence_alignments;
      const alignments = sanitizeSentenceAlignments(rawAligns, params.segmentCount, params.userDurationSec);
      const spokenAligns = alignments.filter((a) => a.spoken);
      const spokenSet = new Set(spokenAligns.map((a) => a.segment_index));
      const computedPartial =
        Boolean(parsed.is_partial_recording) ||
        (params.segmentCount > 1 && spokenAligns.length > 0 && spokenAligns.length < params.segmentCount);

      const allIssues = sanitizePhraseIssues(
        parsed.phrase_issues,
        params.segmentCount,
        params.userDurationSec,
        allowedCats,
      );
      const filteredIssues = spokenSet.size > 0
        ? allIssues.filter((iss) => spokenSet.has(iss.segment_index)).slice(0, 6)
        : allIssues.slice(0, 6);

      const rawMisreads = Array.isArray(parsed.misreads)
        ? parsed.misreads
        : Array.isArray(parsed.script_omissions)
          ? parsed.script_omissions
          : [];
      const misreads = rawMisreads
        .slice(0, 8)
        .map((s: unknown) => String(s).trim().slice(0, 140))
        .filter((s: string) => s.length > 0 && !/^#\d+\s/.test(s));

      const usage = data?.usageMetadata || {};
      const geminiMs = Date.now() - tStart;
      console.log(
        `pa-coach gemini ok: model=${params.modelId} finish=${candidate?.finishReason ?? 'UNKNOWN'} ms=${geminiMs} tok=${usage.promptTokenCount ?? 0}(cached:${usage.cachedContentTokenCount ?? 0})/${usage.candidatesTokenCount ?? 0}/${usage.thoughtsTokenCount ?? 0} spoken=${spokenAligns.length}/${params.segmentCount}`,
      );

      return {
        totalScore,
        rubric,
        feedback: {
          overall_comment: String(parsed.overall_comment ?? '').slice(0, 600),
          top_priorities: sanitizeTopPriorities(parsed.top_priorities, params.segmentCount),
          is_partial_recording: computedPartial,
          spoken_count: spokenAligns.length,
          total_segments: params.segmentCount,
          sentence_alignments: alignments,
          phrase_issues: filteredIssues,
          misreads,
          script_omissions: misreads,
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

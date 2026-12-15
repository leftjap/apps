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
  quality: 'good' | 'improve' | 'missed';
  user_start_sec: number;
  user_end_sec: number;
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
  return Array.from(byIdx.values()).sort((a, b) => a.segment_index - b.segment_index);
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
  modelWav: Uint8Array;
  userWav: Uint8Array;
  scriptText: string;
  segments: SegmentItem[];
  lang: 'en' | 'ko';
  rubricSpec: RubricSpec;
  modelMetrics: Record<string, unknown>;
  clientMetrics: Record<string, unknown>;
}) {
  const allowedScoreStrings = Array.from(
    new Set(params.rubricSpec.criteria.flatMap((c) => c.scores)),
  )
    .sort((a, b) => b - a)
    .map(String);

  const rubricText = params.rubricSpec.criteria
    .map((c) => {
      const g = Object.entries(c.grades)
        .map(([k, v]) => `  - ${k}(${v.score}): ${v.desc}`)
        .join('\n');
      return `* ${c.key} (${c.label}, max ${c.max_score}, allowed scores: ${c.scores.join('/')}):\n${g}`;
    })
    .join('\n');

  const segmentLines = (params.segments ?? [])
    .map((s) => `[#${s.index}] ${stripMarkup(s.text)}`)
    .join('\n');

  const systemPrompt = [
    'You are an expert cabin PA broadcast voice evaluator.',
    'Evaluate AUDIO B (USER) strictly against AUDIO A (MODEL) as the 100-point (grade S) reference standard.',
    'CRITICAL CALIBRATION & CATEGORY BOUNDARY RULES:',
    '- Treat AUDIO A (MODEL) pacing, calm tone, and deliberate pauses as the exact S (100-point) target.',
    '- Do NOT penalize AUDIO B for matching AUDIO A pacing or deliberate cabin PA style.',
    '- If AUDIO B matches AUDIO A closely (or is identical), score 95-100 (mostly S grades, similarity_pct 95-100).',
    '- Keep the 6 categories strictly distinct so feedback never mixes them:',
    '  * pronunciation (발음): consonant/vowel clarity, final consonants, f/p, l/r, th accuracy.',
    '  * intonation (억양): sentence-level pitch contour (rising/continuing mid-sentence, falling naturally at sentence end; avoid flat or awkward upward endings).',
    '  * stress (강세): word-level primary stress and key-word emphasis (NOT sentence pitch melody).',
    '  * pause (끊어읽기): phrasing breaks, pause placement and duration (use Objective Acoustic Metrics as evidence).',
    '  * tone (톤): voice quality, warmth, clarity, composure, and professionalism (avoid shaky, rushed, or robotic delivery).',
    '  * speed (속도): overall reading pace relative to AUDIO A (use Objective Acoustic Metrics as evidence).',
    '- Respond in natural everyday Korean for all feedback text (summaries, overall_comment, top_priorities, issue, tip). Use "끊어읽기" instead of "휴지".',
    '- For each rubric item, pick ONLY one of its allowed scores matching S/A/B/C as a string, and provide similarity_pct (integer 0-100) expressing how closely AUDIO B matches AUDIO A on that dimension.',
    '- Align EVERY numbered script segment (#0..#N-1) in sentence_alignments: give approximate user_start_sec and user_end_sec from AUDIO B only (never AUDIO A). If a segment was not spoken in AUDIO B, set spoken=false, quality="missed", user_start_sec=0, user_end_sec=0.',
    '- Set is_partial_recording=true if AUDIO B only reads a subset of the script (e.g., fewer than 60% of segments). Still evaluate the spoken portions fairly.',
    '- For each phrase_issue (focus on the most impactful 3-8 issues), reference exact segment_index and approximate user_start_sec / user_end_sec from AUDIO B only.',
    '',
    `Language: ${params.lang === 'ko' ? 'Korean (한국어)' : 'English (영어)'}`,
    '',
    'Rubric criteria:',
    rubricText,
    '',
    'Numbered Script Segments:',
    segmentLines || stripMarkup(params.scriptText),
    '',
    'Objective Acoustic Metrics (trimmed speech duration, pauses >= 0.35s, volume stability):',
    JSON.stringify({ model: params.modelMetrics ?? {}, user: params.clientMetrics ?? {} }),
  ].join('\n');

  return {
    contents: [
      {
        role: 'user',
        parts: [
          { text: systemPrompt },
          { text: 'AUDIO A = MODEL (100-point S baseline reference voice)' },
          { inlineData: { mimeType: 'audio/wav', data: encodeBase64(params.modelWav) } },
          { text: 'AUDIO B = USER (recording to evaluate against AUDIO A)' },
          { inlineData: { mimeType: 'audio/wav', data: encodeBase64(params.userWav) } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: {
        type: 'OBJECT',
        required: [
          'rubric',
          'overall_comment',
          'top_priorities',
          'phrase_issues',
          'script_omissions',
          'sentence_alignments',
          'is_partial_recording',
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
                // Gemini Schema only supports enum on STRING type; server converts & validates numerically.
                score: { type: 'STRING', enum: allowedScoreStrings },
                similarity_pct: { type: 'INTEGER' },
                summary: { type: 'STRING' },
              },
            },
          },
          overall_comment: { type: 'STRING' },
          top_priorities: { type: 'ARRAY', items: { type: 'STRING' } },
          is_partial_recording: { type: 'BOOLEAN' },
          sentence_alignments: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['segment_index', 'spoken', 'quality', 'user_start_sec', 'user_end_sec'],
              properties: {
                segment_index: { type: 'INTEGER' },
                spoken: { type: 'BOOLEAN' },
                quality: { type: 'STRING', enum: ['good', 'improve', 'missed'] },
                user_start_sec: { type: 'NUMBER' },
                user_end_sec: { type: 'NUMBER' },
              },
            },
          },
          phrase_issues: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['segment_index', 'phrase', 'category', 'severity', 'issue', 'tip', 'user_start_sec', 'user_end_sec'],
              properties: {
                segment_index: { type: 'INTEGER' },
                phrase: { type: 'STRING' },
                category: { type: 'STRING', enum: params.rubricSpec.criteria.map((c) => c.key) },
                severity: { type: 'STRING', enum: ['high', 'medium', 'low'] },
                issue: { type: 'STRING' },
                tip: { type: 'STRING' },
                user_start_sec: { type: 'NUMBER' },
                user_end_sec: { type: 'NUMBER' },
              },
            },
          },
          script_omissions: { type: 'ARRAY', items: { type: 'STRING' } },
        },
      },
    },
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
  },
  fetchFn: typeof fetch = fetch,
): Promise<{ totalScore: number; rubric: RubricItemResult[]; feedback: Record<string, unknown> }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.modelId)}:generateContent`;
  const bodyStr = JSON.stringify(params.payload);
  const deadline = Date.now() + (params.deadlineMs ?? TOTAL_EVAL_DEADLINE_MS);
  const defaultDelay = params.retryDelayMs ?? 2500;

  let lastErr: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = deadline - Date.now();
    if (attempt > 0 && remaining < MIN_RETRY_REMAINING_MS) break;
    const timeoutMs = Math.max(5_000, Math.min(115_000, remaining));
    const controller = new AbortController();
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
      return {
        totalScore,
        rubric,
        feedback: {
          overall_comment: String(parsed.overall_comment ?? '').slice(0, 1200),
          top_priorities: Array.isArray(parsed.top_priorities)
            ? parsed.top_priorities.slice(0, 5).map((s: unknown) => String(s).slice(0, 300))
            : [],
          is_partial_recording: Boolean(parsed.is_partial_recording),
          sentence_alignments: sanitizeSentenceAlignments(
            parsed.sentence_alignments,
            params.segmentCount,
            params.userDurationSec,
          ),
          phrase_issues: sanitizePhraseIssues(
            parsed.phrase_issues,
            params.segmentCount,
            params.userDurationSec,
            allowedCats,
          ),
          script_omissions: Array.isArray(parsed.script_omissions)
            ? parsed.script_omissions.slice(0, 30).map((s: unknown) => String(s).slice(0, 200))
            : [],
        },
      };
    } catch (e) {
      if (e instanceof NonRetryableError) throw e;
      lastErr = e instanceof Error ? e : new Error(String(e));
      if (attempt === 0 && deadline - Date.now() >= MIN_RETRY_REMAINING_MS) {
        if (backoffMs > 0) await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr ?? new Error('Gemini evaluation failed');
}

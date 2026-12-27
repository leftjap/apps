import { normalizeWavForScoring } from './loudness.ts';
import { assertEquals, assertExists, assertNotEquals } from 'jsr:@std/assert@1';
import { constantTimeEqual, signToken, verifyToken } from './auth.ts';
import {
  alignTranscriptToScript,
  analyzeSpeechPresence,
  buildGeminiPayload,
  callGeminiEvaluation,
  JUNK_MISREAD_RE,
  MAX_COMBINED_AUDIO_BYTES,
  MAX_SINGLE_AUDIO_BYTES,
  sanitizePhraseIssues,
  sanitizeSegments,
  sanitizeSentenceAlignments,
  validateAndSumRubric,
  validateAudioSizes,
} from './gemini.ts';
import { createHandler, type PaStore } from './handler.ts';
import {
  applyFinePron,
  buildModelPronRef,
  evaluateFinePronunciation,
  type ModelPronRef,
  parsePcm16Mono16kWav,
  planUserAudioChunks,
} from './fine_pron.ts';

const SAMPLE_RUBRIC_EN = {
  lang: 'en' as const,
  target_score: 90,
  rules_note: '',
  criteria: [
    { key: 'pronunciation', label: 'Pronunciation', max_score: 30, scores: [30, 27, 24, 21], grades: { S: { score: 30, desc: 'S' }, A: { score: 27, desc: 'A' }, B: { score: 24, desc: 'B' }, C: { score: 21, desc: 'C' } } },
    { key: 'intonation', label: 'Intonation', max_score: 15, scores: [15, 13, 11, 9], grades: { S: { score: 15, desc: 'S' }, A: { score: 13, desc: 'A' }, B: { score: 11, desc: 'B' }, C: { score: 9, desc: 'C' } } },
    { key: 'stress', label: 'Stress', max_score: 15, scores: [15, 13, 11, 9], grades: { S: { score: 15, desc: 'S' }, A: { score: 13, desc: 'A' }, B: { score: 11, desc: 'B' }, C: { score: 9, desc: 'C' } } },
    { key: 'pause', label: 'Pause', max_score: 15, scores: [15, 13, 11, 9], grades: { S: { score: 15, desc: 'S' }, A: { score: 13, desc: 'A' }, B: { score: 11, desc: 'B' }, C: { score: 9, desc: 'C' } } },
    { key: 'tone', label: 'Tone', max_score: 13, scores: [13, 11, 9, 7], grades: { S: { score: 13, desc: 'S' }, A: { score: 11, desc: 'A' }, B: { score: 9, desc: 'B' }, C: { score: 7, desc: 'C' } } },
    { key: 'speed', label: 'Speed', max_score: 12, scores: [12, 10, 8, 6], grades: { S: { score: 12, desc: 'S' }, A: { score: 10, desc: 'A' }, B: { score: 8, desc: 'B' }, C: { score: 6, desc: 'C' } } },
  ],
};

function makeFakeWav(payloadBytes = 100): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(44 + payloadBytes));
  const view = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + payloadBytes, true);
  buf.set([0x57, 0x41, 0x56, 0x45], 8);
  buf.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  buf.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, payloadBytes, true);
  return buf;
}

function makeSpeechWav(durationSec = 1.0, amp = 0.25): Uint8Array<ArrayBuffer> {
  const sr = 16000;
  const numSamples = Math.round(sr * durationSec);
  const payloadBytes = numSamples * 2;
  const buf = makeFakeWav(payloadBytes);
  const view = new DataView(buf.buffer);
  for (let i = 0; i < numSamples; i++) {
    const s = Math.round(Math.sin((2 * Math.PI * 300 * i) / sr) * amp * 32767);
    view.setInt16(44 + i * 2, s, true);
  }
  return buf;
}

function createMemoryStore(modelWavSize = 200) {
  const guard = { fail_count: 0, locked_until: null as string | null };
  const scripts = new Map<string, any>([
    [
      '10000000-0000-4000-8000-000000000001',
      {
        id: '10000000-0000-4000-8000-000000000001',
        title: 'Sample Script',
        lang: 'en',
        category: 'Boarding',
        script_text: 'Good evening everyone, / welcome to the hall.',
        segments: [{ index: 0, text: 'Good evening everyone, / welcome to the hall.', start_sec: 0, end_sec: 3.2 }],
        model_audio_path: 'models/sample.m4a',
        model_audio_mime: 'audio/mp4',
        model_wav_path: 'models/sample.wav',
        model_duration_sec: 3.2,
        model_metrics: { trimmedDurationSec: 3.0, pauseCount: 1, avgPauseSec: 0.5 },
        created_at: '2026-12-16T00:00:00Z',
      },
    ],
  ]);
  const attempts = new Map<string, any>();
  const storage = new Map<string, Uint8Array>([
    ['models/sample.wav', makeFakeWav(modelWavSize)],
    ['models/sample.m4a', new Uint8Array(128)],
  ]);

  const store: PaStore = {
    async beginAuthAttempt(_key, maxFails, lockMinutes) {
      const now = Date.now();
      if (guard.locked_until && new Date(guard.locked_until).getTime() > now) {
        return { allowed: false, fail_count: guard.fail_count, locked_until: guard.locked_until };
      }
      if (guard.locked_until && new Date(guard.locked_until).getTime() <= now) {
        guard.fail_count = 0;
        guard.locked_until = null;
      }
      guard.fail_count += 1;
      if (guard.fail_count >= maxFails) {
        guard.locked_until = new Date(now + lockMinutes * 60_000).toISOString();
      }
      return { allowed: guard.fail_count <= maxFails, fail_count: guard.fail_count, locked_until: guard.locked_until };
    },
    async resetAuthGuard() {
      guard.fail_count = 0;
      guard.locked_until = null;
    },
    async listRubrics() {
      return [SAMPLE_RUBRIC_EN];
    },
    async getRubric(lang) {
      return lang === 'en' ? SAMPLE_RUBRIC_EN : null;
    },
    async updateRubricTarget(lang, targetScore) {
      if (lang !== 'en') return null;
      SAMPLE_RUBRIC_EN.target_score = targetScore;
      return SAMPLE_RUBRIC_EN;
    },
    async listScripts() {
      return [...scripts.values()];
    },
    async getScriptAttemptStats() {
      const byScript = new Map<string, any[]>();
      for (const a of attempts.values()) {
        const arr = byScript.get(a.script_id) ?? [];
        arr.push(a);
        byScript.set(a.script_id, arr);
      }
      const out = [];
      for (const [sid, list] of byScript.entries()) {
        list.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        const top = list[0];
        out.push({
          script_id: sid,
          attempt_count: list.length,
          latest_attempt_id: top.id,
          latest_status: top.status,
          latest_total_score: top.total_score,
          latest_created_at: top.created_at,
        });
      }
      return out;
    },
    async getScript(id) {
      return scripts.get(id) ?? null;
    },
    async insertScript(row) {
      const id = row.id ?? crypto.randomUUID();
      const saved = { ...row, id, created_at: new Date().toISOString() };
      scripts.set(id, saved);
      return saved;
    },
    async updateScript(id, patch) {
      const cur = scripts.get(id);
      if (!cur) return null;
      const next = { ...cur, ...patch };
      scripts.set(id, next);
      return next;
    },
    async deleteScript(id) {
      return scripts.delete(id);
    },
    async listAttempts(scriptId) {
      const all = [...attempts.values()];
      return scriptId ? all.filter((a) => a.script_id === scriptId) : all;
    },
    async listAllAttemptPathsForScript(scriptId) {
      return [...attempts.values()].filter((a) => a.script_id === scriptId).map((a) => a.user_wav_path);
    },
    async getAttempt(id) {
      return attempts.get(id) ?? null;
    },
    async insertAttempt(row) {
      const id = row.id ?? crypto.randomUUID();
      const now = new Date().toISOString();
      const saved = { ...row, id, created_at: now, updated_at: now };
      attempts.set(id, saved);
      return saved;
    },
    async updateAttempt(id, patch) {
      const cur = attempts.get(id);
      if (!cur) return null;
      const next = { ...cur, ...patch, updated_at: patch.updated_at ?? new Date().toISOString() };
      attempts.set(id, next);
      return next;
    },
    async updateAttemptIf(id, filter, patch) {
      const cur = attempts.get(id);
      if (!cur) return null;
      if (filter.status && cur.status !== filter.status) return null;
      if (filter.notStatus && cur.status === filter.notStatus) return null;
      if (filter.updatedBefore) {
        const curTs = new Date(cur.updated_at ?? cur.created_at ?? 0).getTime();
        if (!(curTs < new Date(filter.updatedBefore).getTime())) return null;
      }
      const next = { ...cur, ...patch, updated_at: patch.updated_at ?? new Date().toISOString() };
      attempts.set(id, next);
      return next;
    },
    async deleteAttempt(id) {
      return attempts.delete(id);
    },
    async uploadObject(path, bytes) {
      storage.set(path, bytes);
    },
    async downloadObject(path) {
      return storage.get(path) ?? null;
    },
    async removeObjects(paths) {
      for (const p of paths) storage.delete(p);
    },
    async signObjectUrl(path) {
      return `https://signed.example/${path}`;
    },
  };
  return { store, attempts, storage, guard };
}

Deno.test('auth: constant-time compare and 30-day HMAC token sign/verify', async () => {
  assertEquals(await constantTimeEqual('TestCode1234', 'TestCode1234'), true);
  assertEquals(await constantTimeEqual('TestCode1234', 'TestCode1235'), false);
  assertEquals(await constantTimeEqual('short', 'much-longer-passcode'), false);

  const secret = 'test-hmac-secret-32-bytes-minimum!!';
  const now = 1_765_843_200_000;
  const { token, expiresAt } = await signToken(secret, 30, now);
  assertExists(expiresAt);
  assertEquals(await verifyToken(token, secret, now + 1000), true);
  assertEquals(await verifyToken(token + 'x', secret, now + 1000), false);
  assertEquals(await verifyToken(token, secret, now + 31 * 86_400_000), false);
});

Deno.test('auth guard: atomic pre-check blocks 5th failure with 429 and blocks 6th before compare', async () => {
  const { store } = createMemoryStore();
  const handler = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: 'hmac-secret-key-1234567890' },
  });

  for (let i = 1; i <= 4; i++) {
    const res = await handler(
      new Request('https://fn.test/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://leftjap.github.io' },
        body: JSON.stringify({ pin: 'wrong' }),
      }),
    );
    assertEquals(res.status, 401);
  }
  const fifth = await handler(
    new Request('https://fn.test/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://leftjap.github.io' },
      body: JSON.stringify({ pin: 'wrong' }),
    }),
  );
  assertEquals(fifth.status, 429);
  // Even a valid PIN is blocked while locked
  const sixth = await handler(
    new Request('https://fn.test/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://leftjap.github.io' },
      body: JSON.stringify({ pin: 'AlphaBravo99' }),
    }),
  );
  assertEquals(sixth.status, 429);
});

Deno.test('cors: allows exact PA_EXTRA_ORIGINS match alongside default origin and rejects others', async () => {
  const { store } = createMemoryStore();
  const handler = createHandler({
    store,
    env: {
      PA_ACCESS_PIN: 'AlphaBravo99',
      PA_TOKEN_SECRET: 'hmac-secret-key-1234567890',
      PA_EXTRA_ORIGINS: 'https://example.pages.dev/',
    },
  });

  const extra = await handler(
    new Request('https://fn.test/verify', {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.pages.dev' },
    }),
  );
  assertEquals(extra.headers.get('Access-Control-Allow-Origin'), 'https://example.pages.dev');

  const legacy = await handler(
    new Request('https://fn.test/verify', {
      method: 'OPTIONS',
      headers: { Origin: 'https://leftjap.github.io' },
    }),
  );
  assertEquals(legacy.headers.get('Access-Control-Allow-Origin'), 'https://leftjap.github.io');

  const evil = await handler(
    new Request('https://fn.test/verify', {
      method: 'OPTIONS',
      headers: { Origin: 'https://evil.pages.dev' },
    }),
  );
  assertEquals(evil.headers.get('Access-Control-Allow-Origin'), 'https://leftjap.github.io');
});

Deno.test('gemini: size guard rejects >6MB single or >12MB combined', () => {
  assertEquals(validateAudioSizes(3_500_000, 3_500_000).ok, true);
  assertEquals(validateAudioSizes(MAX_SINGLE_AUDIO_BYTES + 1, 1000).ok, false);
  assertEquals(validateAudioSizes(1000, MAX_SINGLE_AUDIO_BYTES + 1).ok, false);
  assertEquals(validateAudioSizes(6_000_000, MAX_COMBINED_AUDIO_BYTES - 5_999_999).ok, false);
});

Deno.test('gemini: server computes 0-100 score from similarity_pct, applies acc cap, and zeros script_mismatch', () => {
  const valid = [
    { key: 'pronunciation', similarity_pct: 90, summary: 'good' },
    { key: 'intonation', similarity_pct: 95, summary: 'great' },
    { key: 'stress', similarity_pct: 80, summary: 'ok' },
    { key: 'pause', similarity_pct: 90, summary: 'ok' },
    { key: 'tone', similarity_pct: 95, summary: 'clear' },
    { key: 'speed', similarity_pct: 90, summary: 'steady' },
  ];
  const res = validateAndSumRubric(valid, SAMPLE_RUBRIC_EN, { acc: 1, verdict: 'ok' });
  assertEquals(res.totalScore, 90);
  assertEquals(res.rubric[0].grade, 'S');
  assertEquals(res.rubric[2].grade, 'A');

  // Half-wrong sentence (acc=0.5) caps score at <= 35 even if voice sounded smooth
  const capped = validateAndSumRubric(valid, SAMPLE_RUBRIC_EN, { acc: 0.5, verdict: 'ok' });
  assertEquals(capped.totalScore <= 35, true);
  assertEquals(capped.rubric[0].similarity_pct, 50);

  // Script mismatch forces 0 and grade F
  const mismatch = validateAndSumRubric(valid, SAMPLE_RUBRIC_EN, { acc: 0, verdict: 'script_mismatch' });
  assertEquals(mismatch.totalScore, 0);
  assertEquals(mismatch.rubric.every((r) => r.grade === 'F' && r.score === 0), true);

  let threw = false;
  try {
    validateAndSumRubric(
      valid.map((r) => (r.key === 'pronunciation' ? { key: 'pronunciation', summary: 'no sim' } : r)),
      SAMPLE_RUBRIC_EN,
    );
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test('gemini: speech gate blocks silence and short clicks, passes real speech', () => {
  const silent = analyzeSpeechPresence(makeFakeWav(16000 * 2));
  assertEquals(silent.ok, false);
  assertEquals(silent.reason, 'no_speech');

  const short = analyzeSpeechPresence(makeSpeechWav(0.42, 0.25));
  assertEquals(short.ok, false);
  assertEquals(short.reason, 'too_short');

  const speech = analyzeSpeechPresence(makeSpeechWav(1.0, 0.25));
  assertEquals(speech.ok, true);
});

Deno.test('loudness: same speech at any mic level reaches the same scoring level, clicks do not block it', () => {
  const read = (b: Uint8Array) => new Int16Array(b.slice(44).buffer);
  const rms = (x: Int16Array) => 20 * Math.log10(Math.sqrt(x.reduce((a, v) => a + v * v, 0) / x.length) / 32768);
  for (const amp of [0.009, 0.05, 0.25]) {
    const raw = makeSpeechWav(2.0, amp);
    const before = raw.slice();
    const r = normalizeWavForScoring(raw);
    assertEquals(raw, before); // input is never mutated
    assertEquals(r.wav.byteLength, raw.byteLength);
    assertEquals(Math.abs(rms(read(r.wav)) + 24) < 0.2, true);
  }
  const clicked = makeSpeechWav(5.0, 0.01);
  new DataView(clicked.buffer).setInt16(44 + 16000 * 2, 32767, true);
  const c = normalizeWavForScoring(clicked);
  assertEquals(c.gainDb > 18, true);
  assertEquals(read(c.wav).reduce((a, v) => Math.max(a, Math.abs(v)), 0) <= Math.ceil(32768 * Math.pow(10, -1.5 / 20)), true);

  const tooQuiet = normalizeWavForScoring(makeSpeechWav(2.0, 0.002));
  assertEquals(tooQuiet.gainDb, 24);
  assertEquals(tooQuiet.underCompensated, true);
  assertEquals(normalizeWavForScoring(makeFakeWav(32000)).gainDb, 0);
});

Deno.test('gemini: semi-global DP alignment catches fine thank you on seg 0, wrong script, omissions, and JUNK filter', () => {
  const segs = [
    { index: 0, text: 'Good evening everyone, / welcome to the hall.', start_sec: 1.5, end_sec: 4.5 },
    { index: 1, text: "It's a great joy to share this quiet garden with you today.", start_sec: 4.5, end_sec: 8.5 },
    { index: 2, text: 'Thank you.', start_sec: 50, end_sec: 51 },
  ];

  // C: "Good evening everyone, fine thank you." -> must stay on seg 0, NOT jump to seg 2 ("Thank you.")!
  const fineTy = alignTranscriptToScript(segs, 'Good evening everyone, fine thank you.', 'en', 'en', true);
  assertEquals(fineTy.verdict, 'ok');
  assertEquals(fineTy.spokenIndices, [0]);
  assertEquals(fineTy.acc <= 0.55, true);
  assertEquals(fineTy.misreadItems.some((m) => m.segment_index === 0 && m.expected.toLowerCase().includes('welcome')), true);

  // D: completely unrelated text -> script_mismatch
  const wrong = alignTranscriptToScript(segs, 'Hello friends today the weather in Busan is very sunny and warm', 'en', 'en', true);
  assertEquals(wrong.verdict, 'script_mismatch');
  assertEquals(wrong.spokenIndices, []);

  // E: fast omissions across 3 segments -> must align to [0, 1, 2] and catch omitted words cleanly without "It's is"
  const segs3 = [
    segs[0],
    segs[1],
    { index: 2, text: 'During the show, / our local staff will be glad to guide you / around the main room.', start_sec: 8.5, end_sec: 15.5 },
    segs[2],
  ];
  const fastOmit = alignTranscriptToScript(
    segs3,
    'Good evening everyone, welcome hall. Great joy share quiet garden today. During show staff glad guide around main room.',
    'en',
    'en',
    true,
  );
  assertEquals(fastOmit.verdict, 'ok');
  assertEquals(fastOmit.spokenIndices, [0, 1, 2]);
  assertEquals(fastOmit.misreadItems.length >= 6, true);
  assertEquals(fastOmit.misreadItems.some((m) => m.expected.includes("It's is")), false);

  // Near-word accent typo ("evning", "gardn") should NOT trigger misreads
  const accent = alignTranscriptToScript(segs, 'Good evning everyone welcome to the hall. It is a great joy to share this quiet gardn with you today.', 'en', 'en', true);
  assertEquals(accent.verdict, 'ok');
  assertEquals(accent.spokenIndices, [0, 1]);
  assertEquals(accent.misreadItems.length, 0);

  // Junk misread strings filtered
  assertEquals(JUNK_MISREAD_RE.test('segment 4 이후 미녹음'), true);
  assertEquals(JUNK_MISREAD_RE.test('welcome to the hall → fine thank you'), false);
});

Deno.test('gemini: payload enforces transcript-first propertyOrdering and labels AUDIO A / AUDIO B', () => {
  const payload = buildGeminiPayload({
    modelWav: makeSpeechWav(1.0),
    userWav: makeSpeechWav(1.0),
    scriptText: 'Good morning everyone.',
    segments: [{ index: 0, text: 'Good morning everyone.', start_sec: 0, end_sec: 2 }],
    lang: 'en',
    rubricSpec: SAMPLE_RUBRIC_EN,
    modelMetrics: { trimmedDurationSec: 2.0 },
    clientMetrics: { trimmedDurationSec: 2.2 },
  });
  const schema = (payload.generationConfig as any).responseSchema;
  assertEquals(schema.propertyOrdering[0], 'speech_present');
  assertEquals(schema.propertyOrdering[1], 'heard_transcript');
  assertEquals(schema.propertyOrdering.indexOf('heard_transcript') < schema.propertyOrdering.indexOf('rubric'), true);
  assertEquals('grade' in schema.properties.rubric.items.properties, false);
  assertEquals('score' in schema.properties.rubric.items.properties, false);
  assertEquals(schema.properties.rubric.items.propertyOrdering[1], 'evidence');
  assertEquals((payload.generationConfig as any).maxOutputTokens, 8192);

  const sysText = (payload.systemInstruction as any)?.parts?.[0]?.text ?? '';
  assertEquals(sysText.includes('Rubric:'), true);
  const parts = payload.contents[0].parts;
  const textJoined = parts.filter((p: any) => p.text).map((p: any) => p.text).join('\n');
  assertEquals(textJoined.includes('AUDIO A = MODEL'), true);
  assertEquals(textJoined.includes('AUDIO B = USER'), true);
  const issueRequired = schema.properties.phrase_issues.items.required;
  assertEquals(issueRequired.includes('user_start_sec'), false);
  const inlineParts = parts.filter((p: any) => p.inlineData) as any[];
  assertEquals(inlineParts.length, 2);
  assertEquals(inlineParts[0].inlineData?.mimeType, 'audio/wav');
  assertNotEquals(inlineParts[0].inlineData?.data.length, 0);
});

Deno.test('gemini: 400 error is NOT retried; thought parts are skipped', async () => {
  let calls = 0;
  const fail400 = async () => {
    calls++;
    return new Response('bad request', { status: 400 });
  };
  let threw = false;
  try {
    await callGeminiEvaluation(
      {
        apiKey: 'k',
        modelId: 'gemini-2.5-pro',
        payload: {},
        rubricSpec: SAMPLE_RUBRIC_EN,
        segmentCount: 1,
        userDurationSec: 3,
        retryDelayMs: 0,
      },
      fail400 as typeof fetch,
    );
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
  assertEquals(calls, 1);

  const withThought = async () =>
    new Response(
      JSON.stringify({
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                { thought: true, text: 'internal reasoning not json' },
                {
                  text: JSON.stringify({
                    rubric: [
                      { key: 'pronunciation', grade: 'S', score: '30', summary: 's' },
                      { key: 'intonation', grade: 'S', score: '15', summary: 's' },
                      { key: 'stress', grade: 'S', score: '15', summary: 's' },
                      { key: 'pause', grade: 'S', score: '15', summary: 's' },
                      { key: 'tone', grade: 'S', score: '13', summary: 's' },
                      { key: 'speed', grade: 'S', score: '12', summary: 's' },
                    ],
                    overall_comment: 'ok',
                    top_priorities: [],
                    phrase_issues: [],
                    script_omissions: [],
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  const okRes = await callGeminiEvaluation(
    {
      apiKey: 'k',
      modelId: 'gemini-2.5-pro',
      payload: {},
      rubricSpec: SAMPLE_RUBRIC_EN,
      segmentCount: 1,
      userDurationSec: 3,
      retryDelayMs: 0,
    },
    withThought as typeof fetch,
  );
  assertEquals(okRes.totalScore, 100);
});

Deno.test('sanitizeSegments and sanitizePhraseIssues reject invalid types and clamp bounds', () => {
  const segs = sanitizeSegments([
    { text: 123, start_sec: 0, end_sec: 1 },
    { text: 'Valid line', start_sec: 0, end_sec: 2.5 },
    { text: 'Inverted', start_sec: 3, end_sec: 2 },
  ]);
  assertEquals(segs.length, 1);
  assertEquals(segs[0].text, 'Valid line');

  const issues = sanitizePhraseIssues(
    [
      { segment_index: 99, phrase: 'drop-oob', category: 'pronunciation', severity: 'low', issue: 'i', tip: 't', user_start_sec: 1, user_end_sec: 2 },
      { segment_index: 1, phrase: 'x', category: 'bad', severity: 'oops', issue: 'i', tip: 't', user_start_sec: -5, user_end_sec: 999, extra: 'drop' },
    ],
    2,
    10,
    ['pronunciation'],
  );
  assertEquals(issues.length, 1);
  assertEquals(issues[0].segment_index, 1);
  assertEquals(issues[0].user_start_sec, 0);
  assertEquals(issues[0].user_end_sec, 12);
  assertEquals('extra' in issues[0], false);

  const aligns = sanitizeSentenceAlignments(
    [
      { segment_index: 1, spoken: true, quality: 'improve', user_start_sec: 3.1, user_end_sec: 8.5 },
      { segment_index: 0, spoken: true, quality: 'good', user_start_sec: -1, user_end_sec: 3.0 },
      { segment_index: 5, spoken: true, quality: 'good', user_start_sec: 1, user_end_sec: 2 },
    ],
    2,
    9,
  );
  assertEquals(aligns.length, 2);
  assertEquals(aligns[0].segment_index, 0);
  assertEquals(aligns[0].user_start_sec, 0);
  assertEquals(aligns[1].segment_index, 1);
  assertEquals(aligns[1].quality, 'improve');
});

Deno.test('evaluate: acoustic_only without key, re-evaluate returns 503 without key and 409 while pending', async () => {
  const { store, attempts } = createMemoryStore();
  const secret = 'hmac-secret-key-1234567890';
  const { token } = await signToken(secret);
  const handlerNoKey = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret },
  });

  const fd = new FormData();
  fd.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd.set('client_metrics', JSON.stringify({ durationSec: 3.4 }));
  fd.set('audio', new File([makeSpeechWav(1.0)], 'recording.wav', { type: 'audio/wav' }));

  const res = await handlerNoKey(
    new Request('https://fn.test/evaluate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
      body: fd,
    }),
  );
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.status, 'acoustic_only');

  const reRes = await handlerNoKey(
    new Request(`https://fn.test/attempts/${body.attempt_id}/re-evaluate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: 'https://leftjap.github.io' },
      body: '{}',
    }),
  );
  assertEquals(reRes.status, 503);

  // Mark pending and verify 409 conflict
  attempts.get(body.attempt_id).status = 'pending';
  const handlerWithKey = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret, GEMINI_API_KEY: 'k' },
    waitUntil: () => {},
  });
  const conflictRes = await handlerWithKey(
    new Request(`https://fn.test/attempts/${body.attempt_id}/re-evaluate`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Origin: 'https://leftjap.github.io' },
      body: '{}',
    }),
  );
  assertEquals(conflictRes.status, 409);
});

Deno.test('evaluate: stale pending >3min transitions to error on GET', async () => {
  const { store, attempts } = createMemoryStore();
  const secret = 'hmac-secret-key-1234567890';
  const { token } = await signToken(secret);
  const oldIso = new Date(Date.now() - 240_000).toISOString();
  attempts.set('20000000-0000-4000-8000-000000000001', {
    id: '20000000-0000-4000-8000-000000000001',
    script_id: '10000000-0000-4000-8000-000000000001',
    status: 'pending',
    user_wav_path: 'attempts/s/a.wav',
    created_at: oldIso,
    updated_at: oldIso,
  });
  const handler = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret },
  });
  const res = await handler(
    new Request('https://fn.test/attempts/20000000-0000-4000-8000-000000000001', {
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
    }),
  );
  assertEquals(res.status, 200);
  const body = await res.json();
  assertEquals(body.attempt.status, 'error');
});

Deno.test('evaluate: rejects oversized upload >6MB with 413', async () => {
  const { store } = createMemoryStore();
  const secret = 'hmac-secret-key-1234567890';
  const { token } = await signToken(secret);
  const handler = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret },
  });
  const fd = new FormData();
  fd.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd.set('audio', new File([makeFakeWav(MAX_SINGLE_AUDIO_BYTES + 10)], 'huge.wav', { type: 'audio/wav' }));
  const res = await handler(
    new Request('https://fn.test/evaluate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
      body: fd,
    }),
  );
  assertEquals(res.status, 413);
});

Deno.test('evaluate: rejects silent WAV with 422 no_speech before calling Gemini or storing', async () => {
  const { store, attempts } = createMemoryStore();
  const secret = 'hmac-secret-key-1234567890';
  const { token } = await signToken(secret);
  let fetchCalled = 0;
  const handler = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret, GEMINI_API_KEY: 'k' },
    fetchFn: (() => {
      fetchCalled++;
      return Promise.resolve(new Response('{}'));
    }) as typeof fetch,
  });
  const fd = new FormData();
  fd.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd.set('audio', new File([makeFakeWav(32000)], 'silent.wav', { type: 'audio/wav' }));
  const res = await handler(
    new Request('https://fn.test/evaluate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
      body: fd,
    }),
  );
  assertEquals(res.status, 422);
  const body = await res.json();
  assertEquals(body.error_code, 'no_speech');
  assertEquals(fetchCalled, 0);
  assertEquals(attempts.size, 0);
});

Deno.test('speed v4: Files API caches model audio URI, strips _gemini_file from GET /scripts, and preserves static prefix order', async () => {
  const { store } = createMemoryStore();
  const secret = 'hmac-secret-key-1234567890';
  const { token } = await signToken(secret);

  let fileUploadCalls = 0;
  let geminiCalls = 0;
  const mockFetch = async (input: string | URL | Request, init?: RequestInit) => {
    const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (u.includes('/upload/v1beta/files')) {
      fileUploadCalls += 1;
      return new Response(
        JSON.stringify({
          file: {
            uri: `https://generativelanguage.googleapis.com/v1beta/files/mock-${fileUploadCalls}`,
            expirationTime: new Date(Date.now() + 48 * 3600_000).toISOString(),
          },
        }),
        { status: 200 },
      );
    }
    geminiCalls += 1;
    const reqBody = JSON.parse(String(init?.body || '{}'));
    const sysText = reqBody.systemInstruction?.parts?.[0]?.text ?? '';
    const parts = reqBody.contents[0].parts;
    // Static prefix check: Rubric in systemInstruction, ModelAcoustic in part[0], model uses fileData.fileUri, UserAcoustic is AFTER AUDIO A
    assertEquals(sysText.includes('Rubric:'), true);
    assertEquals(parts[0].text.includes('ModelAcoustic'), true);
    assertEquals(parts[0].text.includes('UserAcoustic'), false);
    assertEquals(parts[2].fileData.fileUri, 'https://generativelanguage.googleapis.com/v1beta/files/mock-1');
    assertEquals(parts[3].text.includes('UserAcoustic'), true);
    // Gemini hears the level-matched copy and is never told about mic level
    assertEquals(parts[3].text.includes('lowVolume'), false);
    const heard = Uint8Array.from(atob(parts[4].inlineData.data), (c) => c.charCodeAt(0));
    assertEquals(Math.abs(normalizeWavForScoring(heard).activeRmsDbfs + 24) < 0.5, true);

    return new Response(
      JSON.stringify({
        usageMetadata: { promptTokenCount: 1000, cachedContentTokenCount: 800, candidatesTokenCount: 120, thoughtsTokenCount: 0 },
        candidates: [
          {
            finishReason: 'STOP',
            content: {
              parts: [
                {
                  text: JSON.stringify({
                    speech_present: true,
                    heard_transcript: 'Good evening everyone, welcome to the hall.',
                    heard_lang: 'en',
                    spoken_segments: [{ segment_index: 0, quality: 'good', user_start_sec: 0, user_end_sec: 3.1 }],
                    misreads: [],
                    phrase_issues: [],
                    rubric: [
                      { key: 'pronunciation', evidence: 'clear', similarity_pct: 96, summary: '또렷함' },
                      { key: 'intonation', evidence: 'natural', similarity_pct: 95, summary: '자연스러움' },
                      { key: 'stress', evidence: 'accurate', similarity_pct: 95, summary: '정확함' },
                      { key: 'pause', evidence: 'steady', similarity_pct: 96, summary: '안정적' },
                      { key: 'tone', evidence: 'calm', similarity_pct: 95, summary: '차분함' },
                      { key: 'speed', evidence: 'even', similarity_pct: 97, summary: '적정함' },
                    ],
                    overall_comment: '매우 안정적인 발성입니다.',
                    is_partial_recording: false,
                  }),
                },
              ],
            },
          },
        ],
      }),
      { status: 200 },
    );
  };

  const bgPromises: Promise<unknown>[] = [];
  const handler = createHandler({
    store,
    env: {
      PA_ACCESS_PIN: 'AlphaBravo99',
      PA_TOKEN_SECRET: secret,
      GEMINI_API_KEY: 'test-gemini-key',
      GEMINI_THINKING_LEVEL: 'none',
      GEMINI_THINKING_BUDGET: '0',
    },
    fetchFn: mockFetch as typeof fetch,
    waitUntil: (p) => { bgPromises.push(p); },
    retryDelayMs: 0,
  });

  const quietWav = makeSpeechWav(1.5, 0.009);
  quietWav.fill(0, 44, 44 + 16000); // 0.5s lead-in silence

  // 1st evaluation uploads model WAV once via Files API and returns status=done synchronously
  const fd1 = new FormData();
  fd1.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd1.set('client_metrics', JSON.stringify({ trimmedDurationSec: 3.1 }));
  fd1.set('audio', new File([quietWav], 'r1.wav', { type: 'audio/wav' }));
  const r1 = await handler(
    new Request('https://fn.test/evaluate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
      body: fd1,
    }),
  );
  assertEquals(r1.status, 200);
  const b1 = await r1.json();
  assertEquals(b1.status, 'done');
  assertEquals(b1.attempt.total_score, 96);
  assertEquals(b1.attempt.feedback.score_version, 3);
  assertEquals(b1.attempt.feedback.timing.cached_tokens, 800);
  assertEquals(b1.attempt.feedback.content.loudness.active_rms_dbfs, -43.9);
  assertEquals(b1.attempt.feedback.warnings, []);
  assertEquals(new Uint8Array((await store.downloadObject(b1.attempt.user_wav_path))!), quietWav);
  assertEquals(fileUploadCalls, 1);

  // 2nd evaluation hits warm Files API cache -> 0 additional uploads!
  const fd2 = new FormData();
  fd2.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd2.set('client_metrics', JSON.stringify({ trimmedDurationSec: 3.0 }));
  fd2.set('audio', new File([makeSpeechWav(1.0)], 'r2.wav', { type: 'audio/wav' }));
  const r2 = await handler(
    new Request('https://fn.test/evaluate', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
      body: fd2,
    }),
  );
  assertEquals(r2.status, 200);
  const b2 = await r2.json();
  assertEquals(b2.status, 'done');
  assertEquals(b2.attempt.feedback.timing.file_cache, 'mem');
  assertEquals(fileUploadCalls, 1);
  assertEquals(geminiCalls, 2);

  await Promise.allSettled(bgPromises);

  // GET /scripts must strip internal _gemini_file before returning to client
  const listRes = await handler(
    new Request('https://fn.test/scripts', {
      headers: { Authorization: `Bearer ${token}`, Origin: 'https://leftjap.github.io' },
    }),
  );
  const listBody = await listRes.json();
  assertEquals('_gemini_file' in (listBody.scripts[0].model_metrics ?? {}), false);
});

function makeSegmentedSpeechWav(durationSec: number, silenceWindows: Array<[number, number]> = [], sampleRate = 16000): Uint8Array {
  const n = Math.round(durationSec * sampleRate);
  const pcmLen = n * 2;
  const buf = new Uint8Array(44 + pcmLen);
  const v = new DataView(buf.buffer);
  buf.set([0x52, 0x49, 0x46, 0x46], 0);
  v.setUint32(4, 36 + pcmLen, true);
  buf.set([0x57, 0x41, 0x56, 0x45], 8);
  buf.set([0x66, 0x6d, 0x74, 0x20], 12);
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  buf.set([0x64, 0x61, 0x74, 0x61], 36);
  v.setUint32(40, pcmLen, true);
  for (let i = 0; i < n; i++) {
    const t = i / sampleRate;
    const isSilent = silenceWindows.some(([a, b]) => t >= a && t <= b);
    const val = isSilent ? 0 : Math.round(Math.sin(2 * Math.PI * 330 * t) * 7000);
    v.setInt16(44 + i * 2, val, true);
  }
  return buf;
}

Deno.test('fine_pron: consonant confusion top-1, clean pass, function word / Omission / Insertion exclusions', async () => {
  const segs = [{ index: 0, text: 'Verify the orange folder from seven rivers.', start_sec: 0, end_sec: 4.5 }];
  const wav = makeSegmentedSpeechWav(4.5);
  const ref: ModelPronRef = { v: 1, src: 'models/m.wav', words: { '0:1': { a: 95, tv: 'i' } } };
  const mockFetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          NBest: [
            {
              AccuracyScore: 86,
              Words: [
                // real v->b (<30 high)
                {
                  Word: 'Verify',
                  Offset: 1_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 88,
                  ErrorType: 'None',
                  Phonemes: [
                    { Phoneme: 'v', AccuracyScore: 18, NBestPhonemes: [{ Phoneme: 'b', Score: 92 }, { Phoneme: 'v', Score: 18 }] },
                    { Phoneme: 'ɛ', AccuracyScore: 95, NBestPhonemes: [{ Phoneme: 'ɛ', Score: 95 }] },
                  ],
                },
                // clean the (i)
                {
                  Word: 'the',
                  Offset: 5_000_000,
                  Duration: 2_000_000,
                  AccuracyScore: 94,
                  ErrorType: 'None',
                  Phonemes: [
                    { Phoneme: 'ð', AccuracyScore: 96, NBestPhonemes: [{ Phoneme: 'ð', Score: 96 }] },
                    { Phoneme: 'i', AccuracyScore: 78, NBestPhonemes: [{ Phoneme: 'i', Score: 78 }] },
                  ],
                },
                // orange (vowel start, low score 76 but top-1 is ORIGINAL ɹ -> MUST NOT flag!)
                {
                  Word: 'orange',
                  Offset: 7_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 90,
                  ErrorType: 'None',
                  Phonemes: [
                    { Phoneme: 'ɔ', AccuracyScore: 92, NBestPhonemes: [{ Phoneme: 'ɔ', Score: 92 }] },
                    { Phoneme: 'ɹ', AccuracyScore: 76, NBestPhonemes: [{ Phoneme: 'ɹ', Score: 76 }, { Phoneme: 'l', Score: 12 }] },
                  ],
                },
                // Insertion -> ignored
                {
                  Word: 'uh',
                  Offset: 11_000_000,
                  Duration: 1_000_000,
                  AccuracyScore: 10,
                  ErrorType: 'Insertion',
                  Phonemes: [{ Phoneme: 'f', AccuracyScore: 5, NBestPhonemes: [{ Phoneme: 'p', Score: 90 }] }],
                },
                // Omission -> ignored
                {
                  Word: 'folder',
                  Offset: 12_000_000,
                  Duration: 0,
                  AccuracyScore: 0,
                  ErrorType: 'Omission',
                  Phonemes: [{ Phoneme: 'f', AccuracyScore: 0, NBestPhonemes: [{ Phoneme: 'p', Score: 90 }] }],
                },
                // Function word 'from' with low f->p -> excluded by function word list
                {
                  Word: 'from',
                  Offset: 13_000_000,
                  Duration: 2_000_000,
                  AccuracyScore: 40,
                  ErrorType: 'Mispronunciation',
                  Phonemes: [{ Phoneme: 'f', AccuracyScore: 15, NBestPhonemes: [{ Phoneme: 'p', Score: 85 }] }],
                },
                // Clean content words
                {
                  Word: 'seven',
                  Offset: 15_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 96,
                  ErrorType: 'None',
                  Phonemes: [{ Phoneme: 'v', AccuracyScore: 95, NBestPhonemes: [{ Phoneme: 'v', Score: 95 }] }],
                },
                {
                  Word: 'rivers',
                  Offset: 20_000_000,
                  Duration: 5_000_000,
                  AccuracyScore: 92,
                  ErrorType: 'None',
                  Phonemes: [{ Phoneme: 'ɹ', AccuracyScore: 55, NBestPhonemes: [{ Phoneme: 'ɹ', Score: 55 }] }],
                },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
    );

  const res = await evaluateFinePronunciation(
    {
      key: 'k',
      region: 'koreacentral',
      userWav: wav,
      segments: segs,
      spokenIndices: [0],
      rawTimings: new Map([[0, { start: 0, end: 4.5, fallback: false }]]),
      misreadItems: [],
      modelPronRef: ref,
      retryDelayMs: 0,
    },
    mockFetch as typeof fetch,
  );
  assertExists(res);
  assertEquals(res.findings.length, 1);
  assertEquals(res.findings[0].word, 'Verify');
  assertEquals(res.findings[0].rule, 'v_to_b');
  assertEquals(res.findings[0].severity, 'high');
});

Deno.test('fine_pron: the_before_vowel requires vowel phoneme + ref tv=i, skips j-glide and missing ref', async () => {
  const segs = [{ index: 0, text: 'Check the apple and the unit today.', start_sec: 0, end_sec: 4.0 }];
  const wav = makeSegmentedSpeechWav(4.0);
  const makeAz = () =>
    new Response(
      JSON.stringify({
        NBest: [
          {
            AccuracyScore: 92,
            Words: [
              { Word: 'Check', Offset: 1_000_000, Duration: 3_000_000, AccuracyScore: 98, ErrorType: 'None', Phonemes: [{ Phoneme: 'tʃ', AccuracyScore: 98 }] },
              // 'the' before 'apple' pronounced ə -> should flag ONLY when ref tv='i'
              {
                Word: 'the',
                Offset: 4_000_000,
                Duration: 2_000_000,
                AccuracyScore: 80,
                ErrorType: 'None',
                Phonemes: [
                  { Phoneme: 'ð', AccuracyScore: 80, NBestPhonemes: [{ Phoneme: 'ð', Score: 80 }] },
                  { Phoneme: 'ə', AccuracyScore: 50, NBestPhonemes: [{ Phoneme: 'ə', Score: 50 }] },
                ],
              },
              { Word: 'apple', Offset: 6_000_000, Duration: 3_000_000, AccuracyScore: 96, ErrorType: 'None', Phonemes: [{ Phoneme: 'æ', AccuracyScore: 96 }] },
              { Word: 'and', Offset: 9_000_000, Duration: 2_000_000, AccuracyScore: 95, ErrorType: 'None', Phonemes: [{ Phoneme: 'æ', AccuracyScore: 95 }] },
              // 'the' before 'unit' (starts with glide j!) -> MUST NOT flag even with ə!
              {
                Word: 'the',
                Offset: 11_000_000,
                Duration: 2_000_000,
                AccuracyScore: 92,
                ErrorType: 'None',
                Phonemes: [
                  { Phoneme: 'ð', AccuracyScore: 92 },
                  { Phoneme: 'ə', AccuracyScore: 92 },
                ],
              },
              { Word: 'unit', Offset: 13_000_000, Duration: 3_000_000, AccuracyScore: 97, ErrorType: 'None', Phonemes: [{ Phoneme: 'j', AccuracyScore: 97 }, { Phoneme: 'u', AccuracyScore: 97 }] },
              { Word: 'today', Offset: 16_000_000, Duration: 3_000_000, AccuracyScore: 96, ErrorType: 'None', Phonemes: [{ Phoneme: 't', AccuracyScore: 96 }] },
            ],
          },
        ],
      }),
      { status: 200 },
    );

  // With ref tv='i' at 0:1 and 0:4
  const withRef = await evaluateFinePronunciation(
    {
      key: 'k',
      region: 'koreacentral',
      userWav: wav,
      segments: segs,
      spokenIndices: [0],
      rawTimings: new Map([[0, { start: 0, end: 4.0, fallback: false }]]),
      misreadItems: [],
      modelPronRef: { v: 1, src: 'm.wav', words: { '0:1': { a: 94, tv: 'i' }, '0:4': { a: 94, tv: 'i' } } },
      retryDelayMs: 0,
    },
    (() => Promise.resolve(makeAz())) as typeof fetch,
  );
  assertExists(withRef);
  assertEquals(withRef.findings.length, 1);
  assertEquals(withRef.findings[0].pos, 1);
  assertEquals(withRef.findings[0].rule, 'the_before_vowel');

  // Without ref -> the rule MUST be disabled
  const noRef = await evaluateFinePronunciation(
    {
      key: 'k',
      region: 'koreacentral',
      userWav: wav,
      segments: segs,
      spokenIndices: [0],
      rawTimings: new Map([[0, { start: 0, end: 4.0, fallback: false }]]),
      misreadItems: [],
      modelPronRef: null,
      retryDelayMs: 0,
    },
    (() => Promise.resolve(makeAz())) as typeof fetch,
  );
  assertExists(noRef);
  assertEquals(noRef.findings.length, 0);
});

Deno.test('fine_pron: reference suppression & misread_items exclusion', async () => {
  const segs = [{ index: 0, text: 'Fresh velvet ribbon.', start_sec: 0, end_sec: 3.0 }];
  const wav = makeSegmentedSpeechWav(3.0);
  const mockFetch = () =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          NBest: [
            {
              AccuracyScore: 70,
              Words: [
                {
                  Word: 'Fresh',
                  Offset: 1_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 45,
                  ErrorType: 'Mispronunciation',
                  Phonemes: [{ Phoneme: 'f', AccuracyScore: 20, NBestPhonemes: [{ Phoneme: 'p', Score: 88 }] }],
                },
                {
                  Word: 'velvet',
                  Offset: 5_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 55,
                  ErrorType: 'Mispronunciation',
                  Phonemes: [{ Phoneme: 'v', AccuracyScore: 22, NBestPhonemes: [{ Phoneme: 'b', Score: 90 }] }],
                },
                {
                  Word: 'ribbon',
                  Offset: 9_000_000,
                  Duration: 4_000_000,
                  AccuracyScore: 50,
                  ErrorType: 'Mispronunciation',
                  Phonemes: [{ Phoneme: 'ɹ', AccuracyScore: 15, NBestPhonemes: [{ Phoneme: 'l', Score: 91 }] }],
                },
              ],
            },
          ],
        }),
        { status: 200 },
      ),
    );

  // 'Fresh' (0:0) suppressed by ref f=['f_to_p'], 'velvet' (0:1) excluded by misread_items -> ONLY 'ribbon' remains!
  const res = await evaluateFinePronunciation(
    {
      key: 'k',
      region: 'koreacentral',
      userWav: wav,
      segments: segs,
      spokenIndices: [0],
      rawTimings: new Map([[0, { start: 0, end: 3.0, fallback: false }]]),
      misreadItems: [{ segment_index: 0, expected: 'velvet', heard: 'basket', kind: 'sub' }],
      modelPronRef: { v: 1, src: 'm.wav', words: { '0:0': { a: 72, f: ['f_to_p'] } } },
      retryDelayMs: 0,
    },
    mockFetch as typeof fetch,
  );
  assertExists(res);
  assertEquals(res.findings.length, 1);
  assertEquals(res.findings[0].word, 'ribbon');
});

Deno.test('fine_pron: merge caps (2/seg, 6 added, 12 total), Gemini dedup, integrated scoring, and clean Korean strings', () => {
  const baseRubric = SAMPLE_RUBRIC_EN.criteria.map((c) => ({
    key: c.key,
    label: c.label,
    grade: 'S' as const,
    score: c.max_score,
    max_score: c.max_score,
    similarity_pct: 96,
    summary: '또렷함',
  }));
  const baseEval = {
    totalScore: 96,
    rubric: baseRubric,
    feedback: {
      verdict: 'ok',
      content: { acc: 1 },
      sentence_alignments: [
        { segment_index: 0, spoken: true, quality: 'good', user_start_sec: 0, user_end_sec: 4 },
        { segment_index: 1, spoken: true, quality: 'good', user_start_sec: 4, user_end_sec: 8 },
        { segment_index: 2, spoken: true, quality: 'good', user_start_sec: 8, user_end_sec: 12 },
        { segment_index: 3, spoken: true, quality: 'good', user_start_sec: 12, user_end_sec: 16 },
      ],
      phrase_issues: [
        // Gemini already commented on 'folder' in seg 0 -> must dedup!
        { segment_index: 0, phrase: 'orange folder', category: 'pronunciation', severity: 'medium', issue: '발음 약함', tip: '또렷하게', user_start_sec: 1, user_end_sec: 2 },
        { segment_index: 0, phrase: 'tone issue', category: 'tone', severity: 'low', issue: '톤 낮음', tip: '밝게', user_start_sec: 2, user_end_sec: 3 },
      ],
    },
  };

  // 1) Zero findings -> score untouched
  const zeroOut = applyFinePron(baseEval, { findings: [], evaluatedContentWords: 10, chunks: 1, ms: 900, usedRef: true }, SAMPLE_RUBRIC_EN);
  assertEquals(zeroOut.totalScore, 96);
  assertEquals(zeroOut.rubric[0].similarity_pct, 96);

  // 2) Multiple findings across 4 segments: seg 0 has 3 findings (1 dup 'folder' + 2 kept), seg 1 has 3 (cap 2), seg 2 has 2, seg 3 has 2 -> added capped at 6!
  const findings = [
    { segment_index: 0, pos: 0, word: 'folder', rule: 'f_to_p' as const, severity: 'high' as const, phonemeScore: 10, wordScore: 40, user_start_sec: 1.0, user_end_sec: 1.5 },
    { segment_index: 0, pos: 1, word: 'velvet', rule: 'v_to_b' as const, severity: 'high' as const, phonemeScore: 15, wordScore: 55, user_start_sec: 1.6, user_end_sec: 2.0 },
    { segment_index: 0, pos: 2, word: 'river', rule: 'r_to_l' as const, severity: 'high' as const, phonemeScore: 18, wordScore: 50, user_start_sec: 2.1, user_end_sec: 2.5 },
    { segment_index: 0, pos: 3, word: 'lemon', rule: 'l_to_r' as const, severity: 'medium' as const, phonemeScore: 40, wordScore: 70, user_start_sec: 2.6, user_end_sec: 3.0 },
    { segment_index: 1, pos: 0, word: 'think', rule: 'th_to_s' as const, severity: 'high' as const, phonemeScore: 20, wordScore: 50, user_start_sec: 4.5, user_end_sec: 5.0 },
    { segment_index: 1, pos: 1, word: 'zebra', rule: 'z_to_dj' as const, severity: 'high' as const, phonemeScore: 22, wordScore: 55, user_start_sec: 5.1, user_end_sec: 5.5 },
    { segment_index: 1, pos: 2, word: 'sugar', rule: 'sh_to_s' as const, severity: 'medium' as const, phonemeScore: 45, wordScore: 70, user_start_sec: 5.6, user_end_sec: 6.0 },
    { segment_index: 2, pos: 0, word: 'the', rule: 'the_before_vowel' as const, severity: 'medium' as const, phonemeScore: 40, wordScore: 80, user_start_sec: 8.5, user_end_sec: 8.8 },
    { segment_index: 2, pos: 1, word: 'garden', rule: 'er_to_l' as const, severity: 'medium' as const, phonemeScore: 42, wordScore: 68, user_start_sec: 9.0, user_end_sec: 9.5 },
    { segment_index: 3, pos: 0, word: 'blanket', rule: 'mumble' as const, severity: 'medium' as const, phonemeScore: 30, wordScore: 30, user_start_sec: 12.5, user_end_sec: 13.0 },
  ];
  const merged = applyFinePron(baseEval, { findings, evaluatedContentWords: 10, chunks: 1, ms: 1200, usedRef: true }, SAMPLE_RUBRIC_EN);
  const issues = merged.feedback.phrase_issues as Array<{ segment_index: number; phrase: string; issue: string; tip: string }>;
  // 2 existing + max 6 added = 8 total (<= 12)
  assertEquals(issues.length, 8);
  // 'folder' was NOT duplicated
  assertEquals(issues.filter((x) => x.phrase === 'folder').length, 0);
  // Fine cap capped at 30 penalty -> pron_sim = 70, score = 21 (was 30), totalScore drops by 9 (21+15+15+15+15+10 = 91)
  assertEquals(merged.rubric[0].similarity_pct, 70);
  assertEquals(merged.rubric[0].grade, 'B');
  assertEquals(merged.totalScore, 91);

  // Zero provider name or raw IPA in any user-facing string!
  const forbiddenRe = /azure|[ɹðθʃʒŋəʌɪʊɝɚ]/i;
  assertEquals(forbiddenRe.test(merged.rubric[0].summary), false);
  for (const iss of issues) {
    assertEquals(forbiddenRe.test(iss.issue), false);
    assertEquals(forbiddenRe.test(iss.tip), false);
  }
});

Deno.test('fine_pron: chunking (<=26s single, >26s silence-snap no padding, 0.15s boundary guard, fallback skip)', async () => {
  // 1) <=26s -> single chunk without slicing
  const shortWav = makeSegmentedSpeechWav(18.0);
  const shortParsed = parsePcm16Mono16kWav(shortWav)!;
  const shortSegs = [
    { index: 0, text: 'Alpha beta.', start_sec: 0, end_sec: 8 },
    { index: 1, text: 'Gamma delta.', start_sec: 8, end_sec: 18 },
  ];
  const shortPlans = planUserAudioChunks(shortWav, shortParsed, shortSegs, new Map());
  assertEquals(shortPlans.length, 1);
  assertEquals(shortPlans[0].isSlicedStart, false);
  assertEquals(shortPlans[0].isSlicedEnd, false);

  // 2) >26s (34s) with silence ONLY at 18.0-18.6s -> must cut inside [18.0, 18.6] with zero padding
  const longWav = makeSegmentedSpeechWav(34.0, [[18.0, 18.6]]);
  const longParsed = parsePcm16Mono16kWav(longWav)!;
  const longSegs = [
    { index: 0, text: 'First sentence.', start_sec: 0, end_sec: 18 },
    { index: 1, text: 'Second sentence.', start_sec: 18.5, end_sec: 34 },
  ];
  const rawTimings = new Map([
    [0, { start: 0.2, end: 18.1, fallback: false }],
    [1, { start: 18.5, end: 33.8, fallback: false }],
  ]);
  const longPlans = planUserAudioChunks(longWav, longParsed, longSegs, rawTimings);
  assertEquals(longPlans.length, 2);
  assertEquals(longPlans[0].startSec, 0);
  assertEquals(longPlans[0].endSec >= 18.0 && longPlans[0].endSec <= 18.6, true);
  assertEquals(longPlans[1].startSec, longPlans[0].endSec); // zero padding overlap!
  assertEquals(longPlans[1].endSec, 34);

  // 3) Fallback timing present on >26s -> skip Azure completely
  const fbPlans = planUserAudioChunks(
    longWav,
    longParsed,
    longSegs,
    new Map([
      [0, { start: 0, end: 17, fallback: true }],
      [1, { start: 17, end: 34, fallback: false }],
    ]),
  );
  assertEquals(fbPlans.length, 0);

  // 4) Boundary guard: word within 0.15s of internal cut is ignored; max concurrency === 1
  let active = 0;
  let maxConcurrent = 0;
  const mockFetch = async () => {
    active++;
    if (active > maxConcurrent) maxConcurrent = active;
    await new Promise((r) => setTimeout(r, 5));
    active--;
    return new Response(
      JSON.stringify({
        NBest: [
          {
            AccuracyScore: 80,
            Words: [
              // 0.05s from start of chunk 2 -> must be ignored on sliced chunk 2!
              {
                Word: 'Second',
                Offset: 500_000,
                Duration: 1_500_000,
                AccuracyScore: 40,
                ErrorType: 'Mispronunciation',
                Phonemes: [{ Phoneme: 'f', AccuracyScore: 10, NBestPhonemes: [{ Phoneme: 'p', Score: 90 }] }],
              },
              {
                Word: 'First',
                Offset: 5_000_000,
                Duration: 3_000_000,
                AccuracyScore: 50,
                ErrorType: 'Mispronunciation',
                Phonemes: [{ Phoneme: 'f', AccuracyScore: 12, NBestPhonemes: [{ Phoneme: 'p', Score: 92 }] }],
              },
            ],
          },
        ],
      }),
      { status: 200 },
    );
  };
  const res = await evaluateFinePronunciation(
    {
      key: 'k',
      region: 'koreacentral',
      userWav: longWav,
      segments: longSegs,
      spokenIndices: [0, 1],
      rawTimings,
      misreadItems: [],
      modelPronRef: null,
      retryDelayMs: 0,
    },
    mockFetch as typeof fetch,
  );
  assertExists(res);
  assertEquals(res.chunks, 2);
  assertEquals(maxConcurrent, 1);
  // Chunk 1 ('First' at 0.5s, non-sliced start) kept; Chunk 2 ('Second' at 0.05s from sliced start) guarded out!
  assertEquals(res.findings.length, 1);
  assertEquals(res.findings[0].word, 'First');
});

Deno.test('fine_pron: fail-open on missing key, ko, 48kHz WAV, double 429, timeout, 500 + strips _pron_ref', async () => {
  const segs = [{ index: 0, text: 'Fresh apple.', start_sec: 0, end_sec: 2.0 }];
  const wav16 = makeSegmentedSpeechWav(2.0, [], 16000);
  const wav48 = makeSegmentedSpeechWav(2.0, [], 48000);
  const timings = new Map([[0, { start: 0, end: 2.0, fallback: false }]]);

  // Missing key -> null
  assertEquals(
    await evaluateFinePronunciation({ key: '', region: 'r', userWav: wav16, segments: segs, spokenIndices: [0], rawTimings: timings, misreadItems: [] }),
    null,
  );
  // 48kHz WAV -> null
  assertEquals(
    await evaluateFinePronunciation({ key: 'k', region: 'r', userWav: wav48, segments: segs, spokenIndices: [0], rawTimings: timings, misreadItems: [] }),
    null,
  );
  // Double 429 -> retries once then null
  let calls429 = 0;
  const res429 = await evaluateFinePronunciation(
    { key: 'k', region: 'r', userWav: wav16, segments: segs, spokenIndices: [0], rawTimings: timings, misreadItems: [], retryDelayMs: 0 },
    (() => {
      calls429++;
      return Promise.resolve(new Response('rate limited', { status: 429 }));
    }) as typeof fetch,
  );
  assertEquals(calls429, 2);
  assertEquals(res429, null);

  // HTTP 500 -> null
  const res500 = await evaluateFinePronunciation(
    { key: 'k', region: 'r', userWav: wav16, segments: segs, spokenIndices: [0], rawTimings: timings, misreadItems: [], retryDelayMs: 0 },
    (() => Promise.resolve(new Response('err', { status: 500 }))) as typeof fetch,
  );
  assertEquals(res500, null);

  // Timeout -> null
  const resTimeout = await evaluateFinePronunciation(
    { key: 'k', region: 'r', userWav: wav16, segments: segs, spokenIndices: [0], rawTimings: timings, misreadItems: [], chunkTimeoutMs: 20, retryDelayMs: 0 },
    ((_u: unknown, init?: RequestInit) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      })) as typeof fetch,
  );
  assertEquals(resTimeout, null);

  // buildModelPronRef builds compact ref & GET /scripts strips _pron_ref while PATCH preserves it
  const built = await buildModelPronRef(
    {
      key: 'k',
      region: 'r',
      modelWav: wav16,
      modelWavPath: 'models/m.wav',
      segments: segs,
      retryDelayMs: 0,
    },
    (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({
            NBest: [
              {
                Words: [
                  { Word: 'Fresh', AccuracyScore: 95, ErrorType: 'None', Phonemes: [{ Phoneme: 'f', AccuracyScore: 95 }] },
                  { Word: 'apple', AccuracyScore: 96, ErrorType: 'None', Phonemes: [{ Phoneme: 'æ', AccuracyScore: 96 }] },
                ],
              },
            ],
          }),
          { status: 200 },
        ),
      )) as typeof fetch,
  );
  assertExists(built);
  assertEquals(built.ref.v, 1);
  assertEquals(built.ref.src, 'models/m.wav');
  assertEquals(built.preSuppressionFlagCount, 0);

  // Verify GET /scripts strips _pron_ref and PATCH /scripts/:id preserves _pron_ref
  const { store } = createMemoryStore();
  const sRow = await store.getScript('10000000-0000-4000-8000-000000000001');
  await store.updateScript(sRow.id, { model_metrics: { durationSec: 3.2, _pron_ref: built.ref } });
  const secret = 'test-secret-pron-ref';
  const { token } = await signToken(secret, 30);
  const handler = createHandler({
    store,
    env: { PA_ACCESS_PIN: 'AlphaBravo99', PA_TOKEN_SECRET: secret },
  });
  const listRes = await handler(new Request('https://fn.test/scripts', { headers: { Authorization: `Bearer ${token}` } }));
  const listBody = await listRes.json();
  assertEquals('_pron_ref' in (listBody.scripts[0].model_metrics ?? {}), false);

  const patchRes = await handler(
    new Request(`https://fn.test/scripts/${sRow.id}`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model_metrics: { durationSec: 3.5 } }),
    }),
  );
  assertEquals(patchRes.status, 200);
  const savedAfterPatch = await store.getScript(sRow.id);
  assertEquals(savedAfterPatch.model_metrics._pron_ref?.v, 1);
});

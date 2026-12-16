import { assertEquals, assertExists, assertNotEquals } from 'jsr:@std/assert@1';
import { constantTimeEqual, signToken, verifyToken } from './auth.ts';
import {
  buildGeminiPayload,
  callGeminiEvaluation,
  MAX_COMBINED_AUDIO_BYTES,
  MAX_SINGLE_AUDIO_BYTES,
  sanitizePhraseIssues,
  sanitizeSegments,
  sanitizeSentenceAlignments,
  validateAndSumRubric,
  validateAudioSizes,
} from './gemini.ts';
import { createHandler, type PaStore } from './handler.ts';

const SAMPLE_RUBRIC_EN = {
  lang: 'en' as const,
  target_score: 90,
  rules_note: '',
  criteria: [
    { key: 'pronunciation', label: '01. Pronunciation', max_score: 20, scores: [20, 18, 16, 14], grades: { S: { score: 20, desc: 'S' }, A: { score: 18, desc: 'A' }, B: { score: 16, desc: 'B' }, C: { score: 14, desc: 'C' } } },
    { key: 'intonation', label: '02. Intonation', max_score: 20, scores: [20, 18, 16, 14], grades: { S: { score: 20, desc: 'S' }, A: { score: 18, desc: 'A' }, B: { score: 16, desc: 'B' }, C: { score: 14, desc: 'C' } } },
    { key: 'stress', label: '03. Stress/Accent', max_score: 20, scores: [20, 18, 16, 14], grades: { S: { score: 20, desc: 'S' }, A: { score: 18, desc: 'A' }, B: { score: 16, desc: 'B' }, C: { score: 14, desc: 'C' } } },
    { key: 'pause', label: '04. Pause', max_score: 20, scores: [20, 18, 16, 14], grades: { S: { score: 20, desc: 'S' }, A: { score: 18, desc: 'A' }, B: { score: 16, desc: 'B' }, C: { score: 14, desc: 'C' } } },
    { key: 'tone', label: '05. Tone', max_score: 10, scores: [10, 9, 8, 7], grades: { S: { score: 10, desc: 'S' }, A: { score: 9, desc: 'A' }, B: { score: 8, desc: 'B' }, C: { score: 7, desc: 'C' } } },
    { key: 'speed', label: '06. Speed', max_score: 10, scores: [10, 9, 8, 7], grades: { S: { score: 10, desc: 'S' }, A: { score: 9, desc: 'A' }, B: { score: 8, desc: 'B' }, C: { score: 7, desc: 'C' } } },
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
        script_text: 'Ladies and gentlemen, / welcome aboard.',
        segments: [{ index: 0, text: 'Ladies and gentlemen, / welcome aboard.', start_sec: 0, end_sec: 3.2 }],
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

Deno.test('gemini: size guard rejects >6MB single or >12MB combined', () => {
  assertEquals(validateAudioSizes(3_500_000, 3_500_000).ok, true);
  assertEquals(validateAudioSizes(MAX_SINGLE_AUDIO_BYTES + 1, 1000).ok, false);
  assertEquals(validateAudioSizes(1000, MAX_SINGLE_AUDIO_BYTES + 1).ok, false);
  assertEquals(validateAudioSizes(6_000_000, MAX_COMBINED_AUDIO_BYTES - 5_999_999).ok, false);
});

Deno.test('gemini: server recomputes total_score and accepts STRING enum scores', () => {
  const valid = [
    { key: 'pronunciation', grade: 'A', score: '18', summary: 'good' },
    { key: 'intonation', grade: 'S', score: '20', summary: 'great' },
    { key: 'stress', grade: 'B', score: '16', summary: 'ok' },
    { key: 'pause', grade: 'A', score: '18', summary: 'ok' },
    { key: 'tone', grade: 'S', score: '10', summary: 'clear' },
    { key: 'speed', grade: 'A', score: '9', summary: 'steady' },
  ];
  const res = validateAndSumRubric(valid, SAMPLE_RUBRIC_EN);
  assertEquals(res.totalScore, 91);

  let threw = false;
  try {
    validateAndSumRubric(
      valid.map((r) => (r.key === 'pronunciation' ? { ...r, score: '19' } : r)),
      SAMPLE_RUBRIC_EN,
    );
  } catch {
    threw = true;
  }
  assertEquals(threw, true);
});

Deno.test('gemini: payload uses STRING enum for score and labels AUDIO A / AUDIO B', () => {
  const payload = buildGeminiPayload({
    modelWav: makeFakeWav(64),
    userWav: makeFakeWav(64),
    scriptText: 'Welcome aboard.',
    segments: [{ index: 0, text: 'Welcome aboard.', start_sec: 0, end_sec: 2 }],
    lang: 'en',
    rubricSpec: SAMPLE_RUBRIC_EN,
    modelMetrics: { trimmedDurationSec: 2.0 },
    clientMetrics: { trimmedDurationSec: 2.2 },
  });
  const scoreSchema = (payload.generationConfig as any).responseSchema.properties.rubric.items.properties.score;
  assertEquals(scoreSchema.type, 'STRING');
  assertEquals(scoreSchema.enum.includes('20'), true);

  const sysText = (payload.systemInstruction as any)?.parts?.[0]?.text ?? '';
  assertEquals(sysText.includes('Rubric:'), true);
  const parts = payload.contents[0].parts;
  const textJoined = parts.filter((p: any) => p.text).map((p: any) => p.text).join('\n');
  assertEquals(textJoined.includes('AUDIO A = MODEL'), true);
  assertEquals(textJoined.includes('AUDIO B = USER'), true);
  const issueRequired = (payload.generationConfig as any).responseSchema.properties.phrase_issues.items.required;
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
                      { key: 'pronunciation', grade: 'S', score: '20', summary: 's' },
                      { key: 'intonation', grade: 'S', score: '20', summary: 's' },
                      { key: 'stress', grade: 'S', score: '20', summary: 's' },
                      { key: 'pause', grade: 'S', score: '20', summary: 's' },
                      { key: 'tone', grade: 'S', score: '10', summary: 's' },
                      { key: 'speed', grade: 'S', score: '10', summary: 's' },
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
  fd.set('audio', new File([makeFakeWav(256)], 'recording.wav', { type: 'audio/wav' }));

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
    assertEquals(Boolean(parts[4].inlineData?.data), true);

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
                    rubric: [
                      { key: 'pronunciation', grade: 'S', score: '20', similarity_pct: 96, summary: '또렷함' },
                      { key: 'intonation', grade: 'S', score: '20', similarity_pct: 95, summary: '자연스러움' },
                      { key: 'stress', grade: 'S', score: '20', similarity_pct: 95, summary: '정확함' },
                      { key: 'pause', grade: 'S', score: '20', similarity_pct: 96, summary: '안정적' },
                      { key: 'tone', grade: 'S', score: '10', similarity_pct: 95, summary: '차분함' },
                      { key: 'speed', grade: 'S', score: '10', similarity_pct: 97, summary: '적정함' },
                    ],
                    overall_comment: '매우 안정적인 발성입니다.',
                    top_priorities: [],
                    is_partial_recording: false,
                    spoken_segments: [{ segment_index: 0, quality: 'good', user_start_sec: 0, user_end_sec: 3.1 }],
                    phrase_issues: [],
                    misreads: [],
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

  // 1st evaluation uploads model WAV once via Files API and returns status=done synchronously
  const fd1 = new FormData();
  fd1.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd1.set('client_metrics', JSON.stringify({ trimmedDurationSec: 3.1 }));
  fd1.set('audio', new File([makeFakeWav(256)], 'r1.wav', { type: 'audio/wav' }));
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
  assertEquals(b1.attempt.total_score, 100);
  assertEquals(b1.attempt.feedback.timing.cached_tokens, 800);
  assertEquals(fileUploadCalls, 1);

  // 2nd evaluation hits warm Files API cache -> 0 additional uploads!
  const fd2 = new FormData();
  fd2.set('script_id', '10000000-0000-4000-8000-000000000001');
  fd2.set('client_metrics', JSON.stringify({ trimmedDurationSec: 3.0 }));
  fd2.set('audio', new File([makeFakeWav(256)], 'r2.wav', { type: 'audio/wav' }));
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

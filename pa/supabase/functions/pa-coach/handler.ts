import { constantTimeEqual, signToken, verifyToken } from './auth.ts';
import {
  analyzeSpeechPresence,
  buildGeminiPayload,
  callGeminiEvaluation,
  GeminiFileUriError,
  getWavDurationSec,
  hashApiKeyShort,
  isValidWavHeader,
  MAX_SINGLE_AUDIO_BYTES,
  type MisreadItem,
  type RubricSpec,
  type SanitizedSentenceAlignment,
  sanitizeSegments,
  uploadGeminiFile,
  validateAudioSizes,
} from './gemini.ts';
import {
  applyFinePron,
  buildModelPronRef,
  evaluateFinePronunciation,
  type ModelPronRef,
} from './fine_pron.ts';
import { normalizeWavForScoring } from './loudness.ts';

export interface AuthAttemptResult {
  allowed: boolean;
  fail_count: number;
  locked_until: string | null;
}

export interface ScriptAttemptStat {
  script_id: string;
  attempt_count: number;
  latest_attempt_id: string;
  latest_status: string;
  latest_total_score: number | null;
  latest_created_at: string;
}

export interface AttemptUpdateFilter {
  status?: string;
  notStatus?: string;
  updatedBefore?: string;
}

export interface PaStore {
  beginAuthAttempt(key: string, maxFails: number, lockMinutes: number): Promise<AuthAttemptResult>;
  resetAuthGuard(key: string): Promise<void>;
  listRubrics(): Promise<RubricSpec[]>;
  getRubric(lang: string): Promise<RubricSpec | null>;
  updateRubricTarget(lang: string, targetScore: number): Promise<RubricSpec | null>;
  listScripts(): Promise<any[]>;
  getScriptAttemptStats(): Promise<ScriptAttemptStat[]>;
  getScript(id: string): Promise<any | null>;
  insertScript(row: any): Promise<any>;
  updateScript(id: string, patch: any): Promise<any | null>;
  deleteScript(id: string): Promise<boolean>;
  listAttempts(scriptId?: string): Promise<any[]>;
  listAllAttemptPathsForScript(scriptId: string): Promise<string[]>;
  getAttempt(id: string): Promise<any | null>;
  insertAttempt(row: any): Promise<any>;
  updateAttempt(id: string, patch: any): Promise<any | null>;
  updateAttemptIf(id: string, filter: AttemptUpdateFilter, patch: any): Promise<any | null>;
  deleteAttempt(id: string): Promise<boolean>;
  uploadObject(path: string, bytes: Uint8Array, contentType: string): Promise<void>;
  downloadObject(path: string): Promise<Uint8Array | null>;
  removeObjects(paths: string[]): Promise<void>;
  signObjectUrl(path: string, expiresInSec?: number): Promise<string>;
  signObjectUrls?(paths: string[], expiresInSec?: number): Promise<Map<string, string>>;
}

const ALLOWED_ORIGIN_RE = /^(https:\/\/leftjap\.github\.io|http:\/\/localhost:\d+|http:\/\/127\.0\.0\.1:\d+)$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED_PLAY_MIMES: Record<string, string> = {
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/mpeg': 'mp3',
};
const AUTH_KEY = 'global';
const MAX_FAILS = 5;
const LOCK_MINUTES = 10;
const STALE_PENDING_MS = 150_000; // 2.5 minutes (shorter than client 3m poll timeout)

function parseExtraOrigins(raw?: string): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(trimmed)) out.add(trimmed);
  }
  return out;
}

function buildCorsHeaders(req: Request, extraOrigins?: Set<string>): Record<string, string> {
  const origin = req.headers.get('origin') ?? '';
  const matched = ALLOWED_ORIGIN_RE.test(origin) || Boolean(extraOrigins?.has(origin));
  const allow = matched ? origin : 'https://leftjap.github.io';
  return {
    'Access-Control-Allow-Origin': allow,
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type',
    'Vary': 'Origin',
  };
}

function buildJsonRes(req: Request, status: number, body: unknown, extraOrigins?: Set<string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req, extraOrigins), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

function getSubPath(url: URL): string {
  const m = url.pathname.match(/\/pa-coach(\/.*)?$/);
  const p = m ? (m[1] || '/') : url.pathname;
  return p.length > 1 && p.endsWith('/') ? p.slice(0, -1) : p;
}

function safeJsonParse(raw: FormDataEntryValue | null, fallback: any = {}) {
  if (typeof raw !== 'string' || !raw.trim()) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function sanitizeMetrics(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object') return {};
  const r = raw as Record<string, unknown>;
  const numKeys = [
    'durationSec',
    'trimmedDurationSec',
    'trimStartSec',
    'trimEndSec',
    'speechRatio',
    'pauseCount',
    'avgPauseSec',
    'maxPauseSec',
    'endingDropDb',
  ];
  const out: Record<string, unknown> = {};
  if (typeof r.hasSpeech === 'boolean') out.hasSpeech = r.hasSpeech;
  for (const k of numKeys) {
    const v = Number(r[k]);
    if (Number.isFinite(v)) out[k] = Number(v.toFixed(2));
  }
  if (Array.isArray(r.pauses)) {
    out.pauses = r.pauses
      .slice(0, 120)
      .filter((p: any) => p && Number.isFinite(Number(p.startSec)) && Number.isFinite(Number(p.endSec)))
      .map((p: any) => ({
        startSec: Number(Number(p.startSec).toFixed(2)),
        endSec: Number(Number(p.endSec).toFixed(2)),
        durationSec: Number(Math.max(0, Number(p.durationSec ?? (Number(p.endSec) - Number(p.startSec)))).toFixed(2)),
      }));
  }
  if (Array.isArray(r.rmsTimeline)) {
    out.rmsTimeline = r.rmsTimeline
      .slice(0, 120)
      .map((v: unknown) => {
        const n = Number(v);
        return Number.isFinite(n) ? Number(Math.max(0, Math.min(1, n)).toFixed(3)) : 0;
      });
  }
  if (typeof r.rms50ms === 'string' && r.rms50ms.length > 0 && r.rms50ms.length <= 12000 && /^[A-Za-z0-9+/=]+$/.test(r.rms50ms)) {
    out.rms50ms = r.rms50ms;
  }
  return out;
}

function stripInternalMetrics(metrics: unknown): Record<string, unknown> {
  if (!metrics || typeof metrics !== 'object') return {};
  const copy = { ...(metrics as Record<string, unknown>) };
  delete copy._gemini_file;
  delete copy._pron_ref;
  return copy;
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] as T) ?? null;
  if (data && typeof data === 'object') return data as T;
  return null;
}

function isStalePending(attempt: any, nowMs = Date.now()): boolean {
  if (attempt?.status !== 'pending') return false;
  const ts = new Date(attempt.updated_at ?? attempt.created_at ?? 0).getTime();
  return Number.isFinite(ts) && nowMs - ts > STALE_PENDING_MS;
}

export function createSupabaseStore(supabaseUrl: string, serviceKey: string): PaStore {
  const baseHeaders = {
    apikey: serviceKey,
    Authorization: `Bearer ${serviceKey}`,
  };

  async function rest(path: string, init: RequestInit = {}) {
    const res = await fetch(`${supabaseUrl}${path}`, {
      ...init,
      headers: { ...baseHeaders, ...(init.headers || {}) },
    });
    if (!res.ok) {
      const t = await res.text();
      throw new Error(`Supabase ${init.method ?? 'GET'} ${path} -> ${res.status}: ${t.slice(0, 300)}`);
    }
    return res;
  }

  return {
    async beginAuthAttempt(key, maxFails, lockMinutes) {
      const res = await rest('/rest/v1/rpc/pa_begin_auth_attempt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_key: key, p_max_fails: maxFails, p_lock_minutes: lockMinutes }),
      });
      const row = firstRow<AuthAttemptResult>(await res.json());
      return row ?? { allowed: false, fail_count: maxFails, locked_until: new Date(Date.now() + lockMinutes * 60_000).toISOString() };
    },
    async resetAuthGuard(key) {
      await rest('/rest/v1/rpc/pa_reset_auth_guard', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ p_key: key }),
      });
    },
    async listRubrics() {
      const res = await rest('/rest/v1/pa_rubrics?select=*&order=lang.asc');
      return await res.json();
    },
    async getRubric(lang) {
      const res = await rest(`/rest/v1/pa_rubrics?lang=eq.${encodeURIComponent(lang)}&select=*`);
      return firstRow<RubricSpec>(await res.json());
    },
    async updateRubricTarget(lang, targetScore) {
      const res = await rest(`/rest/v1/pa_rubrics?lang=eq.${encodeURIComponent(lang)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify({ target_score: targetScore }),
      });
      return firstRow<RubricSpec>(await res.json());
    },
    async listScripts() {
      const res = await rest('/rest/v1/pa_scripts?select=*&order=lang.asc,created_at.asc');
      return await res.json();
    },
    async getScriptAttemptStats() {
      const res = await rest('/rest/v1/rpc/pa_script_attempt_stats', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const data = await res.json();
      return Array.isArray(data) ? data : [];
    },
    async getScript(id) {
      const res = await rest(`/rest/v1/pa_scripts?id=eq.${encodeURIComponent(id)}&select=*`);
      return firstRow<any>(await res.json());
    },
    async insertScript(row) {
      const res = await rest('/rest/v1/pa_scripts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify([row]),
      });
      return firstRow<any>(await res.json());
    },
    async updateScript(id, patch) {
      const res = await rest(`/rest/v1/pa_scripts?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      });
      return firstRow<any>(await res.json());
    },
    async deleteScript(id) {
      await rest(`/rest/v1/pa_scripts?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return true;
    },
    async listAttempts(scriptId) {
      const filter = scriptId ? `script_id=eq.${encodeURIComponent(scriptId)}&` : '';
      const res = await rest(`/rest/v1/pa_attempts?${filter}select=*&order=created_at.desc&limit=50`);
      return await res.json();
    },
    async listAllAttemptPathsForScript(scriptId) {
      const res = await rest(`/rest/v1/pa_attempts?script_id=eq.${encodeURIComponent(scriptId)}&select=user_wav_path`);
      const rows = await res.json();
      return Array.isArray(rows) ? rows.map((r: any) => r.user_wav_path).filter(Boolean) : [];
    },
    async getAttempt(id) {
      const res = await rest(`/rest/v1/pa_attempts?id=eq.${encodeURIComponent(id)}&select=*`);
      return firstRow<any>(await res.json());
    },
    async insertAttempt(row) {
      const res = await rest('/rest/v1/pa_attempts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify([row]),
      });
      return firstRow<any>(await res.json());
    },
    async updateAttempt(id, patch) {
      const res = await rest(`/rest/v1/pa_attempts?id=eq.${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      });
      return firstRow<any>(await res.json());
    },
    async updateAttemptIf(id, filter, patch) {
      const params = [`id=eq.${encodeURIComponent(id)}`];
      if (filter.status) params.push(`status=eq.${encodeURIComponent(filter.status)}`);
      if (filter.notStatus) params.push(`status=neq.${encodeURIComponent(filter.notStatus)}`);
      if (filter.updatedBefore) params.push(`updated_at=lt.${encodeURIComponent(filter.updatedBefore)}`);
      const res = await rest(`/rest/v1/pa_attempts?${params.join('&')}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Prefer: 'return=representation' },
        body: JSON.stringify(patch),
      });
      return firstRow<any>(await res.json());
    },
    async deleteAttempt(id) {
      await rest(`/rest/v1/pa_attempts?id=eq.${encodeURIComponent(id)}`, { method: 'DELETE' });
      return true;
    },
    async uploadObject(path, bytes, contentType) {
      const bodyBytes = new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
      await rest(`/storage/v1/object/pa-coach/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': contentType, 'x-upsert': 'true' },
        body: bodyBytes,
      });
    },
    async downloadObject(path) {
      const res = await fetch(`${supabaseUrl}/storage/v1/object/pa-coach/${path}`, { headers: baseHeaders });
      if (res.status === 404) return null;
      if (res.status === 400) {
        const text = await res.text().catch(() => '');
        if (text.includes('404') || text.toLowerCase().includes('not found')) return null;
        throw new Error(`Storage download ${path} -> 400: ${text.slice(0, 200)}`);
      }
      if (!res.ok) throw new Error(`Storage download ${path} -> ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    },
    async removeObjects(paths) {
      if (!paths.length) return;
      await rest('/storage/v1/object/pa-coach', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prefixes: paths }),
      });
    },
    async signObjectUrl(path, expiresInSec = 3600) {
      const res = await rest(`/storage/v1/object/sign/pa-coach/${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expiresIn: expiresInSec }),
      });
      const data = await res.json();
      const signedPath = String(data.signedURL ?? '');
      if (!signedPath) return '';
      return signedPath.startsWith('http') ? signedPath : `${supabaseUrl}/storage/v1${signedPath}`;
    },
    async signObjectUrls(paths, expiresInSec = 3600) {
      const unique = Array.from(new Set(paths.filter(Boolean)));
      const map = new Map<string, string>();
      if (!unique.length) return map;
      try {
        const res = await rest('/storage/v1/object/sign/pa-coach', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ expiresIn: expiresInSec, paths: unique }),
        });
        const items = await res.json();
        if (Array.isArray(items)) {
          for (const it of items) {
            const p = String(it?.path ?? '');
            const sp = String(it?.signedURL ?? '');
            if (p && sp) {
              map.set(p, sp.startsWith('http') ? sp : `${supabaseUrl}/storage/v1${sp}`);
            }
          }
          return map;
        }
      } catch {
        // fallback to individual sign calls below
      }
      await Promise.all(
        unique.map(async (p) => {
          const u = await this.signObjectUrl(p, expiresInSec).catch(() => '');
          if (u) map.set(p, u);
        }),
      );
      return map;
    },
  };
}

export function createHandler(deps: {
  store: PaStore;
  env: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  waitUntil?: (p: Promise<unknown>) => void;
  retryDelayMs?: number;
  azureRetryDelayMs?: number;
  azureMediumThreshold?: number;
  syncWaitMs?: number;
}) {
  const { store, env } = deps;
  const extraOrigins = parseExtraOrigins(env.PA_EXTRA_ORIGINS);
  const corsHeaders = (req: Request) => buildCorsHeaders(req, extraOrigins);
  const jsonRes = (req: Request, status: number, body: unknown) => buildJsonRes(req, status, body, extraOrigins);
  const fetchFn = deps.fetchFn ?? fetch;
  const syncWaitMs = deps.syncWaitMs ?? 25_000;
  const waitUntil = deps.waitUntil ?? ((p: Promise<unknown>) => {
    const rt = (globalThis as any).EdgeRuntime;
    if (rt && typeof rt.waitUntil === 'function') rt.waitUntil(p);
    else p.catch((e) => console.error('bg evaluation error:', e));
  });

  // Warm isolate caches (modelFileCache only + rubricCache; scripts are always read fresh from DB)
  const WARM_TTL_MS = 5 * 60_000;
  const FILE_REFRESH_MARGIN_MS = 60 * 60_000; // re-upload if <1h left on 48h TTL
  const FILE_NEG_CACHE_MS = 10 * 60_000; // skip Files API retry for 10m after upload failure
  const rubricCache = new Map<string, { value: RubricSpec; exp: number }>();
  const modelFileCache = new Map<string, { uri: string; expiresAt: number; keyTag: string }>();
  const modelFileNegCache = new Map<string, number>();

  async function getRubricCached(lang: string): Promise<RubricSpec | null> {
    const hit = rubricCache.get(lang);
    if (hit && hit.exp > Date.now()) return hit.value;
    const row = await store.getRubric(lang);
    if (row) rubricCache.set(lang, { value: row, exp: Date.now() + WARM_TTL_MS });
    return row;
  }

  function invalidateModelFileCache(scriptId: string) {
    for (const k of modelFileCache.keys()) {
      if (k.startsWith(`${scriptId}:`)) modelFileCache.delete(k);
    }
    for (const k of modelFileNegCache.keys()) {
      if (k.startsWith(`${scriptId}:`)) modelFileNegCache.delete(k);
    }
  }

  async function resolveModelAudioForGemini(
    script: any,
    apiKey: string,
    forceRefresh = false,
  ): Promise<{ modelFileUri?: string; modelWav?: Uint8Array; cacheSource: 'mem' | 'db' | 'upload' | 'inline' }> {
    const keyTag = await hashApiKeyShort(apiKey);
    const cacheKey = `${script.id}:${script.model_wav_path}`;
    const now = Date.now();

    if (!forceRefresh) {
      const mem = modelFileCache.get(cacheKey);
      if (mem && mem.keyTag === keyTag && mem.expiresAt - now > FILE_REFRESH_MARGIN_MS) {
        return { modelFileUri: mem.uri, cacheSource: 'mem' };
      }
      const dbFile = script?.model_metrics?._gemini_file;
      if (
        dbFile &&
        typeof dbFile.uri === 'string' &&
        dbFile.keyTag === keyTag &&
        (!dbFile.wavPath || dbFile.wavPath === script.model_wav_path) &&
        Number(dbFile.expiresAt) - now > FILE_REFRESH_MARGIN_MS
      ) {
        const entry = { uri: dbFile.uri, expiresAt: Number(dbFile.expiresAt), keyTag };
        modelFileCache.set(cacheKey, entry);
        return { modelFileUri: entry.uri, cacheSource: 'db' };
      }
    } else {
      modelFileCache.delete(cacheKey);
    }

    const modelWav = await store.downloadObject(script.model_wav_path);
    if (!modelWav) throw new Error('모델 WAV 파일을 불러올 수 없습니다.');

    const negUntil = modelFileNegCache.get(cacheKey) ?? 0;
    if (!forceRefresh && negUntil > now) {
      return { modelWav, cacheSource: 'inline' };
    }

    try {
      const uploaded = await uploadGeminiFile(
        { apiKey, bytes: modelWav, mimeType: 'audio/wav' },
        fetchFn,
      );
      const entry = { uri: uploaded.uri, expiresAt: uploaded.expiresAt, keyTag, wavPath: script.model_wav_path };
      modelFileCache.set(cacheKey, { uri: entry.uri, expiresAt: entry.expiresAt, keyTag });
      modelFileNegCache.delete(cacheKey);
      // Merge _gemini_file against a fresh DB row to avoid overwriting concurrent model_metrics PATCHes
      waitUntil(
        (async () => {
          const fresh = await store.getScript(script.id);
          if (!fresh) return;
          const nextMetrics = { ...(fresh.model_metrics ?? {}), _gemini_file: entry };
          await store.updateScript(script.id, { model_metrics: nextMetrics });
        })().catch((e) => {
          console.error('persist _gemini_file failed:', e);
        }),
      );
      // If Gemini file is still PROCESSING, send inline for this call and use fileUri from next call
      if (uploaded.state !== 'ACTIVE') {
        return { modelWav, cacheSource: 'inline' };
      }
      return { modelFileUri: entry.uri, cacheSource: 'upload' };
    } catch (uploadErr) {
      modelFileNegCache.set(cacheKey, now + FILE_NEG_CACHE_MS);
      console.warn('Gemini Files API upload failed, falling back to inlineData:', uploadErr instanceof Error ? uploadErr.message : String(uploadErr));
      return { modelWav, cacheSource: 'inline' };
    }
  }

  function resolveModelId(mode: string): string {
    if (mode === 'flash') return env.GEMINI_MODEL_FLASH || 'gemini-3.5-flash';
    return env.GEMINI_MODEL_PRO || 'gemini-3.5-flash';
  }

  function resolveThinkingOpts(): { thinkingLevel?: string; thinkingBudget?: number } {
    const lvl = (env.GEMINI_THINKING_LEVEL || '').trim();
    if (lvl && lvl !== 'none') return { thinkingLevel: lvl };
    const bRaw = env.GEMINI_THINKING_BUDGET;
    if (bRaw !== undefined && bRaw !== '') {
      const n = Number(bRaw);
      if (Number.isFinite(n) && n >= 0) return { thinkingBudget: Math.round(n) };
    }
    return {};
  }

  async function normalizeStaleAttempt(attempt: any): Promise<any> {
    if (!isStalePending(attempt)) return attempt;
    const msg = '평가 시간이 초과되었습니다. 다시 시도해 주세요.';
    const cutoffIso = new Date(Date.now() - STALE_PENDING_MS).toISOString();
    try {
      const updated = await store.updateAttemptIf(
        attempt.id,
        { status: 'pending', updatedBefore: cutoffIso },
        { status: 'error', error_message: msg, updated_at: new Date().toISOString() },
      );
      if (updated) return updated;
      // Row may have just transitioned to 'done' in background — return latest state instead of overwriting
      return (await store.getAttempt(attempt.id)) ?? attempt;
    } catch {
      return attempt;
    }
  }

  function scheduleAiEval(
    attemptOrReady: any | Promise<any>,
    script: any,
    mode: string,
    preloaded?: {
      userWav?: Uint8Array;
      rubricSpec?: RubricSpec | null;
      clientMetrics?: Record<string, unknown>;
      durationSec?: number;
      signal?: AbortSignal;
    },
  ): Promise<any | null> {
    const apiKey = env.GEMINI_API_KEY;
    if (!apiKey) return Promise.resolve(null);
    const modelId = resolveModelId(mode);
    const thinking = resolveThinkingOpts();
    const job: Promise<any | null> = (async () => {
      const tJobStart = Date.now();
      let resolvedAttempt: any = null;
      try {
        const isPromise = attemptOrReady && typeof attemptOrReady.then === 'function';
        const attemptForPath = isPromise ? null : attemptOrReady;

        // Start model file resolution + rubric fetch + userWav immediately (do NOT wait for Storage upload / DB insert!)
        const [modelAudio, rubricSpec, userWav] = await Promise.all([
          resolveModelAudioForGemini(script, apiKey, false),
          preloaded?.rubricSpec ? Promise.resolve(preloaded.rubricSpec) : getRubricCached(script.lang),
          preloaded?.userWav
            ? Promise.resolve(preloaded.userWav)
            : (async () => {
                const att = attemptForPath ?? (await attemptOrReady);
                return store.downloadObject(att.user_wav_path);
              })(),
        ]);

        if (preloaded?.signal?.aborted) return null;
        if (!userWav) throw new Error('녹음 WAV 파일을 불러올 수 없습니다.');
        if (!rubricSpec) throw new Error(`채점표를 찾을 수 없습니다: ${script.lang}`);

        // Speech presence gate on re-evaluate path too
        const speechGate = analyzeSpeechPresence(userWav);
        if (!speechGate.ok) {
          throw new Error(
            speechGate.reason === 'too_short'
              ? '녹음이 너무 짧아 평가할 수 없습니다. 한 문장 이상 읽어 주세요.'
              : '목소리가 거의 들리지 않습니다. 마이크를 확인하고 다시 녹음해 주세요.',
          );
        }
        // Level-matched copy for Gemini/Azure only; gate, duration and Storage keep the raw WAV
        let scoringWav = userWav;
        let loudness: Record<string, unknown> | null = null;
        let lowVolume = false;
        try {
          const { wav, activeRmsDbfs, gainDb, limitedPct, underCompensated } = normalizeWavForScoring(userWav);
          scoringWav = wav;
          lowVolume = underCompensated;
          loudness = { active_rms_dbfs: activeRmsDbfs, gain_db: gainDb, limited_pct: limitedPct };
        } catch (normErr) {
          console.warn('normalizeWavForScoring failed (fail-open):', normErr instanceof Error ? normErr.message : String(normErr));
        }

        const segments = sanitizeSegments(script.segments);
        const wavDur = getWavDurationSec(userWav);
        const clientMetrics = preloaded?.clientMetrics ?? attemptForPath?.client_metrics ?? {};
        const userDurationSec = wavDur > 0 ? wavDur : Number(preloaded?.durationSec ?? attemptForPath?.duration_sec ?? 0);
        const setupMs = Date.now() - tJobStart;

        const runGeminiOnce = async (audio: { modelFileUri?: string; modelWav?: Uint8Array }) => {
          if (!audio.modelFileUri && audio.modelWav) {
            const sizeCheck = validateAudioSizes(audio.modelWav.byteLength, userWav.byteLength);
            if (!sizeCheck.ok) throw new Error(sizeCheck.error);
          }
          const payload = buildGeminiPayload({
            modelFileUri: audio.modelFileUri,
            modelWav: audio.modelWav,
            userWav: scoringWav,
            scriptText: script.script_text,
            segments,
            lang: script.lang,
            rubricSpec,
            modelMetrics: script.model_metrics ?? {},
            clientMetrics,
            ...thinking,
          });
          return await callGeminiEvaluation(
            {
              apiKey,
              modelId,
              payload,
              rubricSpec,
              segments,
              segmentCount: segments.length,
              lang: script.lang,
              userDurationSec,
              lowVolume,
              retryDelayMs: deps.retryDelayMs,
              usedFileUri: Boolean(audio.modelFileUri),
              signal: preloaded?.signal,
            },
            fetchFn,
          );
        };

        let result;
        let usedCacheSource = modelAudio.cacheSource;
        try {
          result = await runGeminiOnce(modelAudio);
        } catch (err) {
          if (err instanceof GeminiFileUriError && modelAudio.modelFileUri) {
            console.warn('Cached Gemini fileUri invalid/expired; re-uploading model audio once...');
            const refreshed = await resolveModelAudioForGemini(script, apiKey, true);
            usedCacheSource = refreshed.cacheSource;
            result = await runGeminiOnce(refreshed);
          } else {
            throw err;
          }
        }

        // Optional fine-grained pronunciation integration (en only, sequential after Gemini, 100% fail-open)
        const azKey = (env.AZURE_SPEECH_KEY ?? '').trim();
        const azRegion = (env.AZURE_SPEECH_REGION ?? '').trim();
        const rawRef = script?.model_metrics?._pron_ref as ModelPronRef | undefined;
        const validPronRef =
          rawRef && rawRef.v === 1 && rawRef.src === script.model_wav_path && rawRef.words && typeof rawRef.words === 'object'
            ? rawRef
            : null;
        const fineThresholdRaw = Number(env.PA_FINE_PRON_MED_THRESHOLD ?? deps.azureMediumThreshold ?? 60);
        const fineMediumThreshold = Number.isFinite(fineThresholdRaw) && fineThresholdRaw >= 30 && fineThresholdRaw <= 80
          ? fineThresholdRaw
          : 60;

        if (
          script.lang === 'en' &&
          azKey &&
          azRegion &&
          result.feedback?.verdict === 'ok' &&
          segments.length > 0 &&
          !preloaded?.signal?.aborted
        ) {
          try {
            const spokenAligns = Array.isArray(result.feedback?.sentence_alignments)
              ? (result.feedback.sentence_alignments as SanitizedSentenceAlignment[]).filter((a) => a.spoken)
              : [];
            const spokenIndices = spokenAligns.map((a) => a.segment_index);
            const misreadItems = Array.isArray(result.feedback?.misread_items)
              ? (result.feedback.misread_items as MisreadItem[])
              : [];
            const fine = await evaluateFinePronunciation(
              {
                key: azKey,
                region: azRegion,
                userWav: scoringWav,
                segments,
                spokenIndices,
                rawTimings: result.rawSpokenTimings,
                misreadItems,
                modelPronRef: validPronRef,
                mediumThreshold: fineMediumThreshold,
                retryDelayMs: deps.azureRetryDelayMs ?? 1000,
                signal: preloaded?.signal,
              },
              fetchFn,
            );
            if (fine) {
              const merged = applyFinePron(result, fine, rubricSpec);
              result = { ...result, ...merged };
              const fineDiag = (result.feedback?.content as Record<string, unknown> | undefined)?.fine_pron as Record<string, unknown> | undefined;
              console.log(
                `pa-coach fine_pron ok: checked=${fineDiag?.checked ?? 0} flagged=${fineDiag?.flagged ?? 0} penalty=${fineDiag?.penalty ?? 0} chunks=${fineDiag?.chunks ?? 0} ms=${fineDiag?.ms ?? 0} ref=${validPronRef ? 'yes' : 'no'}`,
              );
            }
          } catch (fineErr) {
            console.warn('fine_pron failed (fail-open):', fineErr instanceof Error ? fineErr.message : String(fineErr));
          }
        }

        // Wait for DB insert/upload if it hasn't already completed during Gemini inference
        resolvedAttempt = isPromise ? await attemptOrReady : attemptOrReady;
        if (!resolvedAttempt?.id) return null;

        const totalMs = Date.now() - tJobStart;
        const fineDiag = (result.feedback?.content as Record<string, unknown> | undefined)?.fine_pron as Record<string, unknown> | undefined;
        const timing = {
          ...(result.feedback?.timing as Record<string, unknown> | undefined),
          ...(typeof fineDiag?.ms === 'number' ? { fine_pron_ms: fineDiag.ms } : {}),
          setup_ms: setupMs,
          total_ms: totalMs,
          file_cache: usedCacheSource,
        };
        result.feedback.timing = timing;
        if (loudness) result.feedback.content = { ...(result.feedback.content as Record<string, unknown> | undefined), loudness };
        console.log(`pa-coach eval done: id=${resolvedAttempt.id} cache=${usedCacheSource} setup=${setupMs}ms total=${totalMs}ms`);

        const updated = await store.updateAttemptIf(
          resolvedAttempt.id,
          { status: 'pending' },
          {
            status: 'done',
            error_message: null,
            total_score: result.totalScore,
            rubric: result.rubric,
            feedback: result.feedback,
            ai_model: modelId,
            updated_at: new Date().toISOString(),
          },
        );
        const finalRow = updated ?? (await store.getAttempt(resolvedAttempt.id));

        // Build & cache model pronunciation reference in background AFTER user evaluation finishes (zero user wait & zero F0 collision)
        if (script.lang === 'en' && azKey && azRegion && !validPronRef && segments.length > 0 && !preloaded?.signal?.aborted) {
          waitUntil(
            (async () => {
              const refModelWav = modelAudio.modelWav ?? (await store.downloadObject(script.model_wav_path));
              if (!refModelWav) return;
              const built = await buildModelPronRef(
                {
                  key: azKey,
                  region: azRegion,
                  modelWav: refModelWav,
                  modelWavPath: script.model_wav_path,
                  segments,
                  mediumThreshold: fineMediumThreshold,
                  retryDelayMs: deps.azureRetryDelayMs ?? 1000,
                },
                fetchFn,
              );
              if (!built) return;
              console.log(
                `pa-coach pron_ref built: script=${script.id} chunks=${built.chunks} preFlags=${built.preSuppressionFlagCount} words=${Object.keys(built.ref.words).length} ms=${built.ms}`,
              );
              const fresh = await store.getScript(script.id);
              if (!fresh) return;
              const nextMetrics = { ...(fresh.model_metrics ?? {}), _pron_ref: built.ref };
              await store.updateScript(script.id, { model_metrics: nextMetrics });
            })().catch((refErr) => {
              console.warn('buildModelPronRef failed (non-fatal):', refErr instanceof Error ? refErr.message : String(refErr));
            }),
          );
        }

        return finalRow;
      } catch (err) {
        if (preloaded?.signal?.aborted) return null;
        const rawMsg = err instanceof Error ? err.message : String(err);
        if (!resolvedAttempt) {
          try {
            resolvedAttempt = attemptOrReady && typeof attemptOrReady.then === 'function' ? await attemptOrReady : attemptOrReady;
          } catch {
            resolvedAttempt = null;
          }
        }
        console.error(`pa-coach eval error (${resolvedAttempt?.id ?? 'unknown'}, ${modelId}):`, rawMsg);
        const userMsg = /429|quota/i.test(rawMsg)
          ? /PerDay|daily|RPD/i.test(rawMsg)
            ? '오늘의 무료 AI 일일 호출 한도에 도달했습니다. 유료 API 전환 또는 한도 초기화 후 다시 이용해 주세요.'
            : '무료 AI 호출 한도에 잠시 도달했습니다. 1~2분 뒤 다시 시도하거나 일일 한도 초과 시 유료 전환이 필요합니다.'
          : /abort|timeout/i.test(rawMsg)
            ? 'AI 분석 시간이 초과되었습니다. 다시 시도해 주세요.'
            : /Gemini HTTP 40[0134]/i.test(rawMsg)
              ? 'AI 모델 또는 API 키 설정 오류가 발생했습니다. 설정을 확인해 주세요.'
              : /크기는 6MB|합산 크기가 12MB|목소리가 거의 들리지|녹음이 너무 짧아/.test(rawMsg)
                ? rawMsg
                : 'AI 분석 중 일시적인 오류가 발생했습니다. 다시 시도해 주세요.';
        if (!resolvedAttempt?.id) return null;
        try {
          const updated = await store.updateAttemptIf(
            resolvedAttempt.id,
            { status: 'pending' },
            {
              status: 'error',
              error_message: userMsg,
              ai_model: modelId,
              updated_at: new Date().toISOString(),
            },
          );
          return updated ?? (await store.getAttempt(resolvedAttempt.id));
        } catch (updateErr) {
          console.error('Failed to persist attempt error:', updateErr);
          return null;
        }
      }
    })();
    waitUntil(job);
    return job;
  }

  async function batchSignUrls(paths: string[], expiresInSec = 3600): Promise<Map<string, string>> {
    const unique = Array.from(new Set(paths.filter(Boolean)));
    if (!unique.length) return new Map();
    if (typeof store.signObjectUrls === 'function') {
      return await store.signObjectUrls(unique, expiresInSec);
    }
    const entries = await Promise.all(unique.map(async (p) => [p, await store.signObjectUrl(p, expiresInSec)] as const));
    return new Map(entries);
  }

  return async function handle(req: Request): Promise<Response> {
    if (req.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(req) });
    }

    const pinSecret = env.PA_ACCESS_PIN ?? '';
    const tokenSecret = env.PA_TOKEN_SECRET ?? '';
    if (!pinSecret || !tokenSecret) {
      return jsonRes(req, 500, { error: '서버 인증 설정이 완료되지 않았습니다.' });
    }

    const url = new URL(req.url);
    const path = getSubPath(url);
    const aiEnabled = Boolean(env.GEMINI_API_KEY);

    try {
      // 1. POST /verify (atomic pre-check -> constant-time PIN compare -> reset on success)
      if (req.method === 'POST' && path === '/verify') {
        const body = await req.json().catch(() => ({}));
        const pin = typeof body?.pin === 'string' ? body.pin.trim() : '';

        const guard = await store.beginAuthAttempt(AUTH_KEY, MAX_FAILS, LOCK_MINUTES);
        if (!guard.allowed) {
          const lockedMs = guard.locked_until ? new Date(guard.locked_until).getTime() : Date.now() + LOCK_MINUTES * 60_000;
          const retryAfterSec = Math.max(1, Math.ceil((lockedMs - Date.now()) / 1000));
          return jsonRes(req, 429, {
            error: `접속 코드 입력 제한 초과. ${Math.ceil(retryAfterSec / 60)}분 후 다시 시도하세요.`,
            retryAfterSec,
          });
        }

        if (!pin || !(await constantTimeEqual(pin, pinSecret))) {
          if (guard.locked_until && new Date(guard.locked_until).getTime() > Date.now()) {
            const retryAfterSec = Math.max(1, Math.ceil((new Date(guard.locked_until).getTime() - Date.now()) / 1000));
            return jsonRes(req, 429, {
              error: `접속 코드를 ${MAX_FAILS}회 잘못 입력해 10분간 잠겼습니다.`,
              retryAfterSec,
            });
          }
          const remain = Math.max(0, MAX_FAILS - guard.fail_count);
          return jsonRes(req, 401, { error: `접속 코드가 일치하지 않습니다. (남은 시도 ${remain}회)` });
        }

        await store.resetAuthGuard(AUTH_KEY);
        const [{ token, expiresAt }, rubrics] = await Promise.all([
          signToken(tokenSecret, 30),
          store.listRubrics(),
        ]);
        return jsonRes(req, 200, { ok: true, token, expiresAt, rubrics, aiEnabled });
      }

      // 2. Bearer token authentication for all other endpoints
      const auth = req.headers.get('authorization') ?? '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
      if (!(await verifyToken(token, tokenSecret))) {
        return jsonRes(req, 401, { error: '인증이 만료되었거나 유효하지 않습니다. 다시 접속 코드를 입력해 주세요.' });
      }

      // 3. GET /scripts
      if (req.method === 'GET' && path === '/scripts') {
        const [scripts, rubrics, stats] = await Promise.all([
          store.listScripts(),
          store.listRubrics(),
          store.getScriptAttemptStats(),
        ]);
        const statByScript = new Map<string, ScriptAttemptStat>();
        for (const st of stats) statByScript.set(st.script_id, st);

        const signedMap = await batchSignUrls(scripts.map((s) => s.model_audio_path));
        const enriched = scripts.map((s) => {
          const st = statByScript.get(s.id);
          return {
            ...s,
            model_metrics: stripInternalMetrics(s.model_metrics),
            model_audio_url: signedMap.get(s.model_audio_path) ?? '',
            attempt_count: st ? Number(st.attempt_count) : 0,
            latest_attempt: st
              ? {
                  id: st.latest_attempt_id,
                  status: st.latest_status,
                  total_score: st.latest_total_score,
                  created_at: st.latest_created_at,
                }
              : null,
          };
        });
        return jsonRes(req, 200, { scripts: enriched, rubrics, aiEnabled });
      }

      // 4. POST /scripts (add new Korean/English script + model audio)
      if (req.method === 'POST' && path === '/scripts') {
        const fd = await req.formData();
        const title = String(fd.get('title') ?? '').trim().slice(0, 120);
        const lang = String(fd.get('lang') ?? '').trim();
        const category = String(fd.get('category') ?? '').trim().slice(0, 60);
        const scriptText = String(fd.get('script_text') ?? '').trim().slice(0, 10_000);
        const wavFile = fd.get('wav') ?? fd.get('audio');
        const playbackFile = fd.get('audio') ?? wavFile;

        if (!title || !scriptText || (lang !== 'en' && lang !== 'ko')) {
          return jsonRes(req, 400, { error: '제목, 언어(en/ko), 대본 텍스트를 모두 입력해 주세요.' });
        }
        if (!(wavFile instanceof File) || !(playbackFile instanceof File)) {
          return jsonRes(req, 400, { error: '모델 음원 파일이 필요합니다.' });
        }
        const wavBytes = new Uint8Array(await wavFile.arrayBuffer());
        const playBytes = playbackFile === wavFile ? wavBytes : new Uint8Array(await playbackFile.arrayBuffer());
        if (wavBytes.byteLength > MAX_SINGLE_AUDIO_BYTES || playBytes.byteLength > MAX_SINGLE_AUDIO_BYTES) {
          return jsonRes(req, 413, { error: '모델 음원은 6MB 이하만 업로드할 수 있습니다.' });
        }
        if (!isValidWavHeader(wavBytes)) {
          return jsonRes(req, 400, { error: 'PCM WAV 변환 파일 형식이 올바르지 않습니다.' });
        }

        const rawMime = (playbackFile.type || 'audio/wav').toLowerCase().split(';')[0].trim();
        const playMime = rawMime in ALLOWED_PLAY_MIMES ? rawMime : 'audio/wav';
        const playExt = ALLOWED_PLAY_MIMES[playMime] ?? 'wav';

        const id = crypto.randomUUID();
        const modelAudioPath = `models/${id}.${playExt}`;
        const modelWavPath = `models/${id}.wav`;

        await store.uploadObject(modelWavPath, wavBytes, 'audio/wav');
        if (modelAudioPath !== modelWavPath) {
          await store.uploadObject(modelAudioPath, playBytes, playMime);
        }

        const modelMetrics = sanitizeMetrics(safeJsonParse(fd.get('model_metrics'), {}));
        const segments = sanitizeSegments(safeJsonParse(fd.get('segments'), []));
        const durationSec = Number(modelMetrics?.durationSec ?? 0);

        const script = await store.insertScript({
          id,
          title,
          lang,
          category,
          script_text: scriptText,
          segments,
          model_audio_path: modelAudioPath,
          model_audio_mime: playMime,
          model_wav_path: modelWavPath,
          model_duration_sec: Number.isFinite(durationSec) && durationSec >= 0 ? durationSec : 0,
          model_metrics: modelMetrics,
        });
        return jsonRes(req, 201, {
          script: { ...script, model_audio_url: await store.signObjectUrl(script.model_audio_path) },
        });
      }

      // 5. PATCH /scripts/:id & DELETE /scripts/:id
      const scriptMatch = path.match(/^\/scripts\/([^/]+)$/);
      if (scriptMatch && UUID_RE.test(scriptMatch[1])) {
        const scriptId = scriptMatch[1];
        if (req.method === 'PATCH') {
          const body = await req.json().catch(() => ({}));
          const patch: Record<string, unknown> = {};
          if (typeof body.title === 'string' && body.title.trim()) patch.title = body.title.trim().slice(0, 120);
          if (typeof body.category === 'string') patch.category = body.category.trim().slice(0, 60);
          if (typeof body.script_text === 'string' && body.script_text.trim()) {
            patch.script_text = body.script_text.trim().slice(0, 10_000);
          }
          if (Array.isArray(body.segments)) patch.segments = sanitizeSegments(body.segments);
          if (body.model_metrics && typeof body.model_metrics === 'object') {
            const cur = await store.getScript(scriptId);
            const cleaned = sanitizeMetrics(body.model_metrics);
            delete cleaned._gemini_file;
            delete cleaned._pron_ref;
            if (cur?.model_metrics?._gemini_file) cleaned._gemini_file = cur.model_metrics._gemini_file;
            if (cur?.model_metrics?._pron_ref) cleaned._pron_ref = cur.model_metrics._pron_ref;
            patch.model_metrics = cleaned;
          }
          const updated = await store.updateScript(scriptId, patch);
          if (!updated) return jsonRes(req, 404, { error: '방송문을 찾을 수 없습니다.' });
          return jsonRes(req, 200, { script: { ...updated, model_metrics: stripInternalMetrics(updated.model_metrics) } });
        }
        if (req.method === 'DELETE') {
          const cur = await store.getScript(scriptId);
          if (!cur) return jsonRes(req, 404, { error: '방송문을 찾을 수 없습니다.' });
          const attemptPaths = await store.listAllAttemptPathsForScript(scriptId);
          const toDelete = Array.from(
            new Set([cur.model_audio_path, cur.model_wav_path, ...attemptPaths].filter(Boolean)),
          );
          await store.deleteScript(scriptId);
          invalidateModelFileCache(scriptId);
          await store.removeObjects(toDelete).catch(() => {});
          return jsonRes(req, 200, { ok: true });
        }
      }

      // 6. PATCH /rubrics/:lang (personal target score update)
      const rubricMatch = path.match(/^\/rubrics\/(en|ko)$/);
      if (req.method === 'PATCH' && rubricMatch) {
        const body = await req.json().catch(() => ({}));
        const target = Number(body?.target_score);
        if (!Number.isFinite(target) || target < 50 || target > 100) {
          return jsonRes(req, 400, { error: '목표 점수는 50~100 사이여야 합니다.' });
        }
        const rubric = await store.updateRubricTarget(rubricMatch[1], target);
        if (!rubric) return jsonRes(req, 404, { error: '채점표를 찾을 수 없습니다.' });
        rubricCache.delete(rubricMatch[1]);
        return jsonRes(req, 200, { rubric });
      }

      // 7. POST /evaluate (zero-waterfall: start Gemini with cached model fileUri in parallel with Storage upload & DB insert)
      if (req.method === 'POST' && path === '/evaluate') {
        const fd = await req.formData();
        const scriptId = String(fd.get('script_id') ?? '').trim();
        const rawAttemptId = String(fd.get('attempt_id') ?? '').trim();
        const mode = String(fd.get('mode') ?? 'pro').trim() === 'flash' ? 'flash' : 'pro';
        const audio = fd.get('audio');
        if (!UUID_RE.test(scriptId)) return jsonRes(req, 400, { error: '유효한 script_id가 아닙니다.' });
        if (!(audio instanceof File)) return jsonRes(req, 400, { error: '녹음 WAV 파일이 필요합니다.' });

        const userWav = new Uint8Array(await audio.arrayBuffer());
        if (userWav.byteLength > MAX_SINGLE_AUDIO_BYTES) {
          return jsonRes(req, 413, { error: '녹음 파일이 6MB를 초과했습니다. 2분 30초 이내로 녹음해 주세요.' });
        }
        if (!isValidWavHeader(userWav)) {
          return jsonRes(req, 400, { error: 'PCM WAV 파일만 평가할 수 있습니다.' });
        }

        // Server-side PCM speech presence gate BEFORE Storage upload / DB insert / Gemini call!
        const speechGate = analyzeSpeechPresence(userWav);
        if (!speechGate.ok) {
          return jsonRes(req, 422, {
            error_code: speechGate.reason ?? 'no_speech',
            error:
              speechGate.reason === 'too_short'
                ? '녹음이 너무 짧아 평가할 수 없습니다. 한 문장 이상 읽어 주세요.'
                : '목소리가 거의 들리지 않습니다. 마이크를 확인하고 다시 녹음해 주세요.',
            gate: { peakDbfs: speechGate.peakDbfs, activeSec: speechGate.activeSec },
          });
        }

        const script = await store.getScript(scriptId);
        if (!script) return jsonRes(req, 404, { error: '방송문을 찾을 수 없습니다.' });

        const clientMetrics = sanitizeMetrics(safeJsonParse(fd.get('client_metrics'), {}));
        const wavDur = getWavDurationSec(userWav);
        const durationSec = wavDur > 0 ? wavDur : Number(clientMetrics?.durationSec ?? 0);
        const status = aiEnabled ? 'pending' : 'acoustic_only';

        // Persist user WAV + insert attempt row + pre-sign URL (runs IN PARALLEL with Gemini when aiEnabled!)
        const persistAttempt = async (): Promise<{ attempt: any; userWavPath: string; userAudioUrl: string }> => {
          let attemptId = UUID_RE.test(rawAttemptId) ? rawAttemptId : crypto.randomUUID();
          if (UUID_RE.test(rawAttemptId)) {
            const dup = await store.getAttempt(attemptId);
            if (dup) attemptId = crypto.randomUUID();
          }
          const userWavPath = `attempts/${scriptId}/${attemptId}.wav`;
          await store.uploadObject(userWavPath, userWav, 'audio/wav');
          try {
            const [attempt, userAudioUrl] = await Promise.all([
              store.insertAttempt({
                id: attemptId,
                script_id: scriptId,
                status,
                error_message: null,
                user_wav_path: userWavPath,
                duration_sec: Number.isFinite(durationSec) && durationSec >= 0 ? durationSec : 0,
                client_metrics: clientMetrics,
                total_score: null,
                rubric: null,
                feedback: null,
                ai_model: aiEnabled ? resolveModelId(mode) : null,
              }),
              store.signObjectUrl(userWavPath).catch(() => ''),
            ]);
            return { attempt, userWavPath, userAudioUrl };
          } catch (insertErr) {
            await store.removeObjects([userWavPath]).catch(() => {});
            throw insertErr;
          }
        };

        if (!aiEnabled) {
          const { attempt, userWavPath, userAudioUrl } = await persistAttempt();
          const finalUrl = userAudioUrl || (await store.signObjectUrl(userWavPath));
          return jsonRes(req, 200, {
            attempt_id: attempt.id,
            status: attempt.status,
            aiEnabled: false,
            attempt: { ...attempt, user_audio_url: finalUrl },
          });
        }

        // Launch Storage upload + DB insert + URL sign AND Gemini inference at the exact same millisecond!
        const evalAbort = new AbortController();
        const persistJob = persistAttempt();
        // Attach immediate rejection handler so persist failure never causes an unhandled rejection
        const attemptOnlyPromise = persistJob.then(
          (p) => p.attempt,
          () => {
            evalAbort.abort();
            return null;
          },
        );
        const aiJob = scheduleAiEval(attemptOnlyPromise, script, mode, {
          userWav,
          clientMetrics,
          durationSec,
          signal: evalAbort.signal,
        });

        let attempt: any;
        let userWavPath: string;
        let userAudioUrl: string;
        try {
          ({ attempt, userWavPath, userAudioUrl } = await persistJob);
        } catch (persistErr) {
          evalAbort.abort();
          throw persistErr;
        }
        let finalAttempt = attempt;
        if (syncWaitMs > 0) {
          let syncTimer: ReturnType<typeof setTimeout> | undefined;
          try {
            const quick = await Promise.race([
              aiJob,
              new Promise<null>((resolve) => {
                syncTimer = setTimeout(() => resolve(null), syncWaitMs);
              }),
            ]);
            if (quick && typeof quick === 'object' && typeof quick.id === 'string') {
              finalAttempt = quick;
            }
          } finally {
            if (syncTimer !== undefined) clearTimeout(syncTimer);
          }
        }

        const finalAudioUrl = userAudioUrl || (await store.signObjectUrl(userWavPath));
        return jsonRes(req, 200, {
          attempt_id: finalAttempt.id,
          status: finalAttempt.status,
          aiEnabled,
          attempt: { ...finalAttempt, user_audio_url: finalAudioUrl },
        });
      }

      // 8. POST /attempts/:id/re-evaluate
      const reEvalMatch = path.match(/^\/attempts\/([^/]+)\/re-evaluate$/);
      if (req.method === 'POST' && reEvalMatch && UUID_RE.test(reEvalMatch[1])) {
        const attemptId = reEvalMatch[1];
        const rawAttempt = await store.getAttempt(attemptId);
        if (!rawAttempt) return jsonRes(req, 404, { error: '연습 기록을 찾을 수 없습니다.' });
        const attempt = await normalizeStaleAttempt(rawAttempt);

        if (!aiEnabled) {
          return jsonRes(req, 503, {
            attempt_id: attempt.id,
            status: attempt.status,
            aiEnabled: false,
            error: 'AI API 키가 아직 연결되지 않았습니다. API 키 설정 후 다시 실행해 주세요.',
          });
        }
        if (attempt.status === 'pending') {
          return jsonRes(req, 409, {
            attempt_id: attempt.id,
            status: 'pending',
            error: '이미 AI 평가가 진행 중입니다. 잠시 후 결과를 확인해 주세요.',
          });
        }

        const script = await store.getScript(attempt.script_id);
        if (!script) return jsonRes(req, 404, { error: '방송문을 찾을 수 없습니다.' });
        const body = await req.json().catch(() => ({}));
        const mode = body?.mode === 'flash' ? 'flash' : 'pro';

        const updated = await store.updateAttemptIf(
          attemptId,
          { notStatus: 'pending' },
          {
            status: 'pending',
            error_message: null,
            total_score: null,
            rubric: null,
            feedback: null,
            ai_model: resolveModelId(mode),
            updated_at: new Date().toISOString(),
          },
        );
        if (!updated) {
          return jsonRes(req, 409, {
            attempt_id: attemptId,
            status: 'pending',
            error: '이미 AI 평가가 진행 중입니다. 잠시 후 결과를 확인해 주세요.',
          });
        }
        scheduleAiEval(updated, script, mode);
        return jsonRes(req, 200, { attempt_id: attemptId, status: 'pending', aiEnabled: true });
      }

      // 9. GET /attempts & GET /attempts/:id & DELETE /attempts/:id
      if (req.method === 'GET' && path === '/attempts') {
        const scriptId = url.searchParams.get('script_id') ?? undefined;
        if (scriptId && !UUID_RE.test(scriptId)) {
          return jsonRes(req, 400, { error: '유효한 script_id가 아닙니다.' });
        }
        const rows = await store.listAttempts(scriptId);
        const [normalized, signedMap] = await Promise.all([
          Promise.all(rows.map((raw) => normalizeStaleAttempt(raw))),
          batchSignUrls(rows.map((r) => r.user_wav_path)),
        ]);
        const withUrls = normalized.map((a) => ({
          ...a,
          user_audio_url: signedMap.get(a.user_wav_path) ?? '',
        }));
        return jsonRes(req, 200, { attempts: withUrls, aiEnabled });
      }

      const attemptMatch = path.match(/^\/attempts\/([^/]+)$/);
      if (attemptMatch && UUID_RE.test(attemptMatch[1])) {
        const attemptId = attemptMatch[1];
        if (req.method === 'GET') {
          const raw = await store.getAttempt(attemptId);
          if (!raw) return jsonRes(req, 404, { error: '연습 기록을 찾을 수 없습니다.' });
          const row = await normalizeStaleAttempt(raw);
          return jsonRes(req, 200, {
            attempt: { ...row, user_audio_url: await store.signObjectUrl(row.user_wav_path) },
            aiEnabled,
          });
        }
        if (req.method === 'DELETE') {
          const cur = await store.getAttempt(attemptId);
          if (!cur) return jsonRes(req, 404, { error: '연습 기록을 찾을 수 없습니다.' });
          await store.deleteAttempt(attemptId);
          if (cur.user_wav_path) await store.removeObjects([cur.user_wav_path]).catch(() => {});
          return jsonRes(req, 200, { ok: true });
        }
      }

      return jsonRes(req, 404, { error: 'Not found' });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('pa-coach error:', msg);
      return jsonRes(req, 500, { error: '서버 처리 중 오류가 발생했습니다.' });
    }
  };
}

export const API_BASE = 'https://tcbooffrdacfatywdzcm.supabase.co/functions/v1/pa-coach';

export const PA_STORAGE_KEYS = {
  token: 'pa:token',
  expiresAt: 'pa:expiresAt',
  lang: 'pa:lang',
  mode: 'pa:mode',
};

export function getSavedToken() {
  try {
    const token = localStorage.getItem(PA_STORAGE_KEYS.token) || '';
    const exp = localStorage.getItem(PA_STORAGE_KEYS.expiresAt) || '';
    if (!token) return '';
    if (exp && new Date(exp).getTime() <= Date.now()) {
      clearSavedToken();
      return '';
    }
    return token;
  } catch {
    return '';
  }
}

export function saveToken(token, expiresAt) {
  try {
    localStorage.setItem(PA_STORAGE_KEYS.token, token);
    if (expiresAt) localStorage.setItem(PA_STORAGE_KEYS.expiresAt, expiresAt);
  } catch {
    // ignore storage quota errors
  }
}

export function clearSavedToken() {
  try {
    localStorage.removeItem(PA_STORAGE_KEYS.token);
    localStorage.removeItem(PA_STORAGE_KEYS.expiresAt);
  } catch {
    // ignore
  }
}

export function createApiClient({ onUnauthorized } = {}) {
  async function request(path, options = {}) {
    const headers = new Headers(options.headers || {});
    if (!options.skipAuth) {
      const token = getSavedToken();
      if (token) headers.set('Authorization', `Bearer ${token}`);
    }
    const timeoutMs = options.timeoutMs || (options.body instanceof FormData ? 60_000 : 25_000);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let res;
    try {
      res = await fetch(`${API_BASE}${path}`, {
        ...options,
        headers,
        signal: controller.signal,
      });
    } catch (netErr) {
      const isAbort = netErr && netErr.name === 'AbortError';
      const err = new Error(
        isAbort
          ? '서버 응답 시간이 초과되었습니다. Wi-Fi 연결을 확인하고 다시 시도해 주세요.'
          : '네트워크 연결이 불안정합니다. Wi-Fi 상태를 확인하고 다시 시도해 주세요.',
      );
      err.status = 0;
      throw err;
    } finally {
      clearTimeout(timer);
    }

    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text.slice(0, 200) };
    }
    if (res.status === 401 && !options.skipAuth) {
      clearSavedToken();
      if (typeof onUnauthorized === 'function') onUnauthorized(data.error || '인증이 만료되었습니다. 다시 접속 코드를 입력해 주세요.');
    }
    if (!res.ok) {
      const err = new Error(data.error || `요청 오류 (${res.status})`);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  return {
    verifyPin(pin) {
      return request('/verify', {
        method: 'POST',
        skipAuth: true,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      });
    },
    getScripts() {
      return request('/scripts');
    },
    createScript(formData) {
      return request('/scripts', { method: 'POST', body: formData });
    },
    updateScript(id, patch) {
      return request(`/scripts/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(patch),
      });
    },
    deleteScript(id) {
      return request(`/scripts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
    updateRubricTarget(lang, targetScore) {
      return request(`/rubrics/${encodeURIComponent(lang)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target_score: targetScore }),
      });
    },
    evaluateAudio(formData) {
      return request('/evaluate', { method: 'POST', body: formData });
    },
    reEvaluateAttempt(id, mode = 'pro') {
      return request(`/attempts/${encodeURIComponent(id)}/re-evaluate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode }),
      });
    },
    getAttempts(scriptId) {
      const q = scriptId ? `?script_id=${encodeURIComponent(scriptId)}` : '';
      return request(`/attempts${q}`);
    },
    getAttempt(id) {
      return request(`/attempts/${encodeURIComponent(id)}`);
    },
    deleteAttempt(id) {
      return request(`/attempts/${encodeURIComponent(id)}`, { method: 'DELETE' });
    },
  };
}

import { describe, it, expect, beforeEach, vi } from 'vitest';
import {
  backupSession, clearBackup, readBackupUser,
  isRetryableAuthError, restoreSessionIfMissing,
} from './auth-session-backup.js';

const KEY = 'sb-test-auth-token';

beforeEach(() => {
  const store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  });
  vi.stubGlobal('navigator', { onLine: true });
});

describe('auth-session-backup', () => {
  it('backupSession + readBackupUser 로 사용자 정보를 보존한다', () => {
    backupSession(KEY, {
      access_token: 'at',
      refresh_token: 'rt',
      user: { id: 'u1', email: 'leftjap@gmail.com' },
    });
    expect(readBackupUser(KEY)).toEqual({ id: 'u1', email: 'leftjap@gmail.com' });
    clearBackup(KEY);
    expect(readBackupUser(KEY)).toBeNull();
  });

  it('네트워크(일시) 오류에서는 백업을 삭제하지 않는다 (A13)', async () => {
    backupSession(KEY, { access_token: 'at', refresh_token: 'rt', user: { id: 'u1', email: 'leftjap@gmail.com' } });
    const sb = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        setSession: vi.fn(async () => ({
          data: { session: null },
          error: { name: 'AuthRetryableFetchError', message: 'Failed to fetch', status: 0 },
        })),
      },
    };
    const res = await restoreSessionIfMissing(sb, KEY);
    expect(res.restored).toBe(false);
    expect(res.reason).toBe('network-error');
    expect(readBackupUser(KEY)).toEqual({ id: 'u1', email: 'leftjap@gmail.com' });
  });

  it('서버의 400/401 거부는 백업을 폐기한다', async () => {
    backupSession(KEY, { access_token: 'at', refresh_token: 'rt', user: { id: 'u1', email: 'leftjap@gmail.com' } });
    const sb = {
      auth: {
        getSession: vi.fn(async () => ({ data: { session: null }, error: null })),
        setSession: vi.fn(async () => ({
          data: { session: null },
          error: { name: 'AuthApiError', message: 'Invalid Refresh Token', status: 400 },
        })),
      },
    };
    const res = await restoreSessionIfMissing(sb, KEY);
    expect(res.restored).toBe(false);
    expect(res.reason).toBe('restore-failed');
    expect(readBackupUser(KEY)).toBeNull();
  });

  it('오프라인이면 네트워크 요청 없이 백업을 유지한다', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    backupSession(KEY, { access_token: 'at', refresh_token: 'rt', user: { id: 'u1', email: 'leftjap@gmail.com' } });
    const sb = { auth: { getSession: vi.fn(), setSession: vi.fn() } };
    const res = await restoreSessionIfMissing(sb, KEY);
    expect(res).toEqual({ restored: false, reason: 'offline' });
    expect(sb.auth.setSession).not.toHaveBeenCalled();
    expect(readBackupUser(KEY)).toEqual({ id: 'u1', email: 'leftjap@gmail.com' });
  });

  it('isRetryableAuthError 분류', () => {
    expect(isRetryableAuthError({ name: 'AuthRetryableFetchError' })).toBe(true);
    expect(isRetryableAuthError({ status: 503 })).toBe(true);
    expect(isRetryableAuthError({ message: 'TypeError: Failed to fetch' })).toBe(true);
    expect(isRetryableAuthError({ status: 400, message: 'invalid_grant' })).toBe(false);
  });
});

import { beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildSoyounMail, toRawMime, isMailable, createSoyounMailer } from './soyoun-mail.mjs';

const entry = {
  id: 'e-1', kind: 'soyoun_navi', is_shared: true, deleted_at: null,
  title: '오늘 산책', content: '<p>공원에 갔다.</p><p>A &amp; B&nbsp;좋음</p>',
  created_at: '2026-12-12T16:30:00Z', // 서울 기준 2026-12-13
  kind_number: 12,
};

function decodeRaw(raw) {
  return Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
}

describe('buildSoyounMail', () => {
  it('uses the exact subject prefix, Seoul date and title; body is plain text ending with entry_id', () => {
    const m = buildSoyounMail(entry);
    expect(m.subject).toBe('[투데이 소연 새 글] 2026-12-13 오늘 산책');
    expect(m.body).toBe('공원에 갔다.\nA & B 좋음\n\nentry_id: e-1\nlink: https://leftjap.github.io/apps/today/#/navi/soyoun/12');
  });
  it('omits the link line when the entry has no number yet', () => {
    expect(buildSoyounMail({ ...entry, kind_number: null }).body).toMatch(/entry_id: e-1$/);
  });
  it('omits the title when it is empty', () => {
    expect(buildSoyounMail({ ...entry, title: '' }).subject).toBe('[투데이 소연 새 글] 2026-12-13');
  });
});

describe('isMailable', () => {
  it('accepts only shared, live soyoun_navi entries with text', () => {
    expect(isMailable(entry)).toBe(true);
    expect(isMailable({ ...entry, kind: 'navi' })).toBe(false);
    expect(isMailable({ ...entry, is_shared: false })).toBe(false);
    expect(isMailable({ ...entry, deleted_at: '2026-12-13T00:00:00Z' })).toBe(false);
    expect(isMailable({ ...entry, content: '<p>&nbsp;</p>' })).toBe(false);
  });
});

describe('toRawMime', () => {
  it('encodes UTF-8 subject and body', () => {
    const mime = decodeRaw(toRawMime({ address: 'me@example.com', entryId: 'e-1', ...buildSoyounMail(entry), date: new Date('2026-12-13T00:00:00Z') }));
    expect(mime).toMatch(/^From: today-soyoun@today\.invalid\r\nTo: me@example\.com\r\n/); // 본인 주소를 From 에 두면 Gmail 이 SENT·INBOX 를 붙인다
    const subj = mime.match(/Subject: =\?UTF-8\?B\?([^?]+)\?=/)[1];
    expect(Buffer.from(subj, 'base64').toString('utf8')).toBe('[투데이 소연 새 글] 2026-12-13 오늘 산책');
    const body = mime.split('\r\n\r\n')[1];
    expect(Buffer.from(body.replace(/\r\n/g, ''), 'base64').toString('utf8')).toContain('entry_id: e-1');
  });
});

describe('createSoyounMailer', () => {
  let dir, calls, fetchImpl, logs;
  const config = { client_id: 'cid', client_secret: 'csecret', refresh_token: 'rtok', label_id: 'Label_9', address: 'me@example.com' };
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'soyoun-mail-'));
    fs.writeFileSync(path.join(dir, 'gmail.json'), JSON.stringify(config));
    calls = [];
    logs = [];
    fetchImpl = async (url, init) => {
      calls.push({ url, init });
      if (url.startsWith('https://oauth2.googleapis.com/token')) return { ok: true, json: async () => ({ access_token: 'atok', expires_in: 3600 }) };
      return { ok: true, json: async () => ({ id: 'msg-1' }) };
    };
  });
  const make = (now = Date.parse('2026-12-12T00:00:00Z')) => createSoyounMailer({
    configFile: path.join(dir, 'gmail.json'), stateFile: path.join(dir, 'state.json'),
    fetchImpl, log: (...a) => logs.push(a.join(' ')), now: () => now,
  });

  it('inserts once with only the label (no INBOX/UNREAD) and never resends', async () => {
    const mailer = make();
    expect(await mailer.mail(entry)).toBe('sent');
    expect(await mailer.mail({ ...entry, content: '<p>수정됨</p>' })).toBe('already');
    expect(await make().mail(entry)).toBe('already'); // 재시작 후에도
    const inserts = calls.filter(c => c.url.includes('/messages'));
    expect(inserts).toHaveLength(1);
    expect(inserts[0].url).toBe('https://gmail.googleapis.com/gmail/v1/users/me/messages?internalDateSource=dateHeader');
    expect(inserts[0].init.headers.Authorization).toBe('Bearer atok');
    expect(JSON.parse(inserts[0].init.body).labelIds).toEqual(['Label_9']);
  });
  it('does not mail entries created before the first run, nor non-soyoun entries', async () => {
    const mailer = make(Date.parse('2026-12-14T00:00:00Z'));
    expect(await mailer.mail(entry)).toBe('skipped');
    expect(await mailer.mail({ ...entry, id: 'e-2', kind: 'navi', created_at: '2026-12-15T00:00:00Z' })).toBe('skipped');
    expect(calls).toHaveLength(0);
  });
  it('does not mark as sent when Gmail fails, and keeps secrets out of logs', async () => {
    fetchImpl = async (url) => {
      calls.push({ url });
      if (url.startsWith('https://oauth2')) return { ok: true, json: async () => ({ access_token: 'atok', expires_in: 3600 }) };
      return { ok: false, status: 500, text: async () => 'boom' };
    };
    const mailer = make();
    expect(await mailer.mail(entry)).toBe('error');
    fetchImpl = async (url, init) => { calls.push({ url, init }); return url.startsWith('https://oauth2') ? { ok: true, json: async () => ({ access_token: 'atok', expires_in: 3600 }) } : { ok: true, json: async () => ({ id: 'm' }) }; };
    expect(await make().mail(entry)).toBe('sent');
    expect(logs.join('\n')).not.toMatch(/csecret|rtok|atok|공원/);
  });
  it('skips quietly while Gmail is not configured', async () => {
    fs.rmSync(path.join(dir, 'gmail.json'));
    const mailer = make();
    expect(await mailer.mail(entry)).toBe('unconfigured');
    expect(await mailer.mail(entry)).toBe('unconfigured');
    expect(calls).toHaveLength(0);
    expect(logs.filter(l => l.includes('미설정'))).toHaveLength(1);
  });
  it('dry run builds the message without calling Gmail or recording state', async () => {
    const mailer = make();
    const r = await mailer.mail(entry, { dryRun: true });
    expect(r).toBe('dry-run');
    expect(calls).toHaveLength(0);
    expect(await mailer.mail(entry)).toBe('sent');
  });
});

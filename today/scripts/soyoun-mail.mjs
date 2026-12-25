/**
 * 소연(soyoun_navi) 공유 글을 지오 Gmail 에 한 번씩 넣는다.
 * Gmail API messages.insert 로 INBOX·UNREAD 없이 라벨만 붙여 넣으므로 받은편지함·휴대폰 알림에 나타나지 않는다.
 *
 * 설정 파일(맥 안에만, chmod 600): {client_id, client_secret, refresh_token, label_id, address}
 * 상태 파일: {since, sent: [entry_id]} — 처음 실행한 시각 이후에 만든 글만, 글마다 한 번 보낸다.
 */
import fs from 'node:fs';
import path from 'node:path';
import { htmlToText } from '../supabase/functions/ai-comment/logic.js';

export const SUBJECT_PREFIX = '[투데이 소연 새 글] ';
export const SOYOUN_USER_ID = 'aeafd9a7-4094-4e7c-a621-188d6b2e336d';
const INSERT_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages?internalDateSource=dateHeader';
// 앱의 공유 링크와 같은 형식 (src/features/entries.js buildEntryShareUrl).
const APP_URL = 'https://leftjap.github.io/apps/today/';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const plain = (html) => htmlToText(html).replace(/&nbsp;/g, ' ');
const seoulDate = (iso) => new Date(iso).toLocaleDateString('sv-SE', { timeZone: 'Asia/Seoul' });

export function isSoyounNaviEntry(e) {
  if (!e) return false;
  if (e.kind === 'soyoun_navi') return true;
  return e.kind === 'navi' && e.owner_id === SOYOUN_USER_ID;
}

export function isMailable(e) {
  return isSoyounNaviEntry(e) && e.is_shared === true && !e.deleted_at && plain(e.content).trim() !== '';
}

export function buildSoyounMail(e) {
  return {
    subject: `${SUBJECT_PREFIX}${seoulDate(e.created_at)} ${e.title || ''}`.trim(),
    body: `${plain(e.content)}\n\nentry_id: ${e.id}`
      + (e.kind_number != null ? `\nlink: ${APP_URL}#/navi/soyoun/${e.kind_number}` : ''),
  };
}

const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

export function toRawMime({ address, entryId, subject, body, date = new Date() }) {
  const mime = [
    // From 이 계정 본인 주소면 Gmail 이 SENT·INBOX 를 덧붙인다.
    'From: today-soyoun@today.invalid', `To: ${address}`,
    `Subject: =?UTF-8?B?${b64(subject)}?=`,
    `Date: ${date.toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <today-soyoun-${entryId}@today.local>`,
    'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', 'Content-Transfer-Encoding: base64',
    '', b64(body).replace(/.{76}/g, '$&\r\n'),
  ].join('\r\n');
  return Buffer.from(mime, 'utf8').toString('base64url');
}

export function createSoyounMailer({ configFile, stateFile, fetchImpl = fetch, log = console.log, now = Date.now }) {
  let token = null;
  let warned = false;
  const inFlight = new Set();

  function readState() {
    try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch {}
    const s = { since: new Date(now()).toISOString(), sent: [] };
    writeState(s);
    return s;
  }
  function writeState(s) {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(s), { mode: 0o600 });
  }

  async function accessToken(cfg) {
    if (token && token.expires > now() + 60000) return token.value;
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: cfg.client_id, client_secret: cfg.client_secret, refresh_token: cfg.refresh_token, grant_type: 'refresh_token' }).toString(),
    });
    if (!res.ok) throw new Error(`token refresh HTTP ${res.status}`);
    const j = await res.json();
    token = { value: j.access_token, expires: now() + (j.expires_in || 3600) * 1000 };
    return token.value;
  }

  async function mail(e, { dryRun = false, ignoreSince = false } = {}) {
    if (!isMailable(e)) return 'skipped';
    const state = readState();
    if (state.sent.includes(e.id)) return 'already';
    if (!ignoreSince && new Date(e.created_at) < new Date(state.since)) return 'skipped';
    const msg = buildSoyounMail(e);
    if (dryRun) { log(`[dry-run] soyoun-mail ${e.id}: ${msg.subject} (본문 ${msg.body.length}자)`); return 'dry-run'; }
    let cfg;
    try { cfg = JSON.parse(fs.readFileSync(configFile, 'utf8')); } catch {
      if (!warned) { log('soyoun-mail: Gmail 미설정 → 메일 생략'); warned = true; }
      return 'unconfigured';
    }
    if (inFlight.has(e.id)) return 'already';
    inFlight.add(e.id);
    try {
      const res = await fetchImpl(INSERT_URL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${await accessToken(cfg)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw: toRawMime({ address: cfg.address, entryId: e.id, ...msg, date: new Date(now()) }), labelIds: [cfg.label_id] }),
      });
      if (!res.ok) throw new Error(`insert HTTP ${res.status}`);
      const latest = readState();
      latest.sent.push(e.id);
      writeState(latest);
      log(`soyoun-mail sent ${e.id}`);
      return 'sent';
    } catch (err) {
      log(`soyoun-mail failed ${e.id}: ${err.message}`);
      return 'error';
    } finally {
      inFlight.delete(e.id);
    }
  }

  return { mail };
}

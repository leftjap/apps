#!/usr/bin/env node
/**
 * 소연 글 메일용 Gmail 인증 (한 번만 실행).
 *   node scripts/soyoun-mail-auth.mjs <다운로드한 OAuth 클라이언트 JSON> <Gmail 주소> <라벨 ID>
 * 브라우저에서 동의하면 ~/.config/navi-daemon/gmail.json (chmod 600) 에 저장한다.
 * 권한은 gmail.insert 하나뿐: 메일을 넣을 수만 있고 읽거나 보낼 수 없다.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

const [clientFile, address, labelId] = process.argv.slice(2);
if (!clientFile || !address || !labelId) {
  console.log('usage: node scripts/soyoun-mail-auth.mjs <client.json> <address> <label_id>');
  process.exit(1);
}
const raw = JSON.parse(fs.readFileSync(clientFile, 'utf8'));
const { client_id, client_secret } = raw.installed || raw.web || raw;
const OUT = path.join(os.homedir(), '.config/navi-daemon/gmail.json');

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const code = url.searchParams.get('code');
  if (!code) { res.end('no code'); return; }
  const redirect_uri = `http://127.0.0.1:${server.address().port}`;
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ code, client_id, client_secret, redirect_uri, grant_type: 'authorization_code' }).toString(),
  });
  const j = await r.json();
  if (!j.refresh_token) {
    res.end('실패: refresh_token 없음. 터미널을 확인하세요.');
    console.log(`token exchange failed: HTTP ${r.status} ${j.error || ''}`);
    process.exit(1);
  }
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  fs.writeFileSync(OUT, JSON.stringify({ client_id, client_secret, refresh_token: j.refresh_token, label_id: labelId, address }), { mode: 0o600 });
  fs.chmodSync(OUT, 0o600);
  res.end('완료. 이 창을 닫아도 됩니다.');
  console.log(`saved ${OUT}`);
  server.close();
});

server.listen(0, '127.0.0.1', () => {
  const auth = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  auth.search = new URLSearchParams({
    client_id, redirect_uri: `http://127.0.0.1:${server.address().port}`, response_type: 'code',
    scope: 'https://www.googleapis.com/auth/gmail.insert', access_type: 'offline', prompt: 'consent', login_hint: address,
  }).toString();
  console.log(`브라우저에서 동의하세요:\n${auth}`);
  execFile('open', [auth.toString()]);
});

#!/usr/bin/env node
import { createClient } from '@supabase/supabase-js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv, promisify } from 'node:util';
import { AI_EDIT_CUSTOM_MENU, AI_EDIT_MENUS, checkInstruction, checkSource, countNonSpace } from '../src/features/aiEditRules.js';
import { customQuantityLine, fillPrompt, loadConfig, quantityLine, splitAlternatives } from './ai-edit-lib.mjs';

const TABLE = 'today_ai_edits';
const HOME = os.homedir();
const PATH = '/opt/homebrew/bin:/usr/bin:/bin';
const CONFIG_DIR = path.join(HOME, '.config/today-ai-edit');
const CLAUDE = '/opt/homebrew/bin/claude';
const CLAUDE_ARGS = ['-p', '--model', 'opus', '--effort', 'medium', '--safe-mode',
  '--setting-sources', '', '--no-session-persistence', '--tools', '',
  '--strict-mcp-config', '--output-format', 'text', '--'];
const SWEEP_MS = 10_000;
const CLEANUP_MS = 60 * 60 * 1000;
const STALE_MS = 11 * 60 * 1000;
const RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const CONCURRENCY = 2;
const execFileP = promisify(execFile);

function writeLog(message) {
  process.stdout.write(`${new Date().toISOString()} ${message}\n`);
}

function runFile(file, args, options) {
  const task = execFileP(file, args, options);
  task.child.stdin.end();
  return task;
}

async function claudePass(input, { runClaude = runFile, oauthToken, tmpDir = os.tmpdir() }) {
  const cwd = fs.mkdtempSync(path.join(tmpDir, 'today-ai-edit-'));
  try {
    const { stdout } = await runClaude(CLAUDE, [...CLAUDE_ARGS, input], {
      cwd,
      env: { HOME, PATH, TMPDIR: cwd, CLAUDE_CODE_OAUTH_TOKEN: oauthToken, CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' },
      timeout: 200_000,
      killSignal: 'SIGKILL',
      maxBuffer: 8 * 1024 * 1024,
    });
    return stdout;
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}

async function generate(row, deps) {
  const { menu, source } = row;
  const { ok, n } = checkSource(source);
  const custom = menu === AI_EDIT_CUSTOM_MENU;
  const instruction = custom ? checkInstruction(row.instruction) : null;
  if (!ok || !(custom ? instruction.ok : AI_EDIT_MENUS.includes(menu))) return { n, error: '요청을 확인해 주세요' };

  let input;
  try {
    const configDir = deps.configDir ?? CONFIG_DIR;
    const ratios = loadConfig(configDir);
    const template = fs.readFileSync(path.join(configDir, 'prompts', custom ? '_직접.txt' : menu + '.txt'), 'utf8');
    input = custom
      ? fillPrompt(template, source, customQuantityLine(n), instruction.value)
      : fillPrompt(template, source, quantityLine(n, ratios[menu]));
  } catch (error) {
    let reason = error.message;
    if (error instanceof SyntaxError) reason = 'ratios.json JSON 형식 오류';
    else if (error.code) reason = error.path ? `${path.basename(error.path)} ${error.code}` : error.code;
    return { n, error: '맥에 지시문 설정이 없습니다', reason };
  }

  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const results = splitAlternatives(await claudePass(input, deps));
      if (results) return { n, results };
    }
    return { n, error: '결과를 세 안으로 나누지 못했습니다' };
  } catch (error) {
    // execFile errors may include the entire command and model output.
    if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return { n, error: '생성에 실패했습니다', reason: 'Claude 출력 크기 초과' };
    }
    if (error.killed && error.signal === 'SIGKILL') {
      return { n, error: '시간이 너무 오래 걸렸습니다' };
    }
    const details = [error.code, error.signal].filter(value => value != null).join(', ');
    return { n, error: '생성에 실패했습니다', reason: details ? `Claude 실행 오류 (${details})` : 'Claude 실행 오류' };
  }
}

export async function processRequest(row, deps) {
  const { sb, now = Date.now, log = writeLog, dryRun = false, retryError = false } = deps;
  if (row.status !== 'pending' && !(retryError && row.status === 'error')) return false;

  const started = now();
  const id = row.id;
  if (!dryRun) {
    const { data, error } = await sb.from(TABLE)
      .update({ status: 'running', claimed_at: new Date(started).toISOString(), finished_at: null, error: null, results: null })
      .eq('id', id).eq('status', row.status).select('id,menu,source,instruction,claimed_at').maybeSingle();
    if (error) throw new Error('요청을 잡지 못했습니다');
    if (!data) return false;
    row = data;
  }

  const { n, results, error, reason } = await generate(row, deps);
  const finished = now();
  const seconds = (finished - started) / 1000;
  if (dryRun) {
    if (error) log(reason ?? error);
    else log(`dry-run ${results.map(countNonSpace).join(', ')}자 ${seconds}초`);
    return !error;
  }

  const status = error ? 'error' : 'done';
  const { data, error: saveError } = await sb.from(TABLE)
    .update({ status, results: results ?? null, error: error ?? null, finished_at: new Date(finished).toISOString() })
    .eq('id', id).eq('status', 'running').eq('claimed_at', row.claimed_at).select('id').maybeSingle();
  if (saveError) throw new Error('요청 결과를 저장하지 못했습니다');
  const menu = row.menu === AI_EDIT_CUSTOM_MENU || AI_EDIT_MENUS.includes(row.menu) ? row.menu : '-';
  const summary = `${id} ${menu} ${n}자 ${seconds}초`;
  log(data ? `${summary} ${status}${error ? ' ' + (reason ?? error) : ''}` : `${summary} 취소`);
  return Boolean(data && !error);
}

export async function runOnce(id, deps) {
  const { sb, log = writeLog } = deps;
  const { data, error } = await sb.from(TABLE).select('id,menu,source,instruction,status').eq('id', id).maybeSingle();
  if (error) throw new Error('요청을 읽지 못했습니다');
  if (!data || !['pending', 'error'].includes(data.status)) {
    log('처리 가능한 요청이 없습니다');
    return false;
  }
  return processRequest(data, { ...deps, retryError: true });
}

export async function startDaemon(deps) {
  const { sb, now = Date.now, log = writeLog } = deps;
  const inflight = new Set();
  const queue = [];
  let active = 0;
  let sweeping = false;

  function drain() {
    while (active < CONCURRENCY && queue.length) {
      const row = queue.shift();
      active++;
      processRequest(row, deps).catch(() => log(`${row.id} 요청 처리 오류`)).finally(() => {
        active--;
        inflight.delete(row.id);
        drain();
      });
    }
  }

  function enqueue(row) {
    if (row?.status !== 'pending' || inflight.has(row.id)) return;
    inflight.add(row.id);
    queue.push(row);
    drain();
  }

  async function recoverRunning(olderThan) {
    const query = sb.from(TABLE).update({
      status: 'error', error: '생성이 중단되었습니다', finished_at: new Date(now()).toISOString(),
    }).eq('status', 'running');
    if (olderThan) query.lt('claimed_at', olderThan);
    const { error } = await query;
    if (error) throw new Error('중단된 요청을 정리하지 못했습니다');
  }

  async function sweep() {
    if (sweeping) return;
    sweeping = true;
    try {
      await recoverRunning(new Date(now() - STALE_MS).toISOString()).catch(() => log('중단된 요청 정리 오류'));
      const { data, error } = await sb.from(TABLE).select('id,status')
        .eq('status', 'pending').order('created_at').limit(10);
      if (error) throw new Error('대기 요청 조회 오류');
      data.forEach(enqueue);
    } catch {
      log('대기 요청 조회 오류');
    } finally {
      sweeping = false;
    }
  }

  async function cleanup() {
    const { error } = await sb.from(TABLE).delete().lt('created_at', new Date(now() - RETENTION_MS).toISOString());
    if (error) throw new Error('만료된 요청 삭제 오류');
  }

  await recoverRunning();
  sb.channel('ai-edit-daemon')
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: TABLE }, event => enqueue(event.new))
    .subscribe(status => { if (status === 'SUBSCRIBED') void sweep(); });
  setInterval(sweep, SWEEP_MS);
  setInterval(() => cleanup().catch(() => log('만료된 요청 삭제 오류')), CLEANUP_MS);
  log('ai-edit-daemon started');
}

async function main(args) {
  const [mode, id, option] = args;
  if (args.length && (mode !== '--once' || !id || id.startsWith('--') || args.length > 3 || (option && option !== '--dry-run'))) {
    writeLog('사용법: node scripts/ai-edit-daemon.mjs [--once <요청 id> [--dry-run]]');
    process.exitCode = 1;
    return;
  }

  const envFile = fileURLToPath(new URL('../.env.local', import.meta.url));
  let env;
  let oauthToken;
  try {
    env = parseEnv(fs.readFileSync(envFile, 'utf8'));
    oauthToken = fs.readFileSync(path.join(HOME, '.config/navi-daemon/oauth-token'), 'utf8').trim();
  } catch {
    writeLog('Supabase 또는 Claude 인증 설정을 읽지 못했습니다');
    process.exitCode = 1;
    return;
  }
  const url = env.SUPABASE_URL || env.VITE_SUPABASE_URL;
  const key = env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !oauthToken) {
    writeLog('Supabase 또는 Claude 인증 설정이 없습니다');
    process.exitCode = 1;
    return;
  }

  const sb = createClient(url, key, { auth: { persistSession: false } });
  const deps = { sb, oauthToken, configDir: process.env.AI_EDIT_CONFIG_DIR };
  if (mode === '--once') {
    process.exitCode = await runOnce(id, { ...deps, dryRun: option === '--dry-run' }) ? 0 : 1;
    return;
  }
  await startDaemon(deps);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    await main(process.argv.slice(2));
  } catch {
    writeLog('AI 편집 데몬 실행 오류');
    process.exitCode = 1;
  }
}

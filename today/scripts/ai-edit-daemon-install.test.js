import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const installer = fileURLToPath(new URL('./ai-edit-daemon-install.sh', import.meta.url));

function install({ registered = true, exit = 5, retryExit = 0 } = {}) {
  const fixture = mkdtempSync(join(tmpdir(), 'today-ai-edit-install-'));
  const trace = join(fixture, 'trace');
  try {
    const launchctl = [
      '#!/bin/sh',
      'printf "%s\\n" "$1" >> "$INSTALL_TRACE"',
      'case "$1" in',
      '  print) test "$INSTALL_REGISTERED" = yes ;;',
      '  bootout) exit 0 ;;',
      '  bootstrap)',
      '    if [ -f "$INSTALL_TRACE.attempted" ]; then',
      '      status="$INSTALL_RETRY_EXIT"',
      '    else',
      '      touch "$INSTALL_TRACE.attempted"',
      '      status="$INSTALL_EXIT"',
      '    fi',
      '    if [ "$status" -ne 0 ]; then printf "Bootstrap failed: %s\\n" "$status" >&2; fi',
      '    exit "$status" ;;',
      'esac',
    ].join('\n');
    writeFileSync(join(fixture, 'launchctl'), launchctl, { mode: 0o700 });
    writeFileSync(join(fixture, 'plutil'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    writeFileSync(join(fixture, 'sleep'), '#!/bin/sh\nprintf "sleep %s\\n" "$1" >> "$INSTALL_TRACE"\n', { mode: 0o700 });
    const result = spawnSync('/bin/bash', [installer], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        HOME: fixture,
        PATH: `${fixture}:/usr/bin:/bin`,
        INSTALL_TRACE: trace,
        INSTALL_REGISTERED: registered ? 'yes' : 'no',
        INSTALL_EXIT: String(exit),
        INSTALL_RETRY_EXIT: String(retryExit),
      },
    });
    if (result.error) throw result.error;
    return { status: result.status, stderr: result.stderr, calls: readFileSync(trace, 'utf8').trimEnd().split('\n') };
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
}

describe('AI 편집 데몬 등록', () => {
  it('기존 데몬을 내린 직후 bootstrap 오류 5가 나면 한 번만 기다렸다 재시도한다', () => {
    expect(install()).toEqual({
      status: 0,
      stderr: 'Bootstrap failed: 5\n',
      calls: ['print', 'bootout', 'bootstrap', 'sleep 1', 'bootstrap'],
    });
  });

  it('재시도도 실패하면 마지막 오류를 반환한다', () => {
    const result = install({ retryExit: 7 });
    expect(result.status).toBe(7);
    expect(result.calls).toEqual(['print', 'bootout', 'bootstrap', 'sleep 1', 'bootstrap']);
    expect(result.stderr).toBe('Bootstrap failed: 5\nBootstrap failed: 7\n');
  });

  it.each([
    [{ registered: false }, 5, ['print', 'bootstrap']],
    [{ exit: 7 }, 7, ['print', 'bootout', 'bootstrap']],
  ])('신규 등록이나 오류 5 이외에는 재시도하지 않는다 (%j)', (scenario, status, calls) => {
    expect(install(scenario)).toMatchObject({ status, calls });
  });
});

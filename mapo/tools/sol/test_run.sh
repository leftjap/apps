#!/bin/bash
# tools/sol/run.sh 의 시험. 가짜 codex 로 넘기는 인자와 장부 줄을 본다(진짜 CLI 를 부르지 않는다).
# 쓰는 법: bash tools/sol/test_run.sh   (모두 통과하면 종료 0)
set -u
HERE="$(cd "$(dirname "$0")" && pwd)"
OKN=0; BADN=0
chk() { # 설명 기대 실제
  if [ "$2" = "$3" ]; then OKN=$((OKN + 1)); printf '  ok   %s = %s\n' "$1" "$3"
  else BADN=$((BADN + 1)); printf '  FAIL %s: 기대 %s, 실제 %s\n' "$1" "$2" "$3"; fi
}
T=$(mktemp -d /tmp/mapo-run-test.XXXXXX)
cat > "$T/codex" <<'FAKE'
#!/bin/bash
# 가짜 codex. 받은 인자를 한 줄에 하나씩 적는다.
printf '%s\n' "$@" > "$FAKE_ARGS"
echo "session id: 00000000-0000-0000-0000-000000000000"
FAKE
printf '#!/bin/bash\nprintf "3\\t1000\\t1000\\t5000\\t200\\n"\n' > "$T/usage"
chmod +x "$T/codex" "$T/usage"
printf '# 시험 지시문\n\n## 하지 않는 것\n- 없음\n\n## 답의 꼴\n한 줄. 고치지 않는다.\n' > "$T/brief.md"
run() { # 실행 이름, 남은 인자는 env 에 더할 변수
  n=$1; shift
  env CODEX="$T/codex" SOL_USAGE="$T/usage" SOL_OUT="$T/out" SOL_LEDGER="$T/ledger.tsv" SOL_PGREP=false \
    FAKE_ARGS="$T/args-$n" "$@" bash "$HERE/run.sh" "st-$n" "$n" medium "$T/brief.md" > "$T/run-$n.out" 2>&1
  echo $?
}
has() { grep -Fxc -- "$2" "$T/args-$1" 2>/dev/null | tr -d ' '; }

echo "① 기본: 사람이 기다리지 않는 실행이라 보통 등급으로 돌린다"
chk "① 종료" 0 "$(run a)"
chk "① 보통 등급을 넘김" 1 "$(has a 'service_tier="default"')"
chk "① 기본 모델" 1 "$(has a 'gpt-6.2-sol')"
chk "① 장부 메모는 비어 있음" "" "$(tail -1 "$T/ledger.tsv" | cut -f14)"

echo "② SOL_TIER 로 빠른 등급을 고를 수 있고 장부에 남는다"
chk "② 종료" 0 "$(run b SOL_TIER=priority)"
chk "② 빠른 등급을 넘김" 1 "$(has b 'service_tier="priority"')"
chk "② 장부 메모" "priority" "$(tail -1 "$T/ledger.tsv" | cut -f14)"

echo "③ SOL_MODEL 로 고른 모델이 장부에 남는다"
chk "③ 종료" 0 "$(run c SOL_MODEL=gpt-6.2-astra)"
chk "③ 모델을 넘김" 1 "$(has c 'gpt-6.2-astra')"
chk "③ 장부 메모" "gpt-6.2-astra" "$(tail -1 "$T/ledger.tsv" | cut -f14)"

case "$T" in /tmp/mapo-run-test.*|/private/tmp/mapo-run-test.*) find "$T" -mindepth 1 -delete 2>/dev/null; rmdir "$T" 2>/dev/null ;; esac
printf '통과 %s, 실패 %s\n' "$OKN" "$BADN"
[ "$BADN" = 0 ]

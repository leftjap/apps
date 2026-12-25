#!/bin/zsh
set -eu

# 밀리 앱 2.18.1(2026-10-15)부터 로컬 DB 가 암호화돼 읽을 수 없다. 그때부터는 앱이 평문으로 남기는 뷰어 로그로
# '무슨 책을 언제 읽었나'를 판정한다. 로그 형식은 실제 파일에서 옮겼고 값은 전부 지어냈다(회원번호·제목·주소).
# 두 데몬 파일은 repo 밖(~/.local/bin)에 산다 — README "수집 데몬" 절.

SYNC="${MILLIE_SYNC_BIN:-$HOME/.local/bin/millie-book-sync.sh}"
TMPDIR=$(mktemp -d)
trap 'rm -r "$TMPDIR"' EXIT
MDB="$TMPDIR/millie.db"; KDB="$TMPDIR/knowledgeC.db"; CAT="$TMPDIR/catalog.db"
BIN="$TMPDIR/bin"; CALLS="$TMPDIR/calls.log"; LOGS="$TMPDIR/millie-log"
mkdir -p "$BIN" "$LOGS"
fail() { print -u2 "$1"; print -u2 -- "--- 요청 ---"; cat "$CALLS" >&2; print -u2 -- "--- 출력 ---"; cat "$TMPDIR/out.log" >&2; exit 1 }

# 암호화된 DB = SQLite 머리말이 없는 파일
head -c 8192 /dev/urandom > "$MDB"

# 맥에서 밀리를 쓴 구간: 전날 23:50~오늘 00:30(자정 넘김) + 오늘 09:00~10:00
sqlite3 "$KDB" <<'SQL'
CREATE TABLE ZOBJECT (ZSTREAMNAME TEXT, ZVALUESTRING TEXT, ZSTARTDATE REAL, ZENDDATE REAL);
INSERT INTO ZOBJECT VALUES ('/app/usage','kr.co.millie.MillieShelf',
  strftime('%s','now','localtime','start of day','utc')-978307200-600, strftime('%s','now','localtime','start of day','utc')-978307200+1800);
INSERT INTO ZOBJECT VALUES ('/app/usage','kr.co.millie.MillieShelf',
  strftime('%s','now','localtime','start of day','utc')-978307200+32400, strftime('%s','now','localtime','start of day','utc')-978307200+36000);
SQL

cat > "$TMPDIR/make.py" <<'PY'
import datetime, json, sys
out, extra = sys.argv[1], len(sys.argv) > 2
t0 = int(datetime.datetime.combine(datetime.date.today(), datetime.time()).timestamp())
L = []
def line(sec, text): L.append(f"{datetime.datetime.fromtimestamp(t0+sec).isoformat()}.000001: [x] [INFO] {text}")
def open_(sec, bid, title):
    line(sec, json.dumps({"bookName": title, "author": "지은이", "viewPercent": "0.0", "debug": True, "nextEpisode": None,
                          "corverImage": f"https://example.invalid/{bid}.jpg"}, ensure_ascii=False, separators=(",", ":")))
    line(sec, f"[BFF_COOKIE] SET via=store url=http://127.0.0.1:1/?bookSeq={bid}&memSeq=1&type=BOOK")
def move(sec, loc, pct): line(sec, f"viewer relocated {{location: {loc}, location_percent: {pct}%, updated_at: {t0+sec}, delete_yn: N}}")
def move_n(sec, n, pct): line(sec, f"viewer relocated {{location: {n}, location_percent: {pct}%, updated_at: {t0+sec}}}")   # 위치가 숫자인 책
def close(sec): line(sec, "[ViewerListener] handleViewerClose 진입")
A = lambda n: f"M1[Text/a.xhtml/{n}]!/2:0,/2:1!"
B = lambda k: f"{k:016x}"
open_(32400, B(1), "읽은 책");        move(32401, A(1), 10); move(32500, A(2), 11); move(32700, A(3), 13); close(32710)
open_(32800, B(2), "숫자 위치 책");    move_n(32801, 2, 0); move_n(32860, 5, 2); move_n(32900, 9, 4); close(32901)
open_(33000, B(3), "눌러만 본 책");    move(33001, A(1), 0); move(33010, A(2), 2); close(33011)
open_(33100, B(4), "창만 키운 책");    move(33101, A(5), 30); move(33300, A(5), 34); close(33301)
open_(33400, B(5), "훑은 책");        move(33401, A(1), 5); move(33431, A(2), 60); move(33465, A(9), 100); close(33470)
open_(33500, B(6), "되돌아간 책");     move(33501, A(9), 50); move(33700, A(2), 20); close(33701)
open_(50000, B(7), "다른 시간대 책");   move(50001, A(1), 10); move(50200, A(2), 15); close(50201)
# 줄이 섞여 끊긴 이벤트 — 종결 키가 없으면 시각을 믿지 않는다 ("17" + "2026-10-…" 가 이어 붙은 유령 시각)
open_(33800, B(8), "줄이 섞인 책");    move(33801, A(1), 10)
L.append(f'channel: relocated, body: {{"location":"{A(3)}","location_percent":"40%","updated_at":{t0+33990}-10-23T18:00 [INFO] pcv_log')
close(33995)
# 멈춰 있다가 몇 초 만에 넘긴 책 (실측 10-23: 213초 정지 뒤 11초에 5→17%)
open_(34300, B(9), "멈췄다 훑은 책");  move(34301, A(1), 5)
for i in range(11): move(34510+i, A(2+i), 6+i)
close(34522)
# 뷰어를 켜 둔 채 20분 방치했다가 돌아와 2쪽만 짧게(6초+6초) 넘긴 책 — 방치 시간이 span 에 들어가면 안 된다 (2026-12-25 교차 검증)
open_(33150, B(15), "방치 후 짧게 넘긴 책"); move(33151, A(1), 10); move(34360, A(2), 11); move(34366, A(3), 12); close(34370)
# 자정 전에 시작한 맥 세션으로 자정 뒤에 읽은 책 — start_ts < lo 여도 end_ts > lo 이면 포함해야 한다 (2026-12-25 교차 검증)
open_(60, B(16), "자정 넘어 읽은 책"); move(61, A(1), 20); move(130, A(2), 21); move(210, A(3), 23); close(220)
# 쪽수가 많은 책을 2초에 한 쪽씩 넘김 (실측 09-06: 244초에 167번) — 퍼센트가 정수라 속도로는 안 걸린다
open_(35400, B(13), "빨리 넘긴 책")
for i in range(45): move(35401+2*i, A(1+i), 10+i//5)
close(35495)
# 연 직후 같은 자리의 퍼센트가 크게 바뀐다 (실측 10-14: 85→55%) — 나중 값이 기준이다
open_(34600, B(10), "퍼센트가 튄 책"); move(34601, A(1), 85); move(34602, A(1), 55); move(34700, A(2), 59); move(34800, A(3), 63); close(34801)
open_(34900, B(11), "튀고 한 쪽 넘긴 책"); move(34901, A(1), 5); move(34902, A(1), 32); move(34972, A(2), 32); close(34973)
# 깨진 문자열 — 그 이벤트만 버리고 뒤는 계속 읽는다
L.append('{"bookName":"깨진\\\' 제목","author":"지은이","viewPercent":"0.0"}')
L.append('{"bookName":"짝 없는 \\ud83d 제목","author":"지은이","viewPercent":"0.0"}')
line(35300, f"[BFF_COOKIE] SET via=store url=http://127.0.0.1:1/?bookSeq={B(14)}&memSeq=1&type=BOOK")
L.append('{"bookName":"줄이\n끊긴 제목","author":"지은이","viewPercent":"0.0"}')
line(35000, f"[BFF_COOKIE] SET via=store url=http://127.0.0.1:1/?bookSeq={B(12)}&memSeq=1&type=BOOK")   # 제목을 모르는 책
move(35001, A(1), 1); move(35100, A(2), 2); move(35200, A(3), 3); close(35201)
if extra: open_(35300, B(12), "제목을 늦게 안 책"); close(35301)
if extra: open_(34000, B(3), "눌러만 본 책"); move(34001, A(2), 2); move(34100, A(5), 6); move(34200, A(7), 9); close(34201)
open(f"{out}/{t0*1000}.txt", "wb").write("\x85".join(L).encode())   # NEL 줄바꿈 (실측 08-21)
PY
python3 "$TMPDIR/make.py" "$LOGS"

cat > "$BIN/curl" <<'SH'
#!/bin/zsh
payload=""; url=""
while (( $# )); do
  case "$1" in
    -d) payload="$2"; shift 2 ;;
    -o|-w|-H|-X) shift 2 ;;
    http*) url="$1"; shift ;;
    *) shift ;;
  esac
done
print -r -- "${url}\t${payload}" >> "$MILLIE_TEST_CALLS"
print -rn -- "${MILLIE_TEST_CODE:-200}"
SH
chmod +x "$BIN/curl"

run() {
  : > "$CALLS"
  PATH="$BIN:/usr/bin:/bin" MILLIE_ENV_FILE=/dev/null MILLIE_DB="$MDB" MILLIE_KDB="$KDB" MILLIE_CAT="$CAT" \
  MILLIE_LOG_DIR="$LOGS" MILLIE_ARCHIVE_DIR="$TMPDIR/millie-archive" MILLIE_TEST_CALLS="$CALLS" MILLIE_TEST_CODE="${1:-200}" \
  SUPABASE_URL=https://example.invalid SUPABASE_SERVICE_ROLE_KEY=test "$SYNC" > "$TMPDIR/out.log" 2>&1 || fail "데몬 실패"
}

# ① 서버가 거절하면 보낸 것으로 치지 않는다
run 500
grep -q 'book_reading_books.*읽은 책' "$CALLS" || fail "로그로 판정한 독서를 보내지 않음"

# ② 다시 보낸다 — 이번엔 성공
run
BOOKS=$(grep 'book_reading_books' "$CALLS" || true)
CUR=$(grep 'book_current_reading' "$CALLS" || true)
META=$(grep 'book_millie_books' "$CALLS" || true)
grep -q '"읽은 책"' <<< "$BOOKS" || fail "실패한 전송을 다시 시도하지 않음"
grep -q '숫자 위치 책' <<< "$BOOKS" || fail "위치가 숫자인 책의 독서를 놓침"
grep -q '퍼센트가 튄 책' <<< "$BOOKS" || fail "연 직후 퍼센트가 튄 책의 독서를 놓침"
grep -q '자정 넘어 읽은 책' <<< "$BOOKS" || fail "자정을 걸친 세션의 독서를 놓침"
for t in '빨리 넘긴 책' '멈췄다 훑은 책' '방치 후 짧게 넘긴 책' '튀고 한 쪽 넘긴 책' '눌러만 본 책' '창만 키운 책' '훑은 책' '되돌아간 책' '다른 시간대 책' '줄이 섞인 책'; do
  ! grep -q "$t" <<< "$BOOKS$CUR" || fail "'$t' 을 독서로 저장함"
done
grep -q '퍼센트가 튄 책' <<< "$CUR" && grep -q '"read_percent":63' <<< "$CUR" || fail "현재 읽는 책이 마지막으로 읽은 책이 아님"
grep -q '"읽은 책"' <<< "$META" && grep -q '0000000000000001.jpg' <<< "$META" || fail "새 책의 제목·표지가 카탈로그에 없음"
[[ $(sqlite3 "$CAT" "SELECT COUNT(*) FROM usage_sessions;") -eq 2 ]] || fail "DB 를 못 읽어도 맥 사용 구간은 보관해야 한다"
! grep -qiE 'error|not a database|no such table' "$TMPDIR/out.log" || fail "실행마다 오류가 로그에 쌓임"

# ③ 바뀐 것이 없으면 보내지 않는다
run
! grep -qE 'book_reading_books|book_current_reading' "$CALLS" || fail "이미 보낸 독서를 다시 보냄"

# ④ 로그가 자라면 그날을 다시 판정한다
python3 "$TMPDIR/make.py" "$LOGS" more
run
grep 'book_reading_books' "$CALLS" | grep -q '눌러만 본 책' || fail "나중에 읽은 책이 올라가지 않음"
grep 'book_reading_books' "$CALLS" | grep -q '제목을 늦게 안 책' || fail "제목을 나중에 안 책의 독서가 올라가지 않음"

print "millie-log-reads-test: PASS"

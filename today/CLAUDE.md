# Today: 오늘의내비 PWA

## 도메인

글(entries)·가계부(expenses)·댓글(comments) + SMS 카드결제 ingest 파이프라인. (코드 규모: entries 2685줄·expenses 2178줄 ≫ comments 576줄)

## 설계 원칙

| ID | 내용 |
|---|---|
| F-01 | 댓글: 매 단락에 글과 관련된 추가 정보를 연결 |

## 스펙

- 앱 스펙: `~/apps/today/specs/today-app-spec.md` (착수 Wave 에서 작성)
- 프로토타입 우선 적용 여부: 착수 시 재결정

## 오늘의 네비 자동 댓글

- 실행: `scripts/navi-realtime-daemon.mjs`, 맥 launchd `com.gio.navi-realtime-daemon` (맥 실행·로그인·네트워크 필요).
- 지오 `navi`·소연 `soyoun_navi` 공유 글: 마지막 수정 후 1시간. Realtime + 5분 재검색, 최근 3일 미답 글 재포착. 사람 대댓글에는 정착 대기 없음.
- 초안·대댓글·팩트 검증·톤 검토·재작성은 ChatGPT로 로그인한 Codex CLI의 `gpt-6.2-sol`(`xhigh`)이 맡는다. 팩트 실패 시 미게시, 톤은 권고.
- Codex 호출이 실패하면(2026-12-14~ ChatGPT 계정의 모델 목록에서 Sol 이 빠져 "model is not supported") 같은 지시를 `claude -p --model opus`(토큰 `~/.config/navi-daemon/oauth-token`, 도구 Read·팩트 검증만 WebSearch/WebFetch)로 다시 실행한다. 로그 `PROVIDER-FALLBACK`.
- 기존 봇 author UUID는 알림·UI 호환을 위해 유지. 댓글은 모델 접두사 없이 본문만 저장하며, 기존 Sol 댓글의 접두사도 화면에서 숨긴다. 작성자 헤더는 기존 `클로드`로 표시된다.
- 생성 전·등록 직전에 글/댓글 상태 재확인, 삭제한 봇 댓글은 복구하지 않음. 동일 글/대댓글 대상은 결정적 댓글 ID로 데몬 간 중복 등록 방지.
- 운영 Supabase의 Claude 클라우드 루틴 호출 예약(`ai-navi-comment-debounce`)은 비활성화했다.
- 검증: `pnpm test scripts/navi-realtime-daemon.test.js scripts/navi-pending.test.js scripts/navi-verify.test.js`. 게시 없는 실제 시험: `node scripts/navi-realtime-daemon.mjs --once <entry_id> --dry-run` (수동 단발만 1시간 대기 생략).
- 자격증명은 기존 `today/.env.local`과 Codex 로그인 사용. Sol 프로세스에 DB 키를 전달하지 않음.
- 소연 공유 글 메일(`scripts/soyoun-mail.mjs`): 5분 재검색에서 내용이 있는 `soyoun_navi` 공유 글을 자동 댓글과 같은 정착(마지막 수정 후 1시간) 뒤에 지오 Gmail 에 `messages.insert` 로 넣는다(라벨 `투데이-소연`만, INBOX·UNREAD 없음 → 받은편지함·알림 없음). 제목 `[투데이 소연 새 글] YYYY-MM-DD 제목`, 본문 끝에 `entry_id: …` 와 앱 링크 `link: …#/navi/soyoun/<kind_number>`. 글마다 한 번(`~/.local/state/navi-daemon/soyoun-mailed.json`, 처음 실행 시각 이전 글은 제외). 설정은 `~/.config/navi-daemon/gmail.json`(600, `scripts/soyoun-mail-auth.mjs` 로 한 번 생성, 권한 gmail.insert 하나). 없으면 메일만 생략. 시험: `node scripts/navi-realtime-daemon.mjs --mail-soyoun <entry_id> [--dry-run]`.

## AI 편집 데몬

- 데몬은 `~/apps`(여러 세션이 함께 쓰는 작업 트리)가 아니라 전용 작업 사본 `~/apps-wt/today-daemon/today`(origin/main, detached)에서 돈다. 갱신은 그 사본에서 `git fetch origin && git checkout --detach origin/main` 뒤 설치 스크립트를 다시 실행한다. `.env.local` 은 그 사본에 따로 복사해 둔다.
- 실행은 `node scripts/ai-edit-daemon.mjs`. 맥이 켜져 있고 로그인된 상태에서 `scripts/ai-edit-daemon-install.sh`로 등록합니다. Label은 `com.gio.today-ai-edit-daemon`이고 설치 스크립트에 `--print`, `--status`, `--uninstall` 옵션이 있습니다.
- Supabase 주소(`SUPABASE_URL` 또는 `VITE_SUPABASE_URL`)와 `SUPABASE_SERVICE_ROLE_KEY`는 이 앱의 `.env.local`에서 읽습니다. 고쳐 쓰기는 Mac에서 로그인한 공식 Antigravity CLI(`/Applications/Gemini.app/Contents/Helpers/agy`)의 `gemini-4-neon-medium`(환경변수 `AI_EDIT_MODEL`로 변경 가능)로 생성합니다. 데몬은 빈 워커 하나를 백그라운드에 사전 예열해 시동 지연을 없애며, CLI에는 표준 입력으로 요청을 보내고 도구 권한을 제한합니다.
- 기본 설정 폴더는 `~/.config/today-ai-edit`이며 `AI_EDIT_CONFIG_DIR`로 바꿀 수 있습니다. `prompts/<메뉴>.txt`에는 `{{원문}}`이 필수이고 `{{문맥}}`(글 제목·앞뒤 문단)과 `{{분량}}`은 선택입니다(`{{분량}}`을 쓰는 메뉴가 있을 때만 `ratios.json`을 읽음). 폴더 권한은 700, 파일 권한은 600으로 둡니다. 실제 지시문과 비율에는 비공개 편집 자료가 들어가므로 저장소에는 가짜 시험 자료만 둡니다.
- 직접 입력용 `prompts/_직접.txt`에는 `{{지시}}`, `{{원문}}`이 필수이고 `{{분량}}`, `{{문맥}}`을 함께 쓸 수 있습니다.
- 응답은 JSON(`{"edits": ["1안", "2안", "3안"]}`)을 우선 파싱하고, 일반 번호 형식(`1.`, `2.`, `3.`)도 보조로 인식합니다.
- 수동 시험은 `node scripts/ai-edit-daemon.mjs --once <요청_id> --dry-run`으로 합니다. `pending` 또는 `error` 행을 읽어 세 결과의 공백 제외 글자 수와 걸린 초를 출력합니다. `--dry-run`을 빼면 결과를 저장합니다.
- 로그 경로는 `~/.local/state/today-ai-edit/stdout.log`와 `stderr.log`입니다. 로그에 요청 ID, 메뉴, 글자 수, 상태, 처리 시간과 실패 사유를 남기며 직접 적은 지시, 원문과 결과 본문은 기록에서 제외합니다.
- 화면에서 마우스로 본인 글의 본문을 선택하고 「AI로 고쳐 쓰기」의 칩을 누르면 결과 카드에서 「원문」과 「안 1」~「안 3」을 볼 수 있습니다. 「바꾸기」나 「아래에 넣기」를 누를 때 본문에 넣습니다.
- 「직접 입력」 칩을 누른 뒤 편집 지시를 적고 Enter 또는 「고치기」를 누르면 같은 결과 카드를 받습니다. 직접 적은 지시는 `today_ai_edits.instruction`에 저장합니다.
- 「바꾸기」한 글은 점선 밑줄로 표시하고, 마우스를 올리면 칼럼 오른쪽에 「원문 보기」가 뜹니다. 누르면 같은 카드가 「원문」·「바꾼 글」 탭과 「표시 지우기」·「원문으로 되돌리기」로 열립니다. 되돌리면 그때 더한 AI 글자 수를 `removeEntryAiChars`로 뺍니다. 기록은 이 기기의 localStorage `today.aiEditHistory.<user_id>`에만 두고(최근 200건, `aiEditHistory.js`), 본문 DOM 에는 표시를 넣지 않습니다(CSS Highlight `ai-edit-applied`). 바꾼 글을 손으로 고치면 기록도 따라 고치고, 같은 곳을 다시 바꾸면 처음 원문을 이어받습니다. 「아래에 넣기」는 원문이 그대로 남으므로 기록하지 않습니다.

## 글쓰기 시간·작가 눈금

- 시간 규칙은 `src/features/writingClock.js`(순수 모듈, 시각을 인자로 받음): 글 화면이 열려 있고 창이 앞에 있는 동안 세고, 5분 안에 돌아오면 나가 있던 시간 포함, 무입력 10분이면 멈춤, 자정에 날짜를 나눔. DOM·저장·한 줄·창 연결은 `writingTime.js`, 작가 목록·다음 목표는 `writerScale.js`, 한 줄·최근 7일 창 문구는 `writingStats.js`(순수), 본문 옆 자는 `writerRuler.js`.
- 본문 자는 편집 영역(.doc__body) 밖 층(article.doc 첫 자식 .writer-ruler)에만 그린다. 편집 영역 DOM 을 바꾸지 말 것(한글 조합·저장·되돌리기). 눈금 위치는 `charWeight`(innerHTML 직렬화 기준 글자 무게)로 세므로 `countedChars` 규칙을 바꾸면 `charWeight` 도 같이 바꾼다.
- 저장은 표 `today_writing_time`(0032, 기본 키 user_id+day+device_id). 기기마다 자기 행만 쓰고 화면에서 더한다. seconds 는 트리거가 줄지 않게 막는다.
- 원고지 매수는 `entries.js` 의 `countedChars`·`charsToSheets` 로 구한다. AI 가 늘린 글자 수는 글마다 `meta.ai_chars` 에 누적하고, 본문 글자 수에서 뺀 뒤 매수로 바꾼다.

## SMS 카드 결제 ingest

`specs/sms-ingest-pipeline.md` 참조: 단축어 spec, iOS 한계, launchd backfill, Edge Function API, 디버깅 절차 모두 거기.

**카드 정보(발신번호·친화명·채널·자동화 매핑)는 spec의 "카드·발신번호 마스터" 섹션이 single source of truth.** 카드 추가/변경 시 (1) 마스터 테이블, (2) `_shared/cardSmsParser.js`의 `CARD_ALIASES`, (3) 자동화 트리거 섹션, (4) 필요 시 `scripts/backfill-sms-from-chatdb.py`의 SQL 발신번호 필터. 한 commit으로 갱신 (spec "카드·발신번호 마스터" §).

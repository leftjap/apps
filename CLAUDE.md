# ~/apps

## 프로젝트 구조
- 앱: Today/Cue/Best (PWA, GitHub Pages `/apps/<app>/` 배포). `launcher/` 는 디자인 브리프 스텁(앱 아님). `lietome/` 는 라이투미(표정 판독 게임 시제품, 의존성 없는 `node build.mjs`, `/apps/lietome/` 배포, 설계는 `lietome/docs/design.md`, 탐색용 임시 화면은 `lietome/lab/<이름>/index.html` 한 파일로 두면 빌드가 `/apps/lietome/lab/<이름>/` 으로 그대로 올린다. 앱의 미리보기 창이 옆 파일을 읽지 못하고 500KB 넘는 HTML 을 열지 못하므로 사진은 파일 안에 넣는다(`lietome/tools/lab-like/build.py`, `test/lab.test.js` 가 검사)). `notes/` 는 빌드 없는 정적 안내 페이지(`notes/<이름>/index.html` 한 파일 → `/apps/notes/<이름>/`, 배포 워크플로가 그대로 복사. 공개 저장소이므로 실명·카드번호·개인 기록은 넣지 않는다). `dongne/` 는 동네(가제, 켜 두고 보는 서울 동네 키워드 지도, 설계는 `dongne/docs/design.md`. 지금은 측정 단계로 화면 없음: `node probe/measure.mjs`, 키는 `~/.config/dongne/.env`, 동네 목록은 `node probe/gazetteer.mjs` 가 행정동 경계를 `dongne/data-raw/`(커밋 안 함)에 받아 만든다). `hiddenword/` 는 히든 워드(가제, 첫 단서가 있는 단어 추리 웹게임, 꼬맨틀과 데블스 플랜의 〈히든 워드〉를 참고. 시험판은 파일 하나짜리 로컬 페이지 `hiddenword/local.html` 이고 아직 배포하지 않는다(지오 지시 2026-11-25 「로컬 페이지로 먼저」). 앱의 미리보기 창이 옆 파일을 읽지 못하므로 `node probe/build-local.mjs` 가 `site/` 의 화면·규칙·점수표를 한 파일로 합치고 `test/local.test.mjs` 가 검사한다. `site/` 를 고치면 다시 합친다. 받는 단어는 맞춤법 사전(hunspell-dict-ko, `hiddenword/data-raw/` 에 받아 두고 커밋하지 않음)의 명사이고 `node probe/build-words.mjs` 가 `site/data/words.json` 을 만든다(출처와 라이선스는 `site/data/WORDS-LICENSE.md`). 테스트는 `node --test test/*.test.mjs`. 게임 규칙과 채점 기준은 `hiddenword/docs/design.md`, 정답마다 등급별 기준 낱말을 정한 정답 카드는 `hiddenword/probe/cards/`, 점수표를 만드는 도구는 `hiddenword/probe/`(카드 검수 `review.mjs` → 후보 찾기 `scan.mjs` → 채점 `grade.mjs` → 합치기 `build-puzzles.mjs`, 일치 측정 `agree.mjs`. 터미널에서 풀어 보기 `play.mjs`. 점수를 계산만으로 정해 본 시험은 `score.mjs`·`lexicon.mjs`·`fit.mjs` 이고 게임에는 쓰지 않는다), 지난 조사와 측정 기록은 `hiddenword/docs/research.md`, 무인 출제 계획은 `hiddenword/docs/plans/`, 실현 가능성 검토(원형 게임·참조 서비스·공개 자료 조사 포함)는 `hiddenword/docs/reviews/`). `readingtime/` 는 iOS 네이티브 독서 타이머이며 도서 검색 프록시(`readingtime/supabase/functions/aladin`)를 포함한다. 웹 프로토타입(`prototype/`)이 픽셀 정본, 시안은 `design-ref/v3`(v8 최종). 기록 화면(원페이지: 월 히트맵·책·지도)은 별도 정본 `design-ref/design_handoff_record_onepage/` + 픽셀 오라클 `.oracle/`(`scripts/record-verify.sh` 로 대조), 탭 모드(05)도 별도 정본 `design-ref/design_handoff_tap_mode/`(시안 J).
- `gym/` 은 iOS 네이티브 앱(SwiftUI)이고 폰에 설치된 것도 네이티브다. 같은 폴더의 PWA 는 Pages 에만 배포된다. 상세는 `gym/CLAUDE.md`.
- `pa/` 는 방송문 낭독 연습·AI 코칭 모바일 PWA(`/apps/pa/` 배포, 루트 `_site/index.html`에는 의도적으로 미노출 — 링크를 추가하지 않는다). 프론트는 의존성 없는 순수 HTML/CSS/JS 번들(`node build.mjs`), 백엔드는 `geo-apps` Supabase의 Edge Function `pa-coach`다. 같은 origin(`leftjap.github.io`)을 공유하는 다른 앱의 세션을 보호하기 위해 `supabase-js` 임포트 금지·`localStorage`는 `pa:` 접두사만 사용한다. 상세는 `pa/CLAUDE.md`.
- 앱별 스펙: `~/apps/<app>/specs/<app>-app-spec.md` (현재 best/gym)
- `~/apps/lessons/`: 환경 함정 (lazy load, 인용 시 직접 Read)
- `~/apps/scripts/`: `heavy.sh` (여러 세션이 무거운 측정·굽기·전체 테스트를 한 번에 하나만 돌리게 하는 잠금: `heavy.sh <제한 초> <명령>`)
- 커밋: Conventional Commits. 마일스톤은 `git tag`.
- **자동 commit + push**: 작업을 마치고 검증을 통과하면 이 세션이 고친 파일만 골라 Conventional Commits 로 commit 하고 `git push origin main` 한다. 따로 지시를 기다리지 않는다. 작업 트리는 여러 세션이 함께 쓰므로 다른 세션의 변경(스테이지된 것 포함)은 커밋에 넣지 않는다(`git commit -- <파일>`).

---

## 자격증명·Secret

**`leftjap/apps` 는 PUBLIC repo.** 2026-06-10 에 가계부 스크린샷이 공개된 사고가 있었다. 스크린샷·스크랩 데이터·개인 기록은 커밋하지 않는다 (`**/handoff/`, `best/fixtures/`, `best/data/` 는 .gitignore 로 봉인됨).

하드코딩 금지 (환경변수 또는 config 사용). 단 Supabase anon key 는 `VITE_` prefix 환경변수로 클라이언트 번들 포함 허용. RLS 로 격리, anon key 자체는 공개 가능. service role key 는 절대 번들 금지.

**로컬 저장 위치**:
- `~/.config/geo-apps/.env` (chmod 600): `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`. geo-apps 공용 로컬 자동화·백업·sanity check 실행 시 `source ~/.config/geo-apps/.env` 또는 dotenv 로드
- `~/.config/best/.env` (chmod 600): best 전용 Supabase 프로젝트 자격증명. best 수집 파이프라인이 사용
- `~/.config/hiddenword/.env` (chmod 600): `OPENDICT_API_KEY` (우리말샘 오픈 API 인증키, 하루 50,000건, 사용 URL `https://leftjap.github.io/apps/hiddenword/`). hiddenword 의 문제 만들기 도구가 사용
- `~/.config/pa/NOTES.md` (chmod 600): `pa/`의 비공개 운영 메모(외부 프로젝트·시드 위치·비밀번호/키 미포함 안내). 내용은 저장소로 옮기지 않는다.
- repo secret (`leftjap/apps`): GitHub Actions 워크플로용. `gh secret list --repo leftjap/apps` 로 확인 (`SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)

---

## 환경 함정

- **pnpm 10 onlyBuiltDependencies**: 누락 시 esbuild postinstall 차단. PWA 앱(gym/today/cue/best) `["esbuild"]`.

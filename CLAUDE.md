# ~/apps

## 프로젝트 구조
- 앱: Today/Best (PWA, GitHub Pages `/apps/<app>/` 배포). `notes/` 는 빌드 없는 정적 안내 페이지(`notes/<이름>/index.html` 한 파일 → `/apps/notes/<이름>/`, 배포 워크플로가 그대로 복사. 공개 저장소이므로 실명·카드번호·개인 기록은 넣지 않는다). `readingtime/` 는 iOS 네이티브 독서 타이머이며 도서 검색 프록시(`readingtime/supabase/functions/aladin`)를 포함한다. 웹 프로토타입(`prototype/`)이 픽셀 정본, 시안은 `design-ref/v3`(v8 최종). 기록 화면(원페이지: 월 히트맵·책·지도)은 별도 정본 `design-ref/design_handoff_record_onepage/` + 픽셀 오라클 `.oracle/`(`scripts/record-verify.sh` 로 대조), 탭 모드(05)도 별도 정본 `design-ref/design_handoff_tap_mode/`(시안 J). `lucky/` 는 개발 중인 사주/운세 웹앱(로컬 빌드 `node build.mjs`, 미배포).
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
- `~/.config/pa/NOTES.md` (chmod 600): `pa/`의 비공개 운영 메모(외부 프로젝트·시드 위치·비밀번호/키 미포함 안내). 내용은 저장소로 옮기지 않는다.
- repo secret (`leftjap/apps`): GitHub Actions 워크플로용. `gh secret list --repo leftjap/apps` 로 확인 (`SUPABASE_SERVICE_ROLE_KEY`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`)

---

## 환경 함정

- **pnpm 10 onlyBuiltDependencies**: 누락 시 esbuild postinstall 차단. PWA 앱(gym/today/best) `["esbuild"]`.

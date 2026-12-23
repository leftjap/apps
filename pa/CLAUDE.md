# PA: 방송문 낭독 연습 · AI 코칭 PWA

배포 URL: `https://leftjap.github.io/apps/pa/` (루트 `_site/index.html`에 의도적으로 미노출)

## ⚠️ 작업 전 필독 — 함정 Top 5

1. **공개 저장소 무누출(Zero-Leak) 절대 준수**
   - `leftjap/apps`는 PUBLIC 저장소다. 실제 방송문 대본 원문, 공식 채점 기준표 원문(항목별 세부 문구·배점 포함), 강사 모델 음성 파일, 개인 실명·기관명, 접속 비밀번호, API 키, GCP 프로젝트/결제 계정 ID를 코드·테스트 픽스처·주석·커밋 메시지·스크린샷에 절대 넣지 않는다.
   - 테스트 픽스처는 항상 임의의 짧은 더미 문장·합성 WAV만 사용한다.
   - Private Storage 버킷 `pa-coach`를 Public으로 변경하거나 장기 signed URL을 코드에 하드코딩하지 않는다.
2. **동일 origin(`leftjap.github.io`) 세션 격리**
   - `today`·`gym`·`cue`·`best`와 같은 `localStorage` 공간을 공유한다.
   - `pa/` 안에서는 `supabase-js`를 임포트하지 않고, `localStorage.clear()`를 호출하지 않으며, 키는 반드시 `pa:` 접두사만 사용한다.
   - 수정 후 반드시 루트에서 `node scripts/check-signout-scope.mjs`를 통과시킨다.
3. **Edge Function 배포 시 `--no-verify-jwt` 고정 (MCP 기본값 함정 주의)**
   - `pa-coach`는 `auth.ts`에서 자체 토큰 인증을 처리하므로 반드시 `--no-verify-jwt`로 배포해야 한다.
   - Supabase MCP의 `deploy_edge_function`은 기본값이 `verify_jwt: true`여서 그대로 배포하면 앱 인증이 깨진다. 배포는 반드시 아래 CLI 명령 또는 GitHub Actions(`deploy-pa-coach.yml`)만 사용한다.
   - 대상 Supabase project ref는 `tcbooffrdacfatywdzcm`(`geo-apps`)이다.
4. **확정된 제품·성능 결정 임의 변경 금지 (변경 시 사용자 승인 필수)**
   - 모델명 `gemini-3.5-flash`를 학습 시점 기준 오판으로 다른 모델로 바꾸지 않는다.
   - `temperature: 1.0`, `GEMINI_THINKING_LEVEL=minimal` 설정을 임의로 낮추거나 높이지 않는다.
   - 비교 재생은 **동시 비교(L 기준 / R 나)** 만 유지한다(순차 비교 토글 추가 금지).
   - 결과 화면의 코치 리본·대본 인라인 이슈 마커를 다시 넣지 않는다. 결과 하단 CTA는 왼쪽 `다시 녹음하기` + 오른쪽 테두리 `다른 방송문` 구성을 유지한다.
   - `gemini.ts`의 정적 프리픽스 우선 배치(Implicit Prefix Caching용)와 `handler.ts`의 DB/Storage 저장 ↔ AI 평가 병렬 실행 구조를 순차 실행으로 되돌리지 않는다.
   - 부분 녹음을 위해 모델 WAV를 자동 절단하거나 Gemini 호출을 2회로 분리하지 않는다.
5. **빌드·노출 구조 준수**
   - 프론트엔드 수정은 반드시 `src/`에서만 한다(`dist/index.html` 직접 편집 금지).
   - npm 의존성이나 외부 번들러를 추가하지 않는다(`node build.mjs` 순수 번들 유지).
   - 루트 `_site/index.html`에 `pa` 링크를 추가하지 않는다.
   - 수정 후에는 반드시 `node build.mjs`로 `dist/`를 재생성하고 아래 검증 명령을 전부 통과시킨 뒤 커밋한다.

---

## 파일 구성

### 프론트엔드 (`~/apps/pa/`)
- `build.mjs`: 의존성 없는 단일 파일 번들러 (`src/*` → `dist/index.html`, `dist/404.html`, `dist/manifest.webmanifest`). 결합 후 `vm.Script` 구문 검사 및 `</script` 주입 검사 포함.
- `src/page.html`, `src/style.css`: Claude Duet 톤 미니멀 라이트/다크 모바일 UI.
  - 연습 화면 구성: 기준 모델 플레이어 → 대본(넘버링 없이 좌측 28px 플레이 슬롯, 정수 30px 첫 줄 정렬, 선택된 문장에만 `따라 말하기` 억양 미니 시트 버튼 표시) → 압축 연습 기록 요약 + 전체 기록 시트, 하단 고정 녹음 도크(`#rec-dock`, 스크롤 독립 · `.result-actions`와 동일 위치/질감).
- `src/audio.js`: 클라이언트 WAV 디코딩·트림·50ms 에너지/성량 파형 비교·L/R 동시 비교 재생·순수 JS YIN 억양(음높이) 곡선 추출 및 정렬.
- `src/recorder.js`: 브라우저 마이크 녹음 및 WAV 인코딩.
- `src/api.js`: `pa-coach` Edge Function 클라이언트(`pa:token` Bearer 인증).
- `src/markup.js`: 대본 표시/정규화 유틸.
- `src/main.js`: 화면 상태·플레이어·녹음·평가 로딩·결과 렌더링·히스토리 시트 제어.
- `test/`: `audio.test.mjs`, `ui.test.mjs` (`node --test`).

### 백엔드 (`~/apps/pa/supabase/`)
- `functions/pa-coach/index.ts`: Deno 진입점 및 환경변수 바인딩.
- `functions/pa-coach/handler.ts`: REST 라우팅, 인증 잠금, 모델 오디오 Files API 캐시(`apiKey` 해시 태그 키 + DB 영속화 + 실패 시 10분 네거티브 캐시), Storage/DB 저장과 AI 평가 병렬 실행.
- `functions/pa-coach/gemini.ts`: Gemini Files API 업로드, 정적 프리픽스 우선 페이로드 구성, 공식 6항목(100점, 정의는 DB `pa_rubrics`에서 조회) + 50ms 음향 성량 유사도 = 7요소 평가 응답 검증.
- `functions/pa-coach/fine_pron.ts`: 영어 미세 발음(자음 혼동·모음 앞 `the`·단어 뭉개짐) 음소 기반 정밀 검증 및 기존 `pronunciation` 점수·`phrase_issues` 통합 병합(기준 음성 `_pron_ref` 대조로 오탐 억제, 26초 초과 무음 스냅 분할, 완전 fail-open).
- `functions/pa-coach/auth.ts`: HMAC-SHA256 토큰 발급/검증 및 상수 시간 비교.
- `functions/pa-coach/index_test.ts`: Deno 단위/통합 테스트.
- `migrations/`: `202612160001_pa_coach.sql`, `202612160002_pa_coach_rpcs.sql` — RLS 잠금 테이블 4개(`pa_rubrics`, `pa_scripts`, `pa_attempts`, `pa_auth_guard`) 및 Private Storage 버킷 `pa-coach`.
- 한국어 방송문 확장은 DB `pa_rubrics`와 `+ 방송문 추가` 흐름에 `ko` 지원이 준비되어 있으며, UI 언어 필터는 필요 시 활성화한다.

---

## 검증 및 배포

```bash
# 1. 프론트 빌드 + 테스트 (전부 통과해야 함)
cd ~/apps/pa
node build.mjs
node --test test/*.test.mjs

# 2. 백엔드 테스트 (전부 통과해야 함)
deno test --allow-env supabase/functions/pa-coach/index_test.ts

# 3. 동일 origin 세션 격리 검사
cd ~/apps
node scripts/check-signout-scope.mjs
```

- **프론트 배포:** `main` 푸시 시 `.github/workflows/deploy-pages.yml`이 자동 배포.
- **백엔드 배포:** `.github/workflows/deploy-pa-coach.yml`이 Deno 테스트 실행(`SUPABASE_ACCESS_TOKEN` 설정 시 자동 배포). 로컬 수동 배포:
  ```bash
  cd ~/apps/pa
  supabase functions deploy pa-coach --project-ref tcbooffrdacfatywdzcm --no-verify-jwt --use-api
  ```
- **커밋 주의:** `~/apps`는 다수 앱이 공존하는 공유 작업 트리이므로 반드시 이 세션이 고친 `pa/` 경로만 명시해 커밋한다(`git commit -- pa/...`).

---

## Supabase Secret / 환경변수 이름

값은 Supabase Secrets에서만 관리하며 저장소에 기록하지 않는다.
- 인증: `PA_ACCESS_PIN`, `PA_TOKEN_SECRET`
- Gemini: `GEMINI_API_KEY`, `GEMINI_MODEL_PRO`, `GEMINI_MODEL_FLASH`, `GEMINI_THINKING_LEVEL`, `GEMINI_THINKING_BUDGET`
- 미세 발음 평가(선택, fail-open): `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, `PA_FINE_PRON_MED_THRESHOLD`

---

## 비공개 운영 메모

로컬 전용 비공개 운영 정보(외부 API 프로젝트 위치, 시드 데이터 보관 위치 등)는 `~/.config/pa/NOTES.md`에 둔다.
- 해당 파일이 없거나 접근할 수 없는 환경(원격 세션 등)에서는 추측하지 말고 사용자에게 직접 확인한다.
- `~/.config/pa/NOTES.md`의 내용을 저장소 파일·커밋 메시지·이슈로 절대 옮겨 적지 않는다.

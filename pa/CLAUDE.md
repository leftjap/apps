# PA: 방송문 AI 어시스턴트 (방송문 낭독 연습 · AI 코칭 PWA)

- **배포 URL:** `https://leftjap.github.io/apps/pa/` (루트 `_site/index.html`에 의도적으로 미노출)
- **Supabase 프로젝트:** `tcbooffrdacfatywdzcm` (`geo-apps`) / Edge Function `pa-coach` (v32, `verify_jwt = false`)
- **최종 동기화 기준일:** 2026-12-27 (`score_version: 3`)

---

## ⚠️ 작업 전 필독 — 함정 Top 6

1. **공개 저장소 무누출(Zero-Leak) 절대 준수**
   - `leftjap/apps`는 **PUBLIC 저장소**다. 실제 방송문 대본 원문, 공식 채점 기준표 원문(항목별 세부 문구·배점·등급 점수 포함), 강사 모델 음성 파일, 개인 실명·기관명, 접속 비밀번호, API 키, GCP 프로젝트/결제 계정 ID를 코드·테스트 픽스처·주석·커밋 메시지·스크린샷에 절대 넣지 않는다.
   - 테스트 픽스처는 항상 임의의 짧은 더미 문장·임의 배점·합성 WAV만 사용한다.
   - 주의: `test/ui.test.mjs`의 유출 가드는 `dist/index.html`에서 기술 문자열 6개만 검사하므로, 대본·실명·기관명·배점 유출 여부는 커밋 전 반드시 직접 육안·`git diff`로 검증한다.
   - Private Storage 버킷 `pa-coach`를 Public으로 변경하거나 장기 signed URL을 코드에 하드코딩하지 않는다.
2. **동일 origin(`leftjap.github.io`) 세션 격리**
   - `today`·`gym`·`best`와 같은 `localStorage` 공간을 공유한다.
   - `pa/` 안에서는 `supabase-js`를 임포트하지 않고, `localStorage.clear()`를 호출하지 않으며, 키는 반드시 `pa:` 접두사(`pa:token` 등)만 사용한다.
   - 주의: 루트의 `node scripts/check-signout-scope.mjs`는 `today`·`gym`·`best` 인증 파일 3개만 검사한다(`pa/` 미검사). `pa/`에서는 `test/ui.test.mjs`가 `supabase-js` 문자열과 `PA_STORAGE_KEYS` 접두사만 확인하며 `localStorage.clear()`는 자동 테스트가 잡지 못하므로 코드 리뷰로 반드시 직접 확인한다.
3. **Edge Function 배포 및 마이그레이션 함정**
   - `pa-coach`는 `auth.ts`에서 자체 HMAC 토큰 인증을 처리하므로 반드시 `--no-verify-jwt`로 배포해야 한다. Supabase MCP의 `deploy_edge_function`은 기본값이 `verify_jwt: true`여서 사용하면 앱 인증이 깨진다.
   - `.github/workflows/deploy-pa-coach.yml`은 현재 GitHub Secret `SUPABASE_ACCESS_TOKEN`이 비어 있어 **Deno 테스트만 실행하고 배포 단계는 `skipped`** 된다. 백엔드 수정 시 반드시 로컬 CLI로 직접 배포한다:
     ```bash
     cd ~/apps/pa
     supabase functions deploy pa-coach --project-ref tcbooffrdacfatywdzcm --no-verify-jwt --use-api
     ```
   - `pa/supabase/migrations/`의 SQL은 원격 `supabase_migrations` 이력 테이블에 등록되어 있지 않으므로 `supabase db push`나 `supabase migration repair`를 실행하지 않는다.
4. **확정된 제품·UI·성능 결정 임의 변경 금지 (변경 시 사용자 승인 필수)**
   - **모델·생성 설정:** `gemini-3.5-flash`, `temperature: 1.0`, 운영 `GEMINI_THINKING_LEVEL=low` (2026-12-16 엄격 채점 도입 시 설정; `LEVEL`이 설정되면 `GEMINI_THINKING_BUDGET=0`은 무시됨)을 임의로 바꾸지 않는다.
   - **비교 재생:** 문장별 1:1 비교는 **동시 비교(L 기준 / R 나)** 만 유지한다(순차 비교 토글 추가 금지, 시작점 자동 정렬, `동시 비교` 버튼 전면 배치). 이어 듣기(기준 → 나)는 결과 화면의 **`여기를 비교해 보세요` 카드 하나에만** 허용한다(2026-12-27 사용자 승인). 이 카드에 점수·`차이가 들려요` 같은 응답 버튼·다시 녹음 버튼을 넣지 않는다.
   - **UI 용어·레이아웃:**
     - 앱 제목은 `방송문 AI 어시스턴트`, 잠금 버튼 없음, 배속 설정 없음, 상단 불필요 안내문구 없음.
     - 일상 한국어만 사용: `휴지` 대신 `끊어읽기`, `순수 발화 속도` 대신 `속도`, `에너지` 대신 `성량`. 사용자 화면·피드백 문구에 외부 API명(Azure/Gemini)이나 음성학 기호(IPA/Hz/dBFS) 노출 금지.
     - 결과 화면: 오독이 있을 때 최상단 `대본과 다르게 읽은 곳` 카드 → 총점 → `여기를 비교해 보세요` 카드(비교할 문장이 있을 때만) → 7요소 컴팩트 레이더(공식 6항목 + 성량) → 얇은 내 녹음 `전체 듣기` 바(유지 필수, `ui.test.mjs` 검사 대상) → 녹음한 문장만 표시하는 문장별 1:1 비교(상향 2단 파형 + 동시 비교). 구버전 대형 듣고 비교하기 카드(`listen-compare-card`)·코치 리본·핵심 개선 Top3·대본 인라인 이슈 마커·순차 비교 토글을 다시 넣지 않는다. **점수 증감 표시(`직전 대비 ▲▼`)도 다시 넣지 않는다**(같은 녹음도 다시 채점하면 점수가 달라지므로 실력 변화로 오해하게 됨, 2026-12-27 제거). 하단 CTA는 왼쪽 `다시 녹음하기` + 오른쪽 테두리 `다른 방송문`.
     - 로딩 화면: 보정된 고양이 실사 이미지(`src/loading-cat.webp`) + 가벼운 틸트/스피너 애니메이션 유지(일러스트로 교체 금지).
     - 폐기된 기능: **문장별 실시간 억양 따라 말하기(`dialog-shadow`)** 는 2026-12-23 실사용 검증 후 사용자 결정으로 완전 제거됨(재도입 금지).
   - **성능 아키텍처:** `gemini.ts`의 정적 프리픽스 우선 배치와 `handler.ts`의 DB/Storage 저장 ↔ AI 평가 병렬 실행 구조를 순차 실행으로 되돌리지 않는다. 부분 녹음을 위해 모델 WAV를 자동 절단하거나 Gemini 호출을 2회로 분리하지 않는다.
5. **빌드·CI·노출 구조 준수**
   - 프론트엔드 수정은 반드시 `src/`에서만 한다(`dist/`는 `.gitignore` 대상이라 커밋되지 않고 CI가 매번 다시 빌드함).
   - npm 의존성이나 외부 번들러를 추가하지 않는다(`node build.mjs` 순수 번들 유지, `dist/index.html < 500KB`).
   - 루트 `_site/index.html`에 `pa` 링크를 추가하지 않는다.
   - **CI 함정:** `.github/workflows/deploy-pages.yml`의 `Build pa`는 `continue-on-error: true`이고 테스트보다 빌드를 먼저 실행한다. **테스트 실패가 배포를 막지 않고, 빌드 실패 시 PA가 빠진 채로 사이트가 배포**되므로 푸시 전 로컬에서 빌드·테스트를 반드시 전부 통과시켜야 한다.
6. **공유 모노레포(`~/apps`) 커밋·푸시 주의**
   - `~/apps`에는 `gym/`, `today/`, `hiddenword/`, `lucky/` 등 다른 세션의 변경/스테이징 파일이 공존할 수 있다. 타 앱 파일을 절대 언스테이지하거나 건드리지 말고 반드시 `pa/` 경로만 명시해 커밋한다(`git commit -- pa/...`).
   - 로컬 `main`이 `origin/main`과 분기된 상태에서는 `git worktree add --detach /tmp/pa-push-wt origin/main` + `cherry-pick` + `push origin HEAD:main`으로 안전하게 배포한다.

---

## 채점 · 평가 파이프라인 (v3 기준)

```
[브라우저]
  recorder.js (16kHz mono PCM16 WAV, echo/noise/AGC OFF, 최대 180초·6MB)
    → audio.js analyzePcm() (상대 문턱값 speechThreshold: -56dBFS 최소 기준 + p90/p99 상대 판정,
       0.1s 미만 가장자리 클릭 제거, 50ms 성량 타임라인 + 정확한 끊어읽기 횟수)
    → POST /evaluate (multipart: audio + client_metrics + script_id + mode + attempt_id)

[Edge Function: pa-coach]
  1) 원본 WAV 무음·짧음 게이트 (analyzeSpeechPresence — 원본 기준, 무음 증폭 차단)
  2) DB/Storage 원본 WAV 저장  ||  AI 평가 병렬 실행 (25초 동기 대기, 초과 시 pending 폴링;
     80초+ 긴 녹음은 대부분 25초를 넘어 폴링으로 완료됨)
  3) 채점용 음량 정규화 (loudness.ts normalizeWavForScoring):
     - 발화 구간 RMS → -24.0 dBFS 선형 보정 (최대 +24dB / -12dB)
     - 1ms 블록 단위 앞뒤 ±6ms(약 6ms) 룩어헤드 클릭 전용 피크 리미터(-1.5 dBFS)
     - 원본 WAV는 변경하지 않고 Storage에 그대로 보관; Gemini/Azure에만 보정 사본 전달
     - lowVolume 플래그는 Gemini 프롬프트에 넣지 않음(24dB 최대 보정에도 미달인 <-48dBFS일 때만 UI 경고)
  4) Gemini 평가 (gemini.ts, gemini-3.5-flash, Files API 모델 오디오 캐시):
     - 4단계 순서 강제: (1) 원문 그대로 받아쓰기(heard_transcript) → (2) 실제 읽은 문장만 정렬
       → (3) 단어별 오독 감시 → (4) AUDIO A 대비 6항목 유사도(0-100) 채점
     - 서버 결정적 semi-global DP 정렬로 script_mismatch / acc(일치율 상한) / misread_items 확정
     - 참고: 현재 긴 녹음 실측에서 cached_tokens는 0으로 기록되어 Implicit Prefix Caching 효과는 미확인 상태
  5) 영어 미세 발음 보강 (fine_pron.ts, en 전용, 100% fail-open):
     - Azure Speech Pronunciation Assessment REST (F0 무료 티어, 1청크씩 순차 호출)
     - 26초 초과는 20ms RMS 무음 스냅으로 <=24초 분할 (전체 예산 16초, 청크 타임아웃 8초)
     - 모델 기준 캐시(_pron_ref)로 모델에도 있는 패턴 오탐 억제
     - applyFinePron(): 별도 카드/API명 노출 없이 기존 pronunciation 점수·총점에 통합 반영 +
       일상 한국어 교정 팁을 phrase_issues에 병합 (문장당 최대 2건, 추가 최대 6건, 총 12건)
  6) 저장: score_version = 3, feedback.content.loudness 기록
```

- **7요소 표시 구조:** 공식 6항목(발음·억양·강세·끊어읽기·톤·속도, 합계 100점 — 항목별 배점과 세부 등급 기준은 DB `pa_rubrics`에서만 조회) + 클라이언트 50ms 음향 성량 유사도(표시용 7번째 요소).
- **버전 호환 (`main.js`):**
  - 연습 화면 요약은 최근 50건 중 최신 기록과 같은 `score_version`끼리 **'최고'**와 **'최근'** 점수를 집계한다.
  - 더 새로운 `score_version` 기록이 있으면 이전 버전 점수에 **'이전 채점'** 표시를 붙인다(전체 기록 시트·결과 화면). 버전이 다른 점수는 서로 비교하지 않는다.
- **결과 화면 표시 규칙 (`feedback.js`):** 오독 목록에서 설명 문구·띄어쓰기 차이·중복을 빼고, `대본과 다르게 읽은 곳이 있어요` 총평은 서버가 오독으로 총점 상한을 건 경우(`acc < 0.96`)에만 띄운다. 항목 요약 옆에는 같은 항목의 지적이 있는 문장 번호를 함께 적는다.
- **`여기를 비교해 보세요` 카드:** `pickCompareIssue`가 AI 지적(억양·강세·끊어읽기·속도만) 중 최근 10회에 자주 지적된 문장을 고르고, 직전에 보여 준 문장은 다른 후보가 있으면 피한다. 오독이 있는 문장, 소리로 구간을 확인하지 못한 문장(`measured`·`confidence`), 길이 비가 0.65~1.5를 벗어난 문장은 제외하며, 후보가 없으면 카드를 만들지 않는다. AI가 짚는 위치는 반복되지만 이유 분류는 자주 바뀌므로 항목명 없이 `AI 의견 · …`으로만 적는다. 재생은 `playAlignedSentence`의 `pair` 모드(기준 → 0.45초 → 나, `matchPairGains`로 음량 맞춤)다. 디자인은 Claude Design 시안(`.pair-*`)이다.
- **기준 문장 시각:** `buildSegmentsFromPauses`가 쉼을 뺀 말한 시간과 쉰 길이로 모든 문장 경계를 한꺼번에 정한다(쉼이 문장 수보다 적으면 글자 수 비율로 추정). 문장 앞뒤가 잘리면 비교 재생과 채점 프롬프트가 함께 틀어지므로, 새 방송문을 등록하면 문장별 `기준` 버튼으로 경계를 확인한다.

---

## 파일 구성

### 프론트엔드 (`~/apps/pa/`)
- `build.mjs`: 의존성 없는 단일 파일 번들러 (`src/*` → `dist/index.html`, `dist/404.html`, `dist/manifest.webmanifest`, `dist/loading-cat.webp`). 결합 후 `vm.Script` 구문 검사 및 `</script` 주입 검사 포함. 현재 `dist/index.html` 약 304KB (`< 500KB`).
- `src/page.html`, `src/style.css`: Claude Duet 톤 미니멀 라이트/다크 모바일 퍼스트 UI.
  - 연습 화면: 기준 모델 플레이어 → 대본(넘버링 없이 좌측 28px 플레이 슬롯, 정수 30px 첫 줄 정렬) → 압축 연습 기록 요약 + 전체 기록 시트, 하단 고정 플로팅 캡슐 녹음 도크(`#rec-dock`, 스크롤 독립 · `.result-actions`와 동일 위치/질감).
  - 로딩 화면: 보정된 고양이 사진(`src/loading-cat.webp`) + 틸트/스피너.
  - 결과 화면: 오독 카드(오독 시) · 총점 · `여기를 비교해 보세요` 카드 · 7요소 컴팩트 레이더 · 얇은 내 녹음 `전체 듣기` 바 · 녹음한 문장별 1:1 시작점 정렬 비교(상향 2단 파형 + `동시 비교` 우선 3버튼) · 하단 고정 CTA(`다시 녹음하기` / `다른 방송문`).
- `src/audio.js`: 브라우저 PCM 분석(`trimSilence`, `analyzePcm` 상대 문턱값), 16kHz 안티앨리어싱 WAV 인코더, 글로벌 DP 시작점 정렬(`alignSentenceBounds`), Fritsch-Butland 상향 2단 파형 SVG(`buildMirrorLaneData`), L/R 동시 비교 재생 지원.
- `src/recorder.js`: 브라우저 마이크 녹음(iOS Safari `audio/mp4` / Chromium `audio/webm` 우선, `webm` 전용 `timeslice`, iOS 녹음 전후 `audioSession` 전환 및 화면 숨김 시 재생 정지, 180초 자동 정지, `stop()` finally 정리, 8MB 압축/25MB WAV 업로드 상한).
- `src/api.js`: `pa-coach` Edge Function REST 클라이언트(`pa:token` Bearer 인증).
- `src/markup.js`: 대본 마크업(`/`, `//`, `**강세**`, 날짜 `12/16` 보존) 안전 렌더링 및 XSS 이스케이프.
- `src/feedback.js`: 오독 목록 정리, 이전 채점 판별, 항목 요약과 문장 지적 연결, 비교할 문장 고르기 등 결과 표시용 순수 함수.
- `src/main.js`: 화면 라우팅·인증 게이트(숫자 키패드 `inputmode="numeric"`)·플레이어·녹음·로딩·결과 렌더링·버전별 최고/최근 집계·히스토리 시트·대본 CRUD 제어.
- `src/loading-cat.webp`, `src/manifest.webmanifest`: 정적 자산.
- `test/audio.test.mjs`, `test/feedback.test.mjs`, `test/ui.test.mjs`: Node 내장 `node --test` 스위트(현재 35개).

### 백엔드 (`~/apps/pa/supabase/`)
- `config.toml`: `[functions.pa-coach] verify_jwt = false`.
- `functions/pa-coach/index.ts`: Deno 진입점 및 환경변수 바인딩.
- `functions/pa-coach/handler.ts`: REST 라우팅, 인증 잠금, `sanitizeMetrics`(허용 목록 방식 — 새 `client_metrics` 필드 추가 시 서버 허용 목록도 함께 추가 필수), 모델 오디오 Files API 캐시(`apiKey` 해시 태그 키 + DB 영속화 + 실패 시 10분 네거티브 캐시), 음량 보정 호출, Storage/DB 저장과 AI 평가 병렬 실행.
- `functions/pa-coach/loudness.ts`: 채점용 음량 정규화(`normalizeWavForScoring`: `-24 dBFS` 목표, `+24/-12 dB` 한도, 1ms 블록·±6ms 룩어헤드 `-1.5 dBFS` 클릭 전용 리미터, 원본 비변경).
- `functions/pa-coach/gemini.ts`: `analyzeSpeechPresence`, Gemini Files API 업로드, 정적 프리픽스 우선 페이로드, semi-global DP 대본 정렬, `validateAndSumRubric` / `sumRubricTotal`, `score_version: 3`.
- `functions/pa-coach/fine_pron.ts`: 영어 미세 발음(자음 혼동·모음 앞 `the`·단어 뭉개짐) Azure 음소 검증 및 `applyFinePron` 통합 병합, `_pron_ref` 생성/캐시, 26초 초과 무음 스냅 분할, 완전 fail-open.
- `functions/pa-coach/auth.ts`: HMAC-SHA256 30일 토큰 발급/검증 및 상수 시간 비교.
- `functions/pa-coach/index_test.ts`: Deno 단위/통합 테스트(현재 22개, 더미 배점·더미 문장 사용).
- `migrations/`: `202612160001_pa_coach.sql`, `202612160002_pa_coach_rpcs.sql` — RLS 잠금 테이블 4개(`pa_rubrics`, `pa_scripts`, `pa_attempts`, `pa_auth_guard`), RPC 3개(`pa_begin_auth_attempt`, `pa_reset_auth_guard`, `pa_script_attempt_stats`), Private Storage 버킷 `pa-coach`.
- 한국어 방송문 확장은 DB `pa_rubrics`와 `+ 방송문 추가` 흐름에 `ko` 지원이 준비되어 있으며, UI 언어 필터는 필요 시 활성화한다.

### Edge Function REST API (`/functions/v1/pa-coach`)
- `POST /verify` — PIN 검증 및 30일 Bearer 토큰 발급(5회 실패 시 10분 잠금, 전체 사용자 공용)
- `GET /scripts` — 방송문 목록 + signed URL (`_gemini_file`, `_pron_ref` 자동 제거)
- `POST /scripts` — 새 방송문 + 기준 보이스 업로드
- `PATCH /scripts/:id` — 대본·제목·구분 수정(기존 `_gemini_file`/`_pron_ref` 보존; 앱에서 저장 시 문장 시각도 재계산. **주의:** `_pron_ref`는 `문장번호:단어위치` 기준이며 음원 경로로만 유효성을 판단하므로, 대본 단어를 고쳤다면 DB `model_metrics`에서 `_pron_ref`를 제거해야 다음 영어 평가 뒤 자동 재생성됨)
- `DELETE /scripts/:id` — **주의(파괴적 삭제):** 방송문과 함께 **해당 방송문의 모든 연습 기록과 WAV 파일까지 영구 삭제**됨. 기준 음원 교체 API가 따로 없으므로 음원 교체 목적의 삭제·재등록 금지
- `PATCH /rubrics/:lang` — 목표 점수 변경
- `POST /evaluate` — 녹음 업로드 및 평가 실행(25초 동기 대기; 클라이언트 `attempt_id`로 iOS 네트워크 끊김 시 결과 복구)
- `POST /attempts/:id/re-evaluate` — 기존 녹음 재평가(**주의:** 기존 점수와 피드백을 먼저 비운 뒤 실행하므로 실패 시 이전 점수가 남지 않음)
- `GET /attempts` — 연습 기록 목록(`?script_id=...`, 최근 50건)
- `GET /attempts/:id` — 단건 결과 + signed URL 조회
- `DELETE /attempts/:id` — 연습 기록 + Storage WAV 삭제

---

## 검증 및 배포

```bash
# 1. 프론트 빌드 + 테스트 (전부 통과해야 함 — 현재 35/35)
cd ~/apps/pa
node build.mjs
node --test test/*.test.mjs

# 2. 백엔드 테스트 (전부 통과해야 함 — 현재 22/22)
deno test --allow-env supabase/functions/pa-coach/index_test.ts

# 3. 동일 origin 세션 격리 검사 (today/gym/best 3개 검사; pa/는 위 ui.test.mjs + 수동 확인)
cd ~/apps
node scripts/check-signout-scope.mjs
```

- **프론트 배포:** `origin/main` 푸시 시 `.github/workflows/deploy-pages.yml`이 빌드·배포(단, `continue-on-error: true`이므로 로컬 테스트 통과 필수).
- **백엔드 배포:** 로컬 CLI로 직접 배포(GitHub Actions는 현재 테스트만 실행하고 배포는 `skipped`):
  ```bash
  cd ~/apps/pa
  supabase functions deploy pa-coach --project-ref tcbooffrdacfatywdzcm --no-verify-jwt --use-api
  ```

---

## 알려진 P2 개선 후보 (현재 차단 결함 없음)

- **재평가 경로 구 측정값:** `handler.ts` 재평가 경로는 DB에 저장된 기존 `client_metrics`를 그대로 사용하므로, 구버전(v2) 기록을 재평가할 경우 과거 오측정된 `pauseCount`가 그대로 전달될 수 있음(신규 녹음에는 영향 없음).
- **긴 녹음에서 Azure 16초 예산 한도:** `fine_pron.ts`의 `AZURE_TOTAL_BUDGET_MS = 16_000`과 F0 순차 1청크 제한으로 100초+ 대본은 완료된 1~3청크(내용어 14~49%, 실패 청크는 건너뜀)만 검사하고 종료됨(fail-open, 총점 영향 미미).
- **보강 가능한 단위 테스트:** 재평가 경로의 음량 정규화, 정규화 실패 시 fail-open 원본 채점.
- **미실측 검증 항목:** 저음량으로 녹음된 저품질(오독/단조로움) 음성을 정규화했을 때 점수 부풀림이 없는지 추가 확인 여지 있음.

---

## Supabase Secret / 환경변수 이름

값은 Supabase Secrets에서만 관리하며 저장소에 기록하지 않는다.
- 인증: `PA_ACCESS_PIN`, `PA_TOKEN_SECRET`
- Gemini: `GEMINI_API_KEY`, `GEMINI_MODEL_PRO`, `GEMINI_MODEL_FLASH`, `GEMINI_THINKING_LEVEL`, `GEMINI_THINKING_BUDGET`
- 미세 발음 평가(선택, fail-open): `AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`, `PA_FINE_PRON_MED_THRESHOLD` *(현재 미설정 시 코드 기본값 `60` 사용)*

---

## 비공개 운영 메모

로컬 전용 비공개 운영 정보(외부 API 프로젝트 위치, 결제 계정, 시드 데이터 보관 위치, 실제 등록 대본 현황 등)는 `~/.config/pa/NOTES.md`에 둔다.
- 해당 파일이 없거나 접근할 수 없는 환경(원격 세션 등)에서는 추측하지 말고 사용자에게 직접 확인한다.
- `pa/` 작업을 시작할 때 `~/.config/pa/NOTES.md` 6절의 매일 점검 결과를 확인하고, 문제가 있으면 사용자에게 알린다.
- `~/.config/pa/NOTES.md`의 내용을 저장소 파일·커밋 메시지·이슈로 절대 옮겨 적지 않는다.

-- ═══════════════════════════════════════════════════════════════════════════
-- readingtime — 0003_readingtime_userdata.sql
-- 함께 읽기: 각 사용자의 RTUserData(책+세션) 스냅샷 + "지금 읽는 중" 프레즌스를 공유 저장.
-- 지오·소연 두 사람(고정 household)이 서로의 스냅샷을 읽어 홈 파트너 행·파트너 통계를 렌더.
-- 앱이 userData 변경 시 upsert(data), 세션 시작/종료 시 reading_since 갱신.
--
-- data = RTUserData JSON (iso8601 날짜) 문자열. 쿼리 대상 아님(표시용 스냅샷) → text.
-- 쓰기: owner-only. 읽기: household 2인 상호(read-only). service_role 앱 번들 금지(기존 원칙).
-- 비파괴: 신규 테이블만. 종이/전자책 기존 파이프라인(readingtime_daily·book_reading_seconds) 무손상.
-- uid(실측 2026-07-12): 지오 = 7bae5645-…, 소연 = aeafd9a7-…
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists readingtime_userdata (
  owner_id      uuid primary key references auth.users on delete cascade,
  data          text not null,                 -- RTUserData JSON 스냅샷
  reading_since timestamptz,                    -- 활성 세션 시작 시각(프레즌스) — 없으면 idle
  updated_at    timestamptz not null default now()
);

alter table readingtime_userdata enable row level security;

-- 읽기: 고정 2인 household 상호 (본인 것 + 파트너 것)
create policy readingtime_userdata_select on readingtime_userdata for select using (
  auth.uid() in (
    '7bae5645-61c6-4476-9ff2-4c30a72812ff',   -- 지오
    'aeafd9a7-4094-4e7c-a621-188d6b2e336d'    -- 소연
  )
  and owner_id in (
    '7bae5645-61c6-4476-9ff2-4c30a72812ff',
    'aeafd9a7-4094-4e7c-a621-188d6b2e336d'
  )
);

-- 쓰기: owner-only (본인 스냅샷만 upsert)
create policy readingtime_userdata_write on readingtime_userdata for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

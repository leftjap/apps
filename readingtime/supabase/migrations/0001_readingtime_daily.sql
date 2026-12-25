-- ═══════════════════════════════════════════════════════════════════════════
-- readingtime — 0001_readingtime_daily.sql
-- 종이책 독서 시간(초) 일별 집계. 리딩타임 iOS 앱(엎어놓기/수동)이 upsert.
-- 밀리의서재(PC 전자책)와 별개 — 그건 book_reading_seconds(source='millie-*')에 있음.
--   → 통합은 '표시 계층'에서만(리딩타임 대시보드가 두 테이블을 읽어 종이+전자 구분 표시).
--   → book_reading_seconds 는 건드리지 않음(밀리 파이프라인·Book '밀리 독서시간' 카드 무손상).
-- source 를 PK 에 포함해 같은 날 flip/manual 두 방식이 공존.
-- RLS: owner-only (book 0005 single-user 패턴 미러).
-- 비파괴: 신규 테이블만 추가. 공유 프로젝트 tcbooffrdacfatywdzcm.
-- 적용: ✅ 2026-07-01 `supabase db query --linked` (인증된 CLI, keychain). 검증: 컬럼 5·PK(owner_id,day,source)·RLS owner-only.
-- ═══════════════════════════════════════════════════════════════════════════

create table readingtime_daily (
  owner_id   uuid not null references auth.users on delete cascade,
  day        date not null,
  seconds    integer not null default 0,
  source     text not null,          -- 'flip' | 'manual'
  updated_at timestamptz not null default now(),
  primary key (owner_id, day, source)
);

create index readingtime_daily_owner_day
  on readingtime_daily (owner_id, day desc);

-- ───────────────────────────────────────────────────────────────────────────
-- RLS — owner-only (본인 데이터만 읽기/쓰기)
-- ───────────────────────────────────────────────────────────────────────────

alter table readingtime_daily enable row level security;

create policy readingtime_daily_select on readingtime_daily for select using (
  owner_id = auth.uid()
);

create policy readingtime_daily_write on readingtime_daily for all
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

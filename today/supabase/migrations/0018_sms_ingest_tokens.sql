-- ═══════════════════════════════════════════════════════════════════════════
-- Today — 0018_sms_ingest_tokens.sql
-- iOS 단축어 → Edge Function `sms-card-ingest` 인증용 디바이스 토큰.
-- 발급은 Supabase Studio 직접 INSERT (UI 발급 화면 없음).
--
-- 발급 SQL:
--   insert into today_sms_ingest_tokens (token, owner_id, label)
--   values (encode(gen_random_bytes(24), 'hex'), '<auth.users.id>', '아이폰 단축어')
--   returning token;
-- ═══════════════════════════════════════════════════════════════════════════

create table if not exists today_sms_ingest_tokens (
  token text primary key,
  owner_id uuid not null references auth.users on delete cascade,
  label text,
  last_used_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists today_sms_ingest_tokens_owner
  on today_sms_ingest_tokens (owner_id);

alter table today_sms_ingest_tokens enable row level security;

-- 본인 토큰 메타 SELECT 만 허용 (UI에서 발급 내역 확인 시).
-- INSERT/UPDATE/DELETE 는 service role 만 (Studio 직접 / Edge Function last_used_at 갱신).
create policy own_select on today_sms_ingest_tokens for select
  using (owner_id = auth.uid());

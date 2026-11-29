-- Today — 0033_ai_edits.sql
-- AI 편집 요청. 화면이 넣고(pending) 맥 데몬(service role)이 처리해 결과 세 안을 적는다.
-- 화면은 적용·취소 때 행을 지우고, 데몬은 7일 지난 행을 지운다.

create table today_ai_edits (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users on delete cascade,
  entry_id uuid not null references today_entries on delete cascade,
  menu text not null check (menu in (
    '웃기게','긴장감 있게','설명이 아닌 장면으로','유려하게','간결하게','디테일하게','묘사 생생하게')),
  source text not null check (char_length(source) between 1 and 4000),
  status text not null default 'pending' check (status in ('pending','running','done','error')),
  results jsonb check (results is null or (jsonb_typeof(results) = 'array' and jsonb_array_length(results) = 3)),
  error text,
  created_at timestamptz not null default now(),
  claimed_at timestamptz,
  finished_at timestamptz
);

create index today_ai_edits_status_created on today_ai_edits (status, created_at);

alter table today_ai_edits enable row level security;

create policy today_ai_edits_select on today_ai_edits for select using (user_id = auth.uid());

create policy today_ai_edits_insert on today_ai_edits for insert with check (
  user_id = auth.uid()
  and status = 'pending' and results is null and error is null
  and claimed_at is null and finished_at is null
  and exists (
    select 1 from today_entries e
    where e.id = entry_id and e.owner_id = auth.uid() and e.deleted_at is null
  )
);

create policy today_ai_edits_delete on today_ai_edits for delete using (user_id = auth.uid());

-- update 정책 없음: 화면은 고치지 않는다. 데몬은 service role 이라 RLS 를 거치지 않는다.

alter publication supabase_realtime add table today_ai_edits;

-- 롤백: drop table today_ai_edits cascade;

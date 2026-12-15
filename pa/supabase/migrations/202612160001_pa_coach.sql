-- PA Voice Coach tables (in public schema, locked down via RLS + REVOKE) & private storage bucket.
-- Zero anon/authenticated policies: service_role only via Edge Function.

create table if not exists public.pa_rubrics (
  lang text primary key check (lang in ('en', 'ko')),
  target_score numeric not null default 90 check (target_score >= 0 and target_score <= 100),
  rules_note text not null default '',
  criteria jsonb not null,
  updated_at timestamptz not null default now()
);

create table if not exists public.pa_scripts (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  lang text not null check (lang in ('en', 'ko')),
  category text not null default '',
  script_text text not null,
  segments jsonb not null default '[]'::jsonb,
  model_audio_path text not null,
  model_audio_mime text not null default 'audio/mp4',
  model_wav_path text not null,
  model_duration_sec numeric not null default 0 check (model_duration_sec >= 0),
  model_metrics jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint pa_scripts_lang_title_key unique (lang, title)
);

create table if not exists public.pa_attempts (
  id uuid primary key default gen_random_uuid(),
  script_id uuid not null references public.pa_scripts(id) on delete cascade,
  status text not null check (status in ('pending', 'acoustic_only', 'done', 'error')),
  error_message text,
  user_wav_path text not null,
  duration_sec numeric not null default 0 check (duration_sec >= 0),
  client_metrics jsonb not null default '{}'::jsonb,
  total_score numeric check (total_score is null or (total_score >= 0 and total_score <= 100)),
  rubric jsonb,
  feedback jsonb,
  ai_model text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.pa_auth_guard (
  key text primary key,
  fail_count integer not null default 0 check (fail_count >= 0),
  locked_until timestamptz,
  updated_at timestamptz not null default now()
);

-- Ensure idempotent constraint upgrades if tables already existed
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'pa_scripts_lang_title_key') then
    alter table public.pa_scripts add constraint pa_scripts_lang_title_key unique (lang, title);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pa_scripts_duration_nonneg') then
    alter table public.pa_scripts add constraint pa_scripts_duration_nonneg check (model_duration_sec >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pa_attempts_duration_nonneg') then
    alter table public.pa_attempts add constraint pa_attempts_duration_nonneg check (duration_sec >= 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pa_attempts_score_range') then
    alter table public.pa_attempts add constraint pa_attempts_score_range check (total_score is null or (total_score >= 0 and total_score <= 100));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'pa_auth_guard_fail_nonneg') then
    alter table public.pa_auth_guard add constraint pa_auth_guard_fail_nonneg check (fail_count >= 0);
  end if;
end $$;

create index if not exists idx_pa_scripts_lang_created on public.pa_scripts (lang, created_at asc);
create index if not exists idx_pa_attempts_script_created on public.pa_attempts (script_id, created_at desc);

-- Auto-touch updated_at trigger
create or replace function public.pa_touch_updated_at()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_pa_rubrics_updated on public.pa_rubrics;
create trigger trg_pa_rubrics_updated before update on public.pa_rubrics for each row execute function public.pa_touch_updated_at();
drop trigger if exists trg_pa_scripts_updated on public.pa_scripts;
create trigger trg_pa_scripts_updated before update on public.pa_scripts for each row execute function public.pa_touch_updated_at();
drop trigger if exists trg_pa_attempts_updated on public.pa_attempts;
create trigger trg_pa_attempts_updated before update on public.pa_attempts for each row execute function public.pa_touch_updated_at();
drop trigger if exists trg_pa_auth_guard_updated on public.pa_auth_guard;
create trigger trg_pa_auth_guard_updated before update on public.pa_auth_guard for each row execute function public.pa_touch_updated_at();

-- Atomic auth failure counter (prevents concurrent brute-force race)
create or replace function public.pa_record_auth_failure(
  p_key text,
  p_max_fails integer default 5,
  p_lock_minutes integer default 10
)
returns table(fail_count integer, locked_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
begin
  return query
  insert into public.pa_auth_guard as g (key, fail_count, locked_until, updated_at)
  values (
    p_key,
    1,
    case when 1 >= p_max_fails then v_now + make_interval(mins => p_lock_minutes) else null end,
    v_now
  )
  on conflict (key) do update
  set fail_count = case
        when g.locked_until is not null and g.locked_until <= v_now then 1
        else g.fail_count + 1
      end,
      locked_until = case
        when g.locked_until is not null and g.locked_until > v_now then g.locked_until
        when (case when g.locked_until is not null and g.locked_until <= v_now then 1 else g.fail_count + 1 end) >= p_max_fails
          then v_now + make_interval(mins => p_lock_minutes)
        else null
      end,
      updated_at = v_now
  returning g.fail_count, g.locked_until;
end;
$$;

create or replace function public.pa_reset_auth_guard(p_key text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.pa_auth_guard (key, fail_count, locked_until, updated_at)
  values (p_key, 0, null, now())
  on conflict (key) do update
  set fail_count = 0, locked_until = null, updated_at = now();
$$;

alter table public.pa_rubrics enable row level security;
alter table public.pa_scripts enable row level security;
alter table public.pa_attempts enable row level security;
alter table public.pa_auth_guard enable row level security;

revoke all on public.pa_rubrics from public, anon, authenticated;
revoke all on public.pa_scripts from public, anon, authenticated;
revoke all on public.pa_attempts from public, anon, authenticated;
revoke all on public.pa_auth_guard from public, anon, authenticated;
revoke all on function public.pa_touch_updated_at() from public, anon, authenticated;
revoke all on function public.pa_record_auth_failure(text, integer, integer) from public, anon, authenticated;
revoke all on function public.pa_reset_auth_guard(text) from public, anon, authenticated;
grant execute on function public.pa_record_auth_failure(text, integer, integer) to service_role;
grant execute on function public.pa_reset_auth_guard(text) to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'pa-coach',
  'pa-coach',
  false,
  10485760,
  array[
    'audio/wav',
    'audio/x-wav',
    'audio/mp4',
    'audio/m4a',
    'audio/x-m4a',
    'audio/mpeg',
    'audio/webm',
    'audio/ogg'
  ]
)
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

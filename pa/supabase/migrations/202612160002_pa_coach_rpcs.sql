-- Atomic pre-check auth attempt RPC + unbounded script attempt stats RPC

create or replace function public.pa_begin_auth_attempt(
  p_key text,
  p_max_fails integer default 5,
  p_lock_minutes integer default 10
)
returns table(allowed boolean, fail_count integer, locked_until timestamptz)
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
  v_row public.pa_auth_guard%rowtype;
  v_next_fails integer;
  v_next_lock timestamptz;
begin
  insert into public.pa_auth_guard (key, fail_count, locked_until, updated_at)
  values (p_key, 0, null, v_now)
  on conflict (key) do nothing;

  select * into v_row
  from public.pa_auth_guard
  where key = p_key
  for update;

  if v_row.locked_until is not null and v_row.locked_until > v_now then
    return query select false, v_row.fail_count, v_row.locked_until;
    return;
  end if;

  if v_row.locked_until is not null and v_row.locked_until <= v_now then
    v_next_fails := 1;
  else
    v_next_fails := v_row.fail_count + 1;
  end if;

  if v_next_fails >= p_max_fails then
    v_next_lock := v_now + make_interval(mins => p_lock_minutes);
  else
    v_next_lock := null;
  end if;

  update public.pa_auth_guard
  set fail_count = v_next_fails,
      locked_until = v_next_lock,
      updated_at = v_now
  where key = p_key;

  return query select (v_next_fails <= p_max_fails), v_next_fails, v_next_lock;
end;
$$;

create or replace function public.pa_script_attempt_stats()
returns table(
  script_id uuid,
  attempt_count bigint,
  latest_attempt_id uuid,
  latest_status text,
  latest_total_score numeric,
  latest_created_at timestamptz
)
language sql
security definer
set search_path = ''
as $$
  with counts as (
    select a.script_id, count(*)::bigint as attempt_count
    from public.pa_attempts a
    group by a.script_id
  ),
  latest as (
    select distinct on (a.script_id)
      a.script_id,
      a.id as latest_attempt_id,
      a.status as latest_status,
      a.total_score as latest_total_score,
      a.created_at as latest_created_at
    from public.pa_attempts a
    order by a.script_id, a.created_at desc
  )
  select c.script_id, c.attempt_count, l.latest_attempt_id, l.latest_status, l.latest_total_score, l.latest_created_at
  from counts c
  join latest l on l.script_id = c.script_id;
$$;

revoke all on function public.pa_begin_auth_attempt(text, integer, integer) from public, anon, authenticated;
revoke all on function public.pa_script_attempt_stats() from public, anon, authenticated;
grant execute on function public.pa_begin_auth_attempt(text, integer, integer) to service_role;
grant execute on function public.pa_script_attempt_stats() to service_role;

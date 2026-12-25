-- ═══════════════════════════════════════════════════════════════════════════
-- Today 0035 — 보안·알림 보강 (D2, D5, D9, search_path)
--
-- 1) Storage SELECT 정책 소유자 폴더 제한 (today-entries, today-avatars)
--    - public=true 버킷의 공개 URL 렌더링(파트너 사진·아바타)에는 영향 없음
--    - anon 키를 이용한 타인 폴더 목록 조회(list) 차단
--    - 본인 폴더 SELECT 는 유지하므로 avatar upsert:true 정상 동작
-- 2) today_partner_id() 상호 지정 필수화 (D9/NEW-29)
--    - 두 프로필이 서로를 partner_user_id 로 지정한 경우에만 파트너로 인정
--    - 지오↔소연은 상호 지정 상태이므로 기존 동작 동일
-- 3) today_notify_new_comment() 답글 알림 확장 (D5)
--    - 글 작성자 외에, 공유 중인 미삭제 글에 먼저 댓글을 단 사람에게도 답글 알림 발송
--    - 댓글 작성자 본인 및 봇 계정(f74a3d8a-f449-4c25-82d1-509dc70a9988)은 제외, 중복 방지
-- 4) search_path 미고정 함수(set_updated_at, today_writing_time_keep_max) 고정
-- ═══════════════════════════════════════════════════════════════════════════

-- 1) Storage SELECT 정책: 본인 폴더만 조회 허용 (목록 유출 차단)
drop policy if exists today_entries_select on storage.objects;
create policy today_entries_select on storage.objects
  for select
  using (
    bucket_id = 'today-entries'
    and auth.role() = 'authenticated'
    and (auth.uid())::text = (storage.foldername(name))[1]
  );

drop policy if exists today_avatars_select on storage.objects;
create policy today_avatars_select on storage.objects
  for select
  using (
    bucket_id = 'today-avatars'
    and auth.role() = 'authenticated'
    and (auth.uid())::text = (storage.foldername(name))[1]
  );

-- 2) today_partner_id(): 상호 파트너 지정 검증 (단방향 자기지정 차단)
create or replace function today_partner_id()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select p1.partner_user_id
    from today_profiles p1
    join today_profiles p2
      on p2.user_id = p1.partner_user_id
     and p2.partner_user_id = p1.user_id
   where p1.user_id = auth.uid()
   limit 1
$$;

-- 3) today_notify_new_comment(): 글 작성자 + 기존 댓글 작성자(봇·본인 제외)에게 알림
create or replace function today_notify_new_comment()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_owner uuid;
  v_shared boolean;
  v_deleted timestamptz;
  v_bot constant uuid := 'f74a3d8a-f449-4c25-82d1-509dc70a9988'::uuid;
begin
  if new.deleted_at is not null then
    return new;
  end if;

  select owner_id, is_shared, deleted_at
    into v_owner, v_shared, v_deleted
    from today_entries
   where id = new.entry_id;

  if v_owner is null or v_deleted is not null then
    return new;
  end if;

  -- 글 작성자 + (공유 글이면) 앞서 댓글을 남긴 비-봇 참여자 합집합, 댓글 작성자 본인 제외.
  insert into today_notifications (recipient_id, kind, entry_id, comment_id, preview)
  select distinct recipient_id, 'new_comment'::today_notif_kind, new.entry_id, new.id, left(new.body, 50)
    from (
      select v_owner as recipient_id
      union
      select c.author_id as recipient_id
        from today_comments c
       where v_shared = true
         and c.entry_id = new.entry_id
         and c.deleted_at is null
         and c.id <> new.id
    ) recipients
   where recipient_id is not null
     and recipient_id <> new.author_id
     and recipient_id <> v_bot;

  return new;
end;
$$;

-- 4) search_path 고정 (존재하는 함수만 안전하게 적용)
do $$
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'set_updated_at' and p.pronargs = 0) then
    execute 'alter function public.set_updated_at() set search_path = public';
  end if;
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'today_writing_time_keep_max' and p.pronargs = 0) then
    execute 'alter function public.today_writing_time_keep_max() set search_path = public';
  end if;
end;
$$;

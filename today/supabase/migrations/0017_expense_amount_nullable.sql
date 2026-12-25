-- ═══════════════════════════════════════════════════════════════════════════
-- Today — 0017_expense_amount_nullable.sql
-- SMS 파싱 실패 시 sms_raw 만 보존하고 사용자 검토 대기 — amount_krw 미정 → NULL.
-- 0 sentinel 대신 NULL 로 의도 명시.
-- ═══════════════════════════════════════════════════════════════════════════

alter table today_expenses
  alter column amount_krw drop not null;

comment on column today_expenses.amount_krw is
  'KRW 정수. SMS unparsed (source=sms, meta.sms_kind=unparsed) 시 NULL — 사용자 검토 후 보정.';

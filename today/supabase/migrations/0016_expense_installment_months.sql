-- ═══════════════════════════════════════════════════════════════════════════
-- Today — 0016_expense_installment_months.sql
-- SMS 카드 결제 자동 입력 Wave 1: 할부 개월 수 컬럼 추가.
-- 삼성카드 SMS 형식: "2,754,000원 16개월" — amount_krw 는 총액, installment_months 는 회차 수.
-- ═══════════════════════════════════════════════════════════════════════════

alter table today_expenses
  add column if not exists installment_months int;

comment on column today_expenses.installment_months is
  'SMS 할부 결제 시 회차 수 (예: 16개월 → 16). 일시불·해외·자동결제는 NULL.';

alter table today_ai_edits add column instruction text;
alter table today_ai_edits drop constraint today_ai_edits_menu_check;
alter table today_ai_edits add constraint today_ai_edits_menu_check check (menu in (
  '웃기게','긴장감 있게','설명이 아닌 장면으로','유려하게','간결하게','디테일하게','묘사 생생하게','직접 입력'));
alter table today_ai_edits add constraint today_ai_edits_instruction_check check (
  (menu = '직접 입력' and instruction is not null and char_length(instruction) between 1 and 60)
  or (menu <> '직접 입력' and instruction is null));
-- 롤백: 직접 입력 행을 지운 뒤 instruction_check 와 menu_check 를 지우고 일곱 값 check 를 다시 걸고 instruction 열을 지운다.

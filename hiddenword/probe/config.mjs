import { readFileSync } from 'node:fs';

// 시험용 정답과 단서. 단서는 95점 이상이고 뒤로 갈수록 점수가 높아야 한다(build-puzzles.mjs 가 검사한다)
// 뜻과 등급별 기준 낱말은 정답 카드(probe/cards/<정답>.json)에 있다. 단서는 카드의 95점 이상 기준 낱말에서 고른다.
export const ANSWERS = JSON.parse(readFileSync(new URL('answers.json', import.meta.url), 'utf8'))
  .map(({ word, level, hints }, i) => ({ no: i + 1, word, level, hints }));

// 두 채점자 평균 방식(2026-11-25 밤부터)에서 쓰는 기준 단어. 묶음마다 넣어 묶음 사이의 차이를 잰다
export const ANCHORS_V2 = [
  '비옷', '우산', '장마', '호랑이', '맹수', '고양이', '맹세', '계약', '만남',
  '혼인', '신부', '전철', '버스', '수첩', '날짜', '김치', '냉장고', '연필',
];

export const ANCHORS = [
  '비옷', '우산', '장화', '장마', '호랑이', '맹수', '갈기', '고양이',
  '맹세', '계약', '다짐', '만남', '김치', '냉장고', '연필',
];

export const BATCHES = 5;

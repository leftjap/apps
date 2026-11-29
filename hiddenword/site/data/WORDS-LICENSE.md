# words.json 의 출처와 라이선스

`words.json` 은 한국어 맞춤법 사전 hunspell-dict-ko 0.7.92 의 `ko.dic` 에서 명사와 단위 명사(품사 표시 9, 10, 24, 25)만 뽑고, 사전에 없는 외래어와 합성어(`probe/words-loan.txt`), 정답, 정답 카드의 기준 낱말을 더한 목록이다. 만드는 스크립트는 `probe/build-words.mjs` 와 `probe/add-words.mjs` 다.

- 출처: https://github.com/spellcheck-ko/hunspell-dict-ko (Copyright 2008-2019 hunspell-dict-ko contributors, 2017-2019 국립국어원)
- 사전 전체는 GNU General Public License 3.0 으로 배포된다.
- 단어 데이터 대부분은 Creative Commons Attribution-ShareAlike 4.0 International 로 배포된다. 국립국어원 사전에서 가져온 단어 데이터의 원래 라이선스는 CC BY-SA 2.0 KR 이다.

`puzzles.json` 의 점수에서 소수 첫째 자리는 fastText 한국어 단어 벡터 `cc.ko.300.vec`(https://fasttext.cc/docs/en/crawl-vectors.html, Creative Commons Attribution-ShareAlike 3.0)로 잰 유사도의 순위에서 나왔다(`probe/build-puzzles.mjs`). 벡터 자체는 저장소에 넣지 않는다.

이 단어 목록(`words.json`)과 이 목록을 그대로 담은 `local.html` 안의 단어 목록 부분은 같은 조건(CC BY-SA 4.0)으로 다시 쓸 수 있다.

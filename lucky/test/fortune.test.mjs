import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDailyStemFlow,
  getDayWeather,
  getPersonalFortune,
  getPillarDailyCard,
  getStemFlow,
  getTodayCompatibility,
} from '../src/fortune.js';
import {
  balanceKoreanLines,
  buildBoardShareText,
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  wrapKoreanLines,
} from '../src/card.js';
import * as content from '../src/content.js';
import { TEN_STEM_NATURES, formatPillar, getPairBranchCompat } from '../src/saju.js';
import { STEM_SYMBOLS, getScenePrims } from '../src/symbols.js';

const { DAILY_QUOTES, PILLAR_PROFILES, STEM_SCENES } = content;
const TODAY = '2026-12-26';
const day = (n, from = Date.UTC(2026, 0, 1)) => new Date(from + n * 86400000).toISOString().slice(0, 10);
const byFlow = (dateStr) => Object.fromEntries(getDailyStemFlow(dateStr).groups.map((g) => [g.flow, g.items.map((x) => x.hanja).join('')]));

// 화면과 공유 텍스트에 억지 점수·순위·이모지·미완성 값이 섞이지 않았는지 검사
function assertClean(value, where) {
  const str = typeof value === 'string' ? value : JSON.stringify(value);
  assert.doesNotMatch(str, /\d+\s*점(?![가-힣])|\d+\s*위(?![가-힣])|상위\s*\d+%/, `${where}: 점수·순위 표현`);
  assert.doesNotMatch(str, /\p{Extended_Pictographic}/u, `${where}: 이모지`);
  assert.doesNotMatch(str, /undefined|NaN|\[object|\{X/, `${where}: 미완성 값`);
}

test('콘텐츠 완비: 60일주 캐릭터, 10×10 자연 비유, 흐름별 문구 20개, 무점수·무이모지', () => {
  assert.equal(PILLAR_PROFILES.length, 60);
  assert.ok(PILLAR_PROFILES.every((p) => p.alias && p.analogy && p.trait));
  assert.equal(STEM_SCENES.length, 10);
  assert.equal(new Set(STEM_SCENES.flat()).size, 100);
  assert.ok(STEM_SCENES.flat().every((s) => s.endsWith('날')), "'이라'가 이어 붙도록 '날'로 끝나야 한다");
  for (const flow of ['rise', 'steady', 'rest']) assert.equal(new Set(DAILY_QUOTES[flow]).size, 20);
  assert.equal(new Set(STEM_SYMBOLS).size, 10);
  const { GROUND_LINES, ...copy } = content; // GROUND_LINES 의 {X} 는 60일진 검사에서 채워진 문장으로 확인한다
  assert.equal(GROUND_LINES.flat().length, 25);
  assertClean(copy, 'content.js');
  assert.ok(!('ZODIAC_DAILY_LINES' in content));
});

test('갑술일(2026-12-26): 불은 힘 받고, 물은 숨 고르고, 나무·흙·쇠는 균형', () => {
  assert.deepEqual(byFlow(TODAY), { rise: '丙丁', steady: '甲乙戊己庚辛', rest: '壬癸' });
  const w = getDayWeather(TODAY);
  assert.equal(w.title, '큰 나무와 마른 흙의 날');
  assert.equal(w.pillar.hanja, '甲戌');
  const sun = getDailyStemFlow(TODAY).byStem[2];
  assert.equal(sun.name, '태양');
  assert.equal(sun.relationLine, '마른 나무가 불씨를 키우는 날이라 존재감과 추진력이 살아나요.');
});

test('60일진 전체: 10기질이 빠짐없이 한 번씩, 세 그룹 모두 2~6개, 문구·조심할 점이 겹치지 않음', () => {
  for (let d = 0; d < 60; d++) {
    const board = getDailyStemFlow(day(d));
    const items = board.groups.flatMap((g) => g.items);
    assert.deepEqual(items.map((x) => x.stemIdx).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const g of board.groups) {
      assert.ok(g.items.length >= 2 && g.items.length <= 6, `${day(d)} ${g.flow}: ${g.items.length}개`);
      assert.equal(new Set(g.items.map((x) => x.caution.watch)).size, g.items.length);
    }
    assert.equal(new Set(items.map((x) => x.scene)).size, 10);
    assert.deepEqual(board, getDailyStemFlow(day(d)), '같은 날짜는 항상 같은 결과');
    assertClean(board.groups.map((g) => g.items.map(({ relationLine, groundLine, luckyReason }) => [relationLine, groundLine, luckyReason])), day(d));
    assert.ok(getScenePrims(board.todayPillar.stemIdx, board.todayPillar.branchIdx).every((p) => /^M/.test(p.d) && !/NaN|undefined/.test(p.d)));
  }
});

test('흐름 판정이 명리 생극 방향과 맞음: 인성이 겹치면 힘 받고, 관성이 겹치면 숨을 고른다', () => {
  for (let stem = 0; stem < 10; stem++) {
    for (let p = 0; p < 60; p++) {
      const { flow, skyGod, groundGod } = getStemFlow(stem, formatPillar(p));
      if (skyGod.groupIdx === 4 && groundGod.groupIdx === 4) assert.equal(flow, 'rise');
      if (skyGod.groupIdx === 3 && groundGod.groupIdx === 3) assert.equal(flow, 'rest');
    }
  }
});

test('행운 요소: 흐름에 맞는 오행에서 고르고, 숫자 끝자리는 그 오행의 하도수를 따른다', () => {
  const step = { rise: 1, steady: 2, rest: 4 };
  const els = ['목', '화', '토', '금', '수'];
  for (let p = 0; p < 60; p++) {
    const c = getPillarDailyCard(p, TODAY);
    const expected = els[(els.indexOf(c.stem.element) + step[c.flow]) % 5];
    assert.equal(c.luckyElement, expected);
    assert.ok(content.LUCKY_COLORS[expected].includes(c.color));
    assert.ok(content.LUCKY_ITEMS[expected].includes(c.item));
    assert.ok(c.numbers[0] < c.numbers[1] && c.numbers[0] >= 1 && c.numbers[1] <= 45);
    assert.ok(c.numbers.every((n) => content.ELEMENT_DIGITS[expected].includes(n % 10)));
  }
});

test('60일주 카드: 홈 흐름과 일치, 핵심 분야 1개, 흐름과 모순되는 분야 라벨 없음, 점수 필드 없음', () => {
  for (let d = 0; d < 60; d++) {
    const board = getDailyStemFlow(day(d));
    for (let p = 0; p < 60; p++) {
      const c = getPillarDailyCard(p, day(d));
      assert.equal(c.flow, board.byStem[p % 10].flow);
      assert.equal(c.domains.length, 4);
      const focus = c.domains.filter((x) => x.isFocus);
      assert.equal(focus.length, 1);
      if (c.flow === 'rise') assert.ok(focus[0].flow === 'rise' && c.domains.every((x) => x.flow !== 'rest'));
      if (c.flow === 'rest') assert.ok(focus[0].flow === 'rest' && c.domains.every((x) => x.flow !== 'rise'));
      assert.ok(c.domains.every((x) => ['상승', '안정', '주의'].includes(x.flowLabel) && !('score' in x)));
      assert.ok(!('score' in c) && !('rank' in c) && !('topPercent' in c));
    }
  }
});

test('한 줄 문구는 20일 동안 겹치지 않고, 공유 링크와 내 화면이 100% 일치', () => {
  for (const start of [0, 137, 300]) {
    for (let p = 0; p < 60; p += 7) {
      const seen = Array.from({ length: 20 }, (_, i) => getPillarDailyCard(p, day(start + i)).headline);
      assert.equal(new Set(seen).size, 20);
    }
  }
  const f = getPersonalFortune({ dateStr: '1995-07-14', name: '지민' }, TODAY);
  const url = new URL(buildSafeShareUrl({ pillarIdx: f.daily.pillarIdx, dateStr: TODAY, baseHref: 'https://lucky.example.com/a/?x=1#y' }));
  assert.equal(url.search, `?v=60&p=42&d=${TODAY}`);
  assert.deepEqual(getPillarDailyCard(url.searchParams.get('p'), url.searchParams.get('d')), f.daily);
});

test('둘의 합: 60×60 전체 대칭(키워드·문구·관계 라벨), 6개 키워드가 모두 나옴', () => {
  for (let a = 0; a < 12; a++) for (let b = 0; b < 12; b++) assert.deepEqual(getPairBranchCompat(a, b), getPairBranchCompat(b, a));
  const fields = ['keywordKey', 'keyword', 'headline', 'detail', 'togetherTip', 'relationLabel', 'elementNote', 'branchNote', 'todayNote'];
  const pick = (r) => fields.map((k) => r[k]);
  const run = (a, b) => getTodayCompatibility({ dateStrA: '1990-01-01', pillarIdxA: a, dateStrB: '1990-01-01', pillarIdxB: b, todayDateStr: TODAY });
  const keywords = new Set();
  for (let a = 0; a < 60; a++) {
    for (let b = a; b < 60; b++) {
      const ab = run(a, b);
      assert.deepEqual(pick(ab), pick(run(b, a)));
      assert.ok(pick(ab).every((v) => typeof v === 'string' && v));
      assert.ok(!('score' in ab));
      assertClean(pick(ab), `${a}×${b}`);
      keywords.add(ab.keyword);
    }
  }
  assert.equal(keywords.size, 6);
  assert.equal(run(0, 6).keyword, '불꽃 튀는 자극'); // 자오충
  assert.equal(run(0, 1).keyword, '찰떡 시너지'); // 자축합
});

test('공유 링크·텍스트 기본값에 생년월일과 이름 미포함, 이모지·점수 없음', () => {
  const fortune = getPersonalFortune({ dateStr: '1995-07-14', name: '홍길동' }, TODAY);
  const url = buildSafeShareUrl({ pillarIdx: fortune.daily.pillarIdx, dateStr: TODAY, baseHref: 'https://lucky.example.com/' });
  const compat = getTodayCompatibility({ dateStrA: '1995-07-14', nameA: '홍길동', dateStrB: '1994-03-02', nameB: '김영희', todayDateStr: TODAY });
  const board = getDailyStemFlow(TODAY);
  const texts = [url, buildMyShareText(fortune, url), buildCompatShareText(compat), buildBoardShareText(board, 'https://lucky.example.com/')];
  for (const t of texts) {
    assert.doesNotMatch(t, /1995|1994|07-14|홍길동|김영희/);
    assertClean(t, '공유 텍스트');
  }
  const optIn = buildMyShareText(fortune, url, { includeNickname: true });
  assert.ok(optIn.includes('홍길동') && !optIn.includes('1995'));
  assert.ok(buildCompatShareText(compat, { includeNickname: true }).includes('홍길동 × 김영희'));
  for (const s of TEN_STEM_NATURES) assert.ok(texts[3].includes(s.name));
});

test('줄바꿈: 마지막 줄을 버리지 않고, 균형 맞추기는 줄 수를 늘리지 않는다', () => {
  const ctx = { measureText: (s) => ({ width: String(s).length * 10 }) };
  assert.equal(wrapKoreanLines(ctx, '좋아하는 플레이리스트', 90, 2).join(' '), '좋아하는 플레이리스트');
  const long = '오늘은 문구를 길게 써도 마지막 줄이 한 글자로 잘리지 않고 깔끔하게 줄어들어야 합니다';
  const clipped = wrapKoreanLines(ctx, long, 120, 2);
  assert.equal(clipped.length, 2);
  assert.ok(clipped[1].length > 3 && clipped[1].endsWith('…'));
  const plain = wrapKoreanLines(ctx, long, 200, 9);
  const balanced = balanceKoreanLines(ctx, long, 200, 9);
  assert.equal(balanced.length, plain.length);
  assert.equal(balanced.join(' '), long);
  assert.deepEqual(wrapKoreanLines(ctx, '가나 한\u00a0명은 간다', 60, 9), ['가나', '한\u00a0명은', '간다']);
});

test('무작위 생년월일 1,000명 스트레스 테스트 (예외 0건, 조사·이름·행운 요소 정상)', () => {
  const seen = new Set();
  const cities = ['', 'seoul', 'busan', 'daegu', 'jeju', 'overseas'];
  for (let i = 0; i < 1000; i++) {
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${1950 + ((i * 37) % 75)}-${pad(((i * 7) % 12) + 1)}-${pad(((i * 13) % 28) + 1)}`;
    const timeStr = i % 3 === 0 ? '' : `${pad((i * 5) % 24)}:${pad((i * 11) % 60)}`;
    const f = getPersonalFortune(
      { dateStr, timeStr, name: i % 2 ? '지민' : '유나', birthCityId: cities[(i % 5) + 1], currentCityId: cities[i % 6] },
      day(i % 365)
    );
    seen.add(f.daily.pillarIdx);
    assert.ok(f.daily.headline && f.daily.caution.watch && f.daily.caution.fix && f.daily.branchLine);
    assert.equal(f.daily.domains.length, 4);
    assert.doesNotMatch(f.nameNote.summary, /‘유나’은|‘지민’는/);
    if (!timeStr) assert.ok(f.sinsalCards.every((s) => s.status !== 'absent'), '시각을 모르면 신살이 없다고 단정하지 않는다');
    const { saju, ...rest } = f;
    assertClean(JSON.stringify(rest, (k, v) => (k === 'score' || k === 'weight' ? undefined : v)), `${dateStr} ${timeStr}`);
    assert.ok(saju.dayPillar.idx === f.daily.pillarIdx);
  }
  assert.ok(seen.size >= 55, `60유형 분포 부족: ${seen.size}`);
});

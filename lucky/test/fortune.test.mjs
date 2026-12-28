import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDailyStemFlow,
  getDayWeather,
  getNextSpotlightDate,
  getPersonalFortune,
  getPillarDailyCard,
  getStemFlow,
  getTodayCompatibility,
  getTodayDaewunSpotlight,
} from '../src/fortune.js';
import {
  balanceKoreanLines,
  buildBoardShareText,
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  buildSpotlightShareText,
  wrapKoreanLines,
} from '../src/card.js';
import * as content from '../src/content.js';
import { TEN_STEM_NATURES, formatPillar, getPairBranchCompat, shiftDateStr } from '../src/saju.js';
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
  // {X} 자리가 있는 두 템플릿은 빼고 검사한다. 채워진 문장은 60일진 검사와 10년 대운 검사가 확인한다
  const { GROUND_LINES, DAEWUN_GROUND, ...copy } = content;
  assert.equal(GROUND_LINES.flat().length, 25);
  assert.equal(DAEWUN_GROUND.length, 5);
  assert.ok(DAEWUN_GROUND.every((s) => s.split('{X}').length === 2));
  assertClean(DAEWUN_GROUND.map((s) => s.replace('{X}', '언 흙')), 'DAEWUN_GROUND');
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

/* ---------- 오늘 대운이 든 사주 ---------- */

const D = '2026-12-28';

test('오늘 대운: 60일진 동안 10기질이 모두 4~7번 나오고, 항상 힘 받는 날(rise) 기질 가운데서 뽑힘', () => {
  const count = new Array(10).fill(0);
  for (let d = 0; d < 60; d++) {
    const dateStr = shiftDateStr(D, d);
    const s = getTodayDaewunSpotlight(dateStr);
    const rise = getDailyStemFlow(dateStr).groups[0];
    count[s.stem.stemIdx] += 1;
    assert.equal(rise.flow, 'rise');
    assert.ok(rise.items.some((x) => x.stemIdx === s.stem.stemIdx), dateStr);
    assert.equal(s.representative.pillar.stemIdx, s.stem.stemIdx, '대표 일주도 같은 기질이다');
    assert.ok(s.person && s.help && s.headline.endsWith('날'));
    assertClean([s.headline, s.story, s.help, s.person, s.hook], dateStr);
    assert.equal(getTodayDaewunSpotlight(shiftDateStr(dateStr, 60)).stem.stemIdx, s.stem.stemIdx, '60일마다 되풀이된다');
  }
  assert.ok(count.every((n) => n >= 4 && n <= 7), count.join(','));
});

test('오늘 대운: 2026-12-28(병자일)은 정원 흙, 대표 일주는 기축, 귀인 오는 날', () => {
  const s = getTodayDaewunSpotlight(D);
  assert.equal(s.todayPillar.name, '병자');
  assert.equal(s.stem.name, '정원 흙');
  assert.equal(s.representative.pillar.name, '기축');
  assert.equal(s.representative.branchRel.type, 'yukhap');
  assert.equal(s.hasGuiin, true);
  assert.equal(s.hook, '열 명 중 한 명이 정원 흙이에요. 혹시 나도?');
});

test('내 차례: 오늘을 빼고 60일 안에서 가장 가까운 날을 알려 줌', () => {
  for (const from of [D, '2027-02-03', '2028-02-28']) {
    for (let stem = 0; stem < 10; stem++) {
      const next = getNextSpotlightDate(stem, from);
      assert.ok(next.daysLeft >= 1 && next.daysLeft <= 60);
      assert.equal(next.dateStr, shiftDateStr(from, next.daysLeft));
      for (let d = 1; d <= next.daysLeft; d++) {
        assert.equal(getTodayDaewunSpotlight(shiftDateStr(from, d)).stem.stemIdx === stem, d === next.daysLeft);
      }
    }
  }
  assert.deepEqual(getNextSpotlightDate(5, D), { dateStr: '2027-01-08', daysLeft: 11 }, '오늘의 주인공도 다음 차례를 안내한다');

  const star = getPersonalFortune({ dateStr: '1990-03-05' }, D); // 기사일
  assert.deepEqual([star.isSpotlight, star.nextSpotlight.dateStr], [true, '2027-01-08']);
  const other = getPersonalFortune({ dateStr: '1976-05-12' }, D); // 갑자일
  assert.deepEqual([other.isSpotlight, other.nextSpotlight.dateStr], [false, '2027-01-04']);
});

/* ---------- 관심사와 10년 대운 ---------- */

test('관심사 풀이: 주제와 상황마다 문구가 다르고, 흐름은 분야별 흐름과 같음', () => {
  const titles = { rise: new Set(), steady: new Set(), rest: new Set() };
  let cells = 0;
  for (const topic of content.FOCUS_TOPICS) {
    const copies = content.FOCUS_COPY[topic.key];
    assert.deepEqual(Object.keys(copies).sort(), ['any', ...topic.situations.map((x) => x.key)].sort());
    for (const copy of Object.values(copies)) {
      cells += 1;
      for (const flow of ['rise', 'steady', 'rest']) {
        assert.ok(copy[flow].title && copy[flow].body && copy[flow].tips.length === 2);
        titles[flow].add(copy[flow].title);
      }
    }
    for (const dateStr of [D, '2026-12-30', '2027-01-03']) {
      const read = (focusSituation) => getPersonalFortune({ dateStr: '1976-05-12', focusTopic: topic.key, focusSituation }, dateStr);
      const seen = new Set();
      for (const key of ['', ...topic.situations.map((x) => x.key)]) {
        const { focusAdvice, daily } = read(key);
        assert.equal(focusAdvice.topic, topic.key);
        assert.equal(focusAdvice.situation, key);
        assert.equal(focusAdvice.flow, daily.domains.find((x) => x.key === topic.key).flow);
        assertClean(focusAdvice, `${topic.key}/${key}`);
        seen.add(`${focusAdvice.title}${focusAdvice.body}`);
      }
      assert.equal(seen.size, topic.situations.length + 1, `${topic.key}: 상황마다 다른 풀이`);
      assert.equal(read('없는 상황').focusAdvice.situation, '', '모르는 상황은 주제 풀이로 돌아간다');
    }
  }
  for (const set of Object.values(titles)) assert.equal(set.size, cells);
  assert.equal(getPersonalFortune({ dateStr: '1976-05-12' }, D).focusAdvice, null);
  assert.equal(getPersonalFortune({ dateStr: '1976-05-12', focusTopic: '없는 주제' }, D).focusAdvice, null);
});

test('공유 링크 불변: 성별·관심사·이름을 바꿔도 daily 는 같고, 링크로 연 카드와도 같음', () => {
  const base = { dateStr: '1976-05-12', timeStr: '14:30' };
  const { daily } = getPersonalFortune(base, D);
  const variants = [{ gender: 'M' }, { gender: 'F' }, { name: '김민수' }, ...content.FOCUS_TOPICS.flatMap((t) => t.situations.map((x) => ({ gender: 'M', focusTopic: t.key, focusSituation: x.key })))];
  for (const v of variants) assert.deepEqual(getPersonalFortune({ ...base, ...v }, D).daily, daily);
  const url = new URL(buildSafeShareUrl({ pillarIdx: daily.pillarIdx, dateStr: D, baseHref: 'https://lucky.example.com/' }));
  assert.deepEqual([...url.searchParams.keys()], ['v', 'p', 'd']);
  assert.deepEqual(getPillarDailyCard(url.searchParams.get('p'), url.searchParams.get('d')), daily);
});

test('개인 결과의 10년 대운: 성별이 있을 때만 나오고, 문장에 빈 자리표시가 남지 않음', () => {
  assert.equal(getPersonalFortune({ dateStr: '1976-05-12' }, D).daewun, null);
  for (let i = 0; i < 60; i++) {
    const { daewun } = getPersonalFortune({ dateStr: shiftDateStr('1976-05-12', i), gender: i % 2 ? 'M' : 'F' }, D);
    assertClean(daewun.periods.map((p) => [p.theme, p.metaphor, p.summary, p.tip]), `대운 ${i}`);
  }
});

test('오늘 대운 공유 텍스트: 주인공과 열 가지 기질을 모두 담고 링크는 한 번만 붙음', () => {
  const text = buildSpotlightShareText(getTodayDaewunSpotlight(D), getDailyStemFlow(D), 'https://lucky.example.com/');
  assertClean(text, '오늘 대운 공유 텍스트');
  for (const s of TEN_STEM_NATURES) assert.ok(text.includes(s.name));
  assert.equal(text.match(/https:/g).length, 1);
  assert.ok(text.includes('혹시 나도?'));
});

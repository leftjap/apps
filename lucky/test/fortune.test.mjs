import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  getDailyStemFlow,
  getDayWeather,
  getNatalReading,
  getNextSpotlightDate,
  getPersonalFortune,
  getPillarDailyCard,
  getPillarSelfCard,
  getStemFlow,
  getThemeLines,
  getTodayCompatibility,
  getTodayDaewunSpotlight,
} from '../src/fortune.js';
import {
  balanceKoreanLines,
  buildBoardShareText,
  buildCompatShareText,
  buildSafeShareUrl,
  buildSelfShareText,
  buildSpotlightShareText,
  buildTodayShareText,
  phraseLines,
  wrapKoreanLines,
} from '../src/card.js';
import * as content from '../src/content.js';
import * as readings from '../src/readings.js';
import { TEN_STEM_NATURES, analyzeChart, calculateSaju, formatPillar, getPairBranchCompat, shiftDateStr } from '../src/saju.js';
import { STEM_SYMBOLS, getScenePrims } from '../src/symbols.js';

const { PILLAR_PROFILES } = content;
const { TODAY_THEMES } = readings;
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

test('콘텐츠 완비: 60일주 캐릭터, 오늘의 주제 50개, 타고난 사주 풀이 칸이 모두 차 있음', () => {
  assert.equal(PILLAR_PROFILES.length, 60);
  assert.ok(PILLAR_PROFILES.every((p) => p.alias && p.analogy && p.trait));
  assert.equal(new Set(STEM_SYMBOLS).size, 10);
  assert.deepEqual(TODAY_THEMES.map((row) => row.length), new Array(10).fill(5));
  const themes = TODAY_THEMES.flat();
  assert.equal(new Set(themes.map((x) => x.t)).size, 50, '주제가 서로 다르다');
  for (const x of themes) {
    assert.ok(x.t.length <= 34, `한 줄 주제가 길다: ${x.t}`);
    assert.ok(x.w.length <= 120, `이유가 길다: ${x.t}`);
    assert.equal(x.l.length, 2);
    for (const line of [...x.l, x.m, x.k, x.b]) assert.ok(line && line.length <= 48, `한 줄이 비었거나 길다: ${x.t} / ${line}`);
  }
  const shape = (table, ...sizes) => {
    const [n, ...rest] = sizes;
    assert.equal(table.length, n);
    if (rest.length) for (const row of table) shape(row, ...rest);
    else assert.ok(table.every(Boolean));
  };
  shape(readings.STEM_SELF, 10, 2);
  shape(readings.STEM_KEYWORDS, 10, 2);
  shape(readings.BRANCH_KEYWORDS, 10);
  shape(readings.LOVE_NATAL, 5, 2);
  shape(readings.MONEY_WAY, 5);
  shape(readings.MONEY_HABIT, 3, 2);
  shape(readings.WORK_NATAL, 10);
  shape(readings.REST_NATAL, 5);
  shape(readings.DECADE_BODY, 5, 5);
  for (const topic of content.FOCUS_TOPICS) {
    assert.deepEqual(Object.keys(readings.SITUATION_TIPS[topic.key]), topic.situations.map((x) => x.key));
    for (const x of topic.situations) {
      assert.ok(readings.SITUATION_LEADS[x.key]);
      shape(readings.SITUATION_TIPS[topic.key][x.key], topic.key === 'money' ? 3 : 5);
    }
  }
  assertClean(content, 'content.js');
  assertClean(readings, 'readings.js');
});

test('주제와 판정이 1:1: 같은 주제는 언제나 같은 판정이고, 문구 옆에 적은 판정과도 같음', () => {
  const src = readFileSync(new URL('../src/readings.js', import.meta.url), 'utf8');
  const written = [...src.matchAll(/\/\* (좋은|무난|조심) \*\/ t: /g)].map((m) => m[1]);
  assert.equal(written.length, 50);
  const label = { rise: '좋은', steady: '무난', rest: '조심' };
  const seen = new Set();
  for (let stem = 0; stem < 10; stem++) {
    for (let p = 0; p < 60; p++) {
      const { flow, skyGod, groundGod } = getStemFlow(stem, formatPillar(p));
      const at = skyGod.idx * 5 + groundGod.groupIdx;
      seen.add(at);
      assert.equal(label[flow], written[at], TODAY_THEMES[skyGod.idx][groundGod.groupIdx].t);
    }
  }
  assert.equal(seen.size, 50, '쓰이지 않는 주제가 없다');
});

test('갑술일(2026-12-26): 불은 좋은 날, 물은 조심할 날, 나무·흙·쇠는 무난한 날', () => {
  assert.deepEqual(byFlow(TODAY), { rise: '丙丁', steady: '甲乙戊己庚辛', rest: '壬癸' });
  const w = getDayWeather(TODAY);
  assert.equal(w.title, '큰 나무와 마른 흙의 날');
  assert.equal(w.pillar.hanja, '甲戌');
  const sun = getDailyStemFlow(TODAY).byStem[2];
  assert.equal(sun.name, '태양');
  assert.equal(sun.flowLabel, '좋은 날');
  assert.equal(sun.theme, TODAY_THEMES[8][1]);
});

test('60일진 전체: 10기질이 빠짐없이 한 번씩, 세 그룹 모두 2~6개, 그날의 주제가 서로 겹치지 않음', () => {
  for (let d = 0; d < 60; d++) {
    const board = getDailyStemFlow(day(d));
    const items = board.groups.flatMap((g) => g.items);
    assert.deepEqual(items.map((x) => x.stemIdx).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    for (const g of board.groups) {
      assert.ok(g.items.length >= 2 && g.items.length <= 6, `${day(d)} ${g.flow}: ${g.items.length}개`);
    }
    assert.equal(new Set(items.map((x) => x.theme.t)).size, 10);
    assert.deepEqual(board, getDailyStemFlow(day(d)), '같은 날짜는 항상 같은 결과');
    assertClean(board.groups.map((g) => g.items.map(({ theme, whyLine, luckyReason }) => [theme, whyLine, luckyReason])), day(d));
    assert.ok(getScenePrims(board.todayPillar.stemIdx, board.todayPillar.branchIdx).every((p) => /^M/.test(p.d) && !/NaN|undefined/.test(p.d)));
  }
});

test('흐름 판정이 명리 생극 방향과 맞음: 인성이 겹치면 좋은 날, 관성이 겹치면 조심할 날', () => {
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

test('60일주 카드: 홈과 같은 판정과 주제를 쓰고, 점수 필드가 없으며, 같은 주제가 28일 안에 되풀이되지 않음', () => {
  for (let p = 0; p < 60; p += 7) {
    const last = new Map();
    for (let d = 0; d < 180; d++) {
      const c = getPillarDailyCard(p, day(d));
      const stem = getDailyStemFlow(day(d)).byStem[p % 10];
      assert.deepEqual([c.flow, c.headline, c.why], [stem.flow, stem.theme.t, stem.theme.w]);
      assert.ok(!('score' in c) && !('rank' in c) && !('topPercent' in c));
      if (last.has(c.headline)) assert.ok(d - last.get(c.headline) >= 28, `${c.headline}: ${d - last.get(c.headline)}일 만에 반복`);
      last.set(c.headline, d);
    }
  }
});

test('분야별 한 줄: 고른 관심사가 맨 앞, 연애 상황을 모르면 솔로와 커플을 모두 보여 줌', () => {
  const theme = TODAY_THEMES[0][0];
  assert.deepEqual(getThemeLines(theme).map((r) => r.label), ['솔로', '커플', '돈', '일', '컨디션']);
  assert.deepEqual(getThemeLines(theme, 'work', 'employee').map((r) => r.label), ['일', '솔로', '커플', '돈', '컨디션']);
  const solo = getThemeLines(theme, 'love', 'solo');
  assert.deepEqual([solo.length, solo[0].text], [4, theme.l[0]]);
  assert.equal(getThemeLines(theme, 'love', 'married')[0].text, theme.l[1]);
});

test('공유 링크로 연 카드가 내 화면과 같음: 날짜가 있으면 그날의 운세, 없으면 타고난 사주', () => {
  const f = getPersonalFortune({ dateStr: '1995-07-14', name: '지민' }, TODAY);
  const url = new URL(buildSafeShareUrl({ pillarIdx: f.daily.pillarIdx, dateStr: TODAY, baseHref: 'https://lucky.example.com/a/?x=1#y' }));
  assert.equal(url.search, `?v=60&p=42&d=${TODAY}`);
  assert.deepEqual(getPillarDailyCard(url.searchParams.get('p'), url.searchParams.get('d')), f.daily);
  const self = new URL(buildSafeShareUrl({ pillarIdx: f.natal.pillarIdx, baseHref: 'https://lucky.example.com/' }));
  assert.equal(self.search, '?v=60&p=42');
  const card = getPillarSelfCard(self.searchParams.get('p'));
  for (const key of Object.keys(card)) assert.deepEqual(card[key], f.natal[key]);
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
  const texts = [url, buildTodayShareText(fortune, url), buildCompatShareText(compat), buildBoardShareText(board, 'https://lucky.example.com/'), buildSelfShareText(fortune.natal, url)];
  for (const t of texts) {
    assert.doesNotMatch(t, /1995|1994|07-14|홍길동|김영희/);
    assertClean(t, '공유 텍스트');
  }
  const optIn = buildTodayShareText(fortune, url, { includeNickname: true });
  assert.ok(optIn.includes('홍길동') && !optIn.includes('1995'));
  assert.ok(buildSelfShareText(fortune.natal, url, { nickname: '홍길동' }).startsWith('홍길동의 타고난 사주'));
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
  assert.deepEqual(phraseLines(ctx, '아는 만큼 아끼고, 배운 만큼 버는 날', 120), ['아는 만큼 아끼고,', '배운 만큼 버는 날']);
  assert.equal(phraseLines(ctx, '짧은, 말', 120), null);
  assert.equal(phraseLines(ctx, '쉼표 없이 길게 이어지는 문장', 90), null);
});

test('무작위 생년월일 1,000명 스트레스 테스트 (예외 0건, 조사·이름·행운 요소 정상)', () => {
  const seen = new Set();
  const cities = ['', 'seoul', 'busan', 'daegu', 'jeju', 'overseas'];
  const focus = [{}, ...content.FOCUS_TOPICS.flatMap((t) => ['', ...t.situations.map((x) => x.key)].map((k) => ({ focusTopic: t.key, focusSituation: k })))];
  const bodies = new Map();
  for (let i = 0; i < 1000; i++) {
    const pad = (n) => String(n).padStart(2, '0');
    const dateStr = `${1950 + ((i * 37) % 75)}-${pad(((i * 7) % 12) + 1)}-${pad(((i * 13) % 28) + 1)}`;
    const timeStr = i % 3 === 0 ? '' : `${pad((i * 5) % 24)}:${pad((i * 11) % 60)}`;
    const f = getPersonalFortune(
      { dateStr, timeStr, gender: ['M', 'F', ''][i % 3], name: i % 2 ? '지민' : '유나', birthCityId: cities[(i % 5) + 1], currentCityId: cities[i % 6], ...focus[i % focus.length] },
      day(i % 365)
    );
    seen.add(f.daily.pillarIdx);
    const { focusTopic = '', focusSituation = '' } = focus[i % focus.length];
    assert.equal(f.natal.areas.length, 4);
    assert.ok(f.natal.self && f.natal.keywords.length === 3 && new Set(f.natal.keywords).size === 3);
    assert.ok(f.natal.areas.every((a) => a.title && a.body && Boolean(a.tip) === (a.isFocus && Boolean(focusSituation)) && Boolean(a.tip) === Boolean(a.tipLead)));
    if (focusTopic) assert.ok(f.natal.areas[0].key === focusTopic && f.lines[0].key === focusTopic);
    for (const a of f.natal.areas) bodies.set(a.body, (bodies.get(a.body) || 0) + 1);
    assert.doesNotMatch(f.nameNote.summary, /‘유나’은|‘지민’는/);
    assert.ok(f.sinsalCards.every((s) => f.saju.sinsal[s.key] === 'present' && s.text), '신살은 있을 때만 보여 준다');
    assert.doesNotMatch(JSON.stringify(f.natal), /비견|겁재|식신|상관[^없]|편재|정재|편관|정관|편인|정인|신약|신강/, '풀이에 명리 용어를 쓰지 않는다');
    const { saju, ...rest } = f;
    assertClean(JSON.stringify(rest, (k, v) => (k === 'score' || k === 'weight' ? undefined : v)), `${dateStr} ${timeStr}`);
    assert.ok(saju.dayPillar.idx === f.daily.pillarIdx);
  }
  assert.ok(seen.size >= 55, `60유형 분포 부족: ${seen.size}`);
  // 연애 10, 일 10, 지쳤을 때 5가지와 돈 스물 몇 가지가(나올 수 없는 짝이 있다) 고르게 쓰이고 한 문단에 몰리지 않는다
  assert.ok(bodies.size >= 45, `풀이 종류 부족: ${bodies.size}`);
  assert.ok(Math.max(...bodies.values()) <= 300, '한 문단이 셋 중 한 명 넘게 나온다');
});

/* ---------- 오늘 대운이 든 사주 ---------- */

const D = '2026-12-28';

test('사주 분석: 지장간까지 나눈 비율의 합이 1 이고, 1990-05-15 13:10 은 힘을 채워야 하는 사주', () => {
  const saju = calculateSaju({ dateStr: '1990-05-15', timeStr: '13:10' });
  const a = analyzeChart(saju);
  assert.ok(Math.abs(a.share.reduce((x, y) => x + y, 0) - 1) < 1e-9);
  assert.deepEqual([a.isStrong, a.topGroup, a.monthGod.name, a.dayGod.name], [false, 3, '편관', '편인']);
  assert.equal(getNatalReading(saju).self, readings.STEM_SELF[6][0]);
  let strong = 0;
  for (let i = 0; i < 600; i++) strong += Number(analyzeChart(calculateSaju({ dateStr: shiftDateStr('1980-01-01', i * 23), timeStr: `${String(i % 24).padStart(2, '0')}:30` })).isStrong);
  assert.ok(strong > 120 && strong < 360, `한쪽으로 몰림: ${strong}/600`);
});

test('오늘 대운: 60일진 동안 10기질이 모두 4~8번 나오고, 항상 좋은 날(rise) 기질 가운데서 뽑힘', () => {
  const count = new Array(10).fill(0);
  for (let d = 0; d < 60; d++) {
    const dateStr = shiftDateStr(D, d);
    const s = getTodayDaewunSpotlight(dateStr);
    const rise = getDailyStemFlow(dateStr).groups[0];
    count[s.stem.stemIdx] += 1;
    assert.equal(rise.flow, 'rise');
    assert.ok(rise.items.some((x) => x.stemIdx === s.stem.stemIdx), dateStr);
    assert.equal(s.representative.pillar.stemIdx, s.stem.stemIdx, '대표 일주도 같은 기질이다');
    assert.ok(s.person && s.headline === s.stem.theme.t && s.story.startsWith(s.stem.theme.w));
    assertClean([s.headline, s.story, s.person, s.hook], dateStr);
    assert.equal(getTodayDaewunSpotlight(shiftDateStr(dateStr, 60)).stem.stemIdx, s.stem.stemIdx, '60일마다 되풀이된다');
  }
  assert.ok(count.every((n) => n >= 4 && n <= 8), count.join(','));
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
  assert.deepEqual(getNextSpotlightDate(5, D), { dateStr: '2027-01-07', daysLeft: 10 }, '오늘의 주인공도 다음 차례를 안내한다');

  const star = getPersonalFortune({ dateStr: '1990-03-05' }, D); // 기사일
  assert.deepEqual([star.isSpotlight, star.nextSpotlight.dateStr], [true, '2027-01-07']);
  const other = getPersonalFortune({ dateStr: '1976-05-12' }, D); // 갑자일
  assert.deepEqual([other.isSpotlight, other.nextSpotlight.dateStr], [false, '2027-01-04']);
});

/* ---------- 관심사와 10년 대운 ---------- */

test('관심사: 상황마다 맞춤 문장이 다르고, 모르는 값은 무시함', () => {
  for (const topic of content.FOCUS_TOPICS) {
    const read = (focusSituation) => getPersonalFortune({ dateStr: '1976-05-12', focusTopic: topic.key, focusSituation }, D).natal.areas[0];
    assert.equal(new Set(topic.situations.map((x) => read(x.key).tip)).size, topic.situations.length);
    assert.ok(topic.situations.every((x) => read(x.key).key === topic.key));
    assert.equal(read('없는 상황').tip, '');
  }
  assert.ok(getPersonalFortune({ dateStr: '1976-05-12', focusTopic: '없는 주제' }, D).natal.areas.every((a) => !a.isFocus));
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
    assertClean(daewun.periods.map((p) => [p.theme, p.body, p.pace]), `대운 ${i}`);
  }
});

test('오늘 대운 공유 텍스트: 주인공과 열 가지 기질을 모두 담고 링크는 한 번만 붙음', () => {
  const text = buildSpotlightShareText(getTodayDaewunSpotlight(D), getDailyStemFlow(D), 'https://lucky.example.com/');
  assertClean(text, '오늘 대운 공유 텍스트');
  for (const s of TEN_STEM_NATURES) assert.ok(text.includes(s.name));
  assert.equal(text.match(/https:/g).length, 1);
  assert.ok(text.includes('혹시 나도?'));
});

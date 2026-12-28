import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BRANCH_ELEMENT_IDX,
  BRANCH_MAIN_STEM,
  ELEMENTS,
  STEM_ELEMENT_IDX,
  TEN_STEM_NATURES,
  TWELVE_BRANCH_NATURES,
  analyzeHangulName,
  calculateDaewun,
  calculateSaju,
  checkSamjae,
  getLichunJdUtc,
  getLunarLeapMonth,
  getLunarMonthDays,
  getShijinSlots,
  josa,
  jdUtcToKst,
  lunarToSolar,
  parseFlexibleBirthInput,
  parseFlexibleTimeInput,
  shiftDateStr,
  withTopicParticle,
} from '../src/saju.js';

test('2026-12-26 KASI 만세력 검증: 병오년 경자월 갑술일', () => {
  const res = calculateSaju({ dateStr: '2026-12-26' });
  assert.equal(res.yearPillar.name, '병오');
  assert.equal(res.monthPillar.name, '경자');
  assert.equal(res.dayPillar.name, '갑술');
  assert.equal(res.hourPillar, null);
  assert.equal(res.zodiacAnimal, '말');
});

test('2027년 입춘 천문 시각 검증 (KASI 2027-02-04 10:46 KST 오차 10분 이내)', () => {
  const jd = getLichunJdUtc(2027);
  const kst = jdUtcToKst(jd);
  assert.equal(kst.year, 2027);
  assert.equal(kst.month, 2);
  assert.equal(kst.day, 4);
  const actualMin = kst.hour * 60 + kst.minute;
  const kasiMin = 10 * 60 + 46;
  assert.ok(Math.abs(actualMin - kasiMin) <= 10, `입춘 오차 초과: ${kst.hour}:${kst.minute} vs 10:46`);
});

test('1월 1일 · 소한 전후 · 입춘 전후 연주·월주 및 안내 문구 검증', () => {
  const jan1 = calculateSaju({ dateStr: '2027-01-01', timeStr: '12:00' });
  assert.equal(jan1.yearPillar.name, '병오');
  assert.equal(jan1.monthPillar.name, '경자');
  assert.ok(jan1.correctionNotes.some((n) => n.includes('입춘')));

  const afterSohan = calculateSaju({ dateStr: '2027-01-10', timeStr: '12:00' });
  assert.equal(afterSohan.yearPillar.name, '병오');
  assert.equal(afterSohan.monthPillar.name, '신축');

  const beforeLichun = calculateSaju({ dateStr: '2027-02-04', timeStr: '09:00', birthCityId: 'seoul' });
  const afterLichun = calculateSaju({ dateStr: '2027-02-04', timeStr: '12:00', birthCityId: 'seoul' });
  assert.equal(beforeLichun.yearPillar.name, '병오');
  assert.equal(beforeLichun.monthPillar.name, '신축');
  assert.equal(afterLichun.yearPillar.name, '정미');
  assert.equal(afterLichun.monthPillar.name, '임인');

  const lichunNoTime = calculateSaju({ dateStr: '2027-02-04' });
  assert.ok(lichunNoTime.correctionNotes.some((n) => n.includes('입춘 당일')));
});

test('야자시(21:30 -> 23:30 -> 익일 00:30) 시주 연속성 검증', () => {
  // 해외 출생(경도 보정 0) 기준으로 1995-07-14(병오일) 순수 시각 테스트
  const h2130 = calculateSaju({ dateStr: '1995-07-14', timeStr: '21:30', birthCityId: 'overseas' });
  const h2330 = calculateSaju({ dateStr: '1995-07-14', timeStr: '23:30', birthCityId: 'overseas' });
  const next0030 = calculateSaju({ dateStr: '1995-07-15', timeStr: '00:30', birthCityId: 'overseas' });

  assert.equal(h2130.dayPillar.name, '병오');
  assert.equal(h2330.dayPillar.name, '병오');
  assert.equal(next0030.dayPillar.name, '정미');
  assert.equal(h2130.hourPillar.name, '기해');
  assert.equal(h2330.hourPillar.name, '경자');
  assert.equal(next0030.hourPillar.name, '경자');
  assert.equal((h2130.hourPillar.idx + 1) % 60, h2330.hourPillar.idx);
});

test('서울 00:20 vs 00:45 진태양시(-32분) 자정 경계 일주 전환 검증', () => {
  // 1995-07-14 00:20 서울 -> 전날 23:48 태양시 (을사일, 야자시 무자)
  const early = calculateSaju({ dateStr: '1995-07-14', timeStr: '00:20', birthCityId: 'seoul' });
  // 1995-07-14 00:45 서울 -> 당일 00:13 태양시 (병오일, 조자시 무자)
  const after = calculateSaju({ dateStr: '1995-07-14', timeStr: '00:45', birthCityId: 'seoul' });

  assert.equal(early.dayPillar.name, '을사');
  assert.equal(after.dayPillar.name, '병오');
  assert.equal(early.hourPillar.name, '무자');
  assert.equal(after.hourPillar.name, '무자');
});

test('1988 서머타임 시작·종료 경계 및 1908·1954·1961 동경 127.5도 표준시 검증', () => {
  const inDst = calculateSaju({ dateStr: '1988-06-15', timeStr: '13:20', birthCityId: 'seoul' });
  assert.equal(inDst.hourPillar.branch, '오');
  assert.ok(inDst.correctionNotes.some((n) => n.includes('서머타임')));

  const beforeDst = calculateSaju({ dateStr: '1988-05-08', timeStr: '01:59', birthCityId: 'seoul' });
  assert.ok(!beforeDst.correctionNotes.some((n) => n.includes('서머타임')));

  const afterDst = calculateSaju({ dateStr: '1988-10-09', timeStr: '03:00', birthCityId: 'seoul' });
  assert.ok(!afterDst.correctionNotes.some((n) => n.includes('서머타임')));

  const std1958 = calculateSaju({ dateStr: '1958-04-10', timeStr: '12:00', birthCityId: 'seoul' });
  assert.ok(std1958.correctionNotes.some((n) => n.includes('-2분')));

  const std1910 = calculateSaju({ dateStr: '1910-06-10', timeStr: '12:00', birthCityId: 'seoul' });
  assert.ok(std1910.correctionNotes.some((n) => n.includes('-2분')));

  const std1961After = calculateSaju({ dateStr: '1961-08-10', timeStr: '12:00', birthCityId: 'seoul' });
  assert.ok(std1961After.correctionNotes.some((n) => n.includes('-32분')));
});

test('신살: 시간 모름 미발견은 unknown_time, 화개살은 자기 기둥만으로 자동 해당 금지', () => {
  // 2026-12-26: 병오(오) 경자(자) 갑술(술) -> 년지 오 기준 화개=술이 일지에 있어 present, 도화/역마 unknown_time
  const res = calculateSaju({ dateStr: '2026-12-26' });
  assert.equal(res.sinsal.dohwa, 'unknown_time');
  assert.equal(res.sinsal.yeokma, 'unknown_time');
  assert.equal(res.sinsal.hwagae, 'present');

  // 용띠(진)라도 다른 기둥에 진이 없으면 자기 기둥만으로 화개살 자동 해당되지 않음
  // 2000-06-14 12:00: 경진(진) 임오(오) 계묘(묘) 무오(오) -> 진 기준 화개=진(다른 기둥 없음), 묘 기준 화개=미(없음)
  const dragon = calculateSaju({ dateStr: '2000-06-14', timeStr: '12:00', birthCityId: 'overseas' });
  assert.equal(dragon.dayPillar.name, '계묘');
  assert.equal(dragon.sinsal.hwagae, 'absent');
});

test('삼재 계산 정확도 (2026 병오년 · 2027 정미년)', () => {
  assert.deepEqual(checkSamjae(11, '2026-12-26'), { active: true, phase: '눌삼재', targetYear: 2026 });
  assert.deepEqual(checkSamjae(3, '2027-02-07'), { active: true, phase: '날삼재', targetYear: 2027 });
  assert.equal(checkSamjae(0, '2026-12-26').active, false);
});

test('한글 이름 소리오행(NFD 정규화, 상생 vs 동일 오행 구분) 및 조사 은/는 검증', () => {
  const ko = analyzeHangulName('김민수', ['토']);
  assert.equal(ko.standard, '훈민정음 해례본 소리 기준');
  assert.deepEqual(ko.elements, ['목', '토', '금']);
  assert.deepEqual(ko.matchedNeeds, ['토']);

  // NFD 분해 한글도 정상 인식
  const nfd = analyzeHangulName('김민수'.normalize('NFD'), ['토']);
  assert.deepEqual(nfd.elements, ['목', '토', '금']);

  // 같은 오행 반복은 sangsaeng이 아니라 same
  const sameEl = analyzeHangulName('이아현', []);
  assert.equal(sameEl.flowType, 'same');

  // 영문 이름은 null
  assert.equal(analyzeHangulName('Alex', ['수']), null);

  // 한국어 조사 은/는
  assert.equal(withTopicParticle('지민'), '지민은');
  assert.equal(withTopicParticle('유나'), '유나는');
});

test('10일간·12지지 자연물 데이터: 오행 배속이 천간·지지 표와 일치하고 조사가 정확함', () => {
  assert.equal(TEN_STEM_NATURES.length, 10);
  assert.equal(new Set(TEN_STEM_NATURES.map((x) => x.name)).size, 10);
  TEN_STEM_NATURES.forEach((x, i) => assert.equal(x.element, ELEMENTS[STEM_ELEMENT_IDX[i]]));
  assert.equal(new Set(TWELVE_BRANCH_NATURES).size, 12);
  // 지지 본기의 오행은 그 지지의 오행과 같아야 한다
  BRANCH_MAIN_STEM.forEach((stem, b) => assert.equal(STEM_ELEMENT_IDX[stem], BRANCH_ELEMENT_IDX[b]));
  assert.equal(josa('큰 나무', '과', '와'), '큰 나무와');
  assert.equal(josa('마른 흙', '이', '가'), '마른 흙이');
});

/* ---------- 한국 음력 ---------- */

const TODAY = '2026-12-28';
const solarOf = (...lunar) => (lunarToSolar(...lunar) || {}).dateStr;
const parseBirth = (raw, options = {}) => parseFlexibleBirthInput(raw, { todayStr: TODAY, ...options });
const LUNAR = { calendar: 'lunar' };
const LUNAR_LEAP = { calendar: 'lunar', isLeap: true };

test('KASI 음력: 설날·추석·윤달 첫날이 실제 달력과 같음 (한국과 중국 날짜가 다른 해 포함)', () => {
  assert.equal(solarOf(1997, 1, 1), '1997-02-08'); // 중국은 2월 7일
  assert.equal(solarOf(2027, 1, 1), '2027-02-07'); // 중국은 2월 6일
  assert.equal(solarOf(1988, 1, 1), '1988-02-18'); // 중국은 2월 17일
  assert.equal(solarOf(2000, 1, 1), '2000-02-05');
  assert.equal(solarOf(2024, 1, 1), '2024-02-10');
  assert.equal(solarOf(2025, 1, 1), '2025-01-29');
  assert.equal(solarOf(2026, 1, 1), '2026-02-17');
  assert.equal(solarOf(2025, 8, 15), '2025-10-06');
  assert.equal(solarOf(1976, 5, 12), '1976-06-09');

  assert.deepEqual([1976, 2012, 2017, 2020, 2023, 2025].map(getLunarLeapMonth), [8, 3, 5, 4, 2, 6]);
  assert.equal(solarOf(1976, 8, 1), '1976-08-25');
  assert.equal(solarOf(1976, 8, 1, true), '1976-09-24');
  assert.equal(solarOf(2012, 3, 1, true), '2012-04-21');
  assert.equal(solarOf(2017, 5, 1, true), '2017-06-24');
});

test('KASI 음력: 1900~2050년 모든 달이 하루도 비거나 겹치지 않고 이어짐', () => {
  let expected = '1900-01-31';
  for (let y = 1900; y <= 2050; y++) {
    const leap = getLunarLeapMonth(y);
    for (let m = 1; m <= 12; m++) {
      for (const isLeap of m === leap ? [false, true] : [false]) {
        const days = getLunarMonthDays(y, m, isLeap);
        assert.ok(days === 29 || days === 30);
        assert.equal(solarOf(y, m, 1, isLeap), expected, `${y}-${m}${isLeap ? ' 윤' : ''}`);
        expected = shiftDateStr(expected, days);
      }
    }
  }
  assert.equal(expected, '2051-02-11'); // 2051년 설날
});

test('KASI 음력: 없는 30일, 없는 윤달, 표 밖의 해는 null 이고 입력칸에는 이유를 알려 줌', () => {
  assert.equal(lunarToSolar(1976, 7, 1, true), null);
  assert.equal(lunarToSolar(1976, 8, 30, true), null);
  assert.equal(lunarToSolar(1976, 8, 31), null);
  assert.equal(lunarToSolar(2051, 1, 1), null);
  assert.equal(lunarToSolar(1899, 12, 1), null);

  const noLeap = parseBirth('19760712', LUNAR_LEAP);
  assert.equal(noLeap.status, 'invalid');
  assert.equal(noLeap.message, '1976년에는 윤7월이 없어요.');
  const noDay30 = parseBirth('19760830', LUNAR_LEAP);
  assert.equal(noDay30.status, 'invalid');
  assert.equal(noDay30.message, '음력 1976년 윤8월은 29일까지예요.');
});

/* ---------- 숫자 입력 ---------- */

test('생년월일 숫자 입력: 8자리, 6자리, 구분자, 전각 숫자를 모두 같은 날로 읽음', () => {
  for (const raw of ['19760512', '760512', '1976. 5. 12.', '1976-5-12', '1976/05/12', '1976년 5월 12일', ' 76.5.12 ', '\uff11\uff19\uff17\uff16\uff10\uff15\uff11\uff12']) {
    const r = parseBirth(raw);
    assert.deepEqual([r.status, r.solarDateStr, r.age, r.lunar, r.message], ['ok', '1976-05-12', 50, null, ''], raw);
  }
  assert.equal(parseBirth('260101').solarDateStr, '2026-01-01');
  assert.equal(parseBirth('270101').solarDateStr, '1927-01-01');
  assert.equal(parseBirth('19761229').age, 49, '생일이 지나지 않았으면 한 살 적다');
});

test('생년월일 숫자 입력: 치는 중에는 오류가 아니라 incomplete, 없는 날짜는 invalid', () => {
  assert.equal(parseBirth('').status, 'empty');
  for (const raw of ['1', '1976', '197605', '1976051', '1976.5']) assert.equal(parseBirth(raw).status, 'incomplete', raw);
  // 197605 는 입력을 마쳤어도 여섯 자리 날짜(19년 76월)로는 읽을 수 없다
  assert.equal(parseBirth('197605', { allowAmbiguousSixDigit: true }).status, 'incomplete');
  // 200115 는 8자리를 치는 중일 수 있어, 입력을 마쳤을 때만 2020년 1월 15일로 읽는다
  assert.equal(parseBirth('200115').status, 'incomplete');
  assert.equal(parseBirth('200115', { allowAmbiguousSixDigit: true }).solarDateStr, '2020-01-15');

  for (const raw of ['19761312', '19760230', '19760500', '18991231', '20261229', '20270101', '197605123', 'abc', '1976-05-12T00']) {
    const r = parseBirth(raw);
    assert.equal(r.status, 'invalid', raw);
    assert.ok(r.message && !r.solarDateStr, raw);
  }
});

test('생년월일 숫자 입력: 음력은 양력으로 바꾸고, 그 달에 윤달이 있을 때만 윤달을 물음', () => {
  const plain = parseBirth('19760512', LUNAR);
  assert.equal(plain.solarDateStr, '1976-06-09');
  assert.equal(plain.hasLeapMonthForInput, false);
  assert.deepEqual(plain.lunar, { year: 1976, month: 5, day: 12, isLeap: false });

  const regular = parseBirth('19760812', LUNAR);
  const leap = parseBirth('19760812', LUNAR_LEAP);
  assert.ok(regular.hasLeapMonthForInput && leap.hasLeapMonthForInput);
  assert.equal(regular.solarDateStr, '1976-09-05');
  assert.equal(leap.solarDateStr, '1976-10-05');
  assert.equal(parseBirth('19760812').hasLeapMonthForInput, false, '양력이면 묻지 않는다');
});

test('태어난 시각 숫자 입력', () => {
  const read = (raw) => (parseFlexibleTimeInput(raw) || {}).timeStr;
  assert.deepEqual(['1430', '14:30', '930', '0905', '14시 30분', '0000', '2359'].map(read), ['14:30', '14:30', '09:30', '09:05', '14:30', '00:00', '23:59']);
  for (const raw of ['', '9', '14', '2400', '1260', '14:60', '14305', 'abc', null]) assert.equal(parseFlexibleTimeInput(raw), null, String(raw));
});

/* ---------- 12시진 ---------- */

const rangesOf = (dateStr, city) => Object.fromEntries(getShijinSlots(dateStr, city).map((s) => [s.key, s.rangeText]));

test('12시진 버튼: 자시를 자정 전후로 나누고, 도시·서머타임·옛 표준시를 벽시계 시각에 반영', () => {
  const slots = getShijinSlots('1976-05-12', 'seoul');
  assert.equal(slots.length, 13);
  assert.equal(new Set(slots.map((s) => s.key)).size, 13);
  assert.deepEqual([slots[0].label, slots[12].label], ['자정 후 자시', '자정 전 자시']);

  const seoul = rangesOf('1976-05-12', 'seoul');
  assert.deepEqual([seoul['0'], seoul['6'], seoul['0n']], ['00:00~01:31', '11:32~13:31', '23:32~23:59']);
  assert.equal(rangesOf('1976-05-12', 'busan')['6'], '11:24~13:23');
  assert.equal(rangesOf('1976-05-12', 'overseas')['6'], '11:00~12:59');

  // 1988년 서머타임: 한 시간 늦고, 자정 전 자시는 다음 날 시계로 넘어간다
  const dst = rangesOf('1988-06-15', 'seoul');
  assert.deepEqual([dst['0'], dst['6'], dst['0n']], ['00:32~02:31', '12:32~14:31', '다음 날 00:32~01:31']);

  // 1954~61년 표준시(동경 127.5도): 서울 보정이 32분이 아니라 2분
  assert.equal(rangesOf('1958-04-10', 'seoul')['6'], '11:02~13:01');
  // 같은 시기의 서머타임까지 겹친 날
  assert.equal(rangesOf('1958-06-10', 'seoul')['6'], '12:02~14:01');
  assert.deepEqual(getShijinSlots('없는 날짜'), []);
});

test('12시진 버튼: 고른 시진을 다시 보정하지 않으며, 같은 시간대의 시계 시각과 네 기둥이 같음', () => {
  const clock = calculateSaju({ dateStr: '1976-05-12', timeStr: '13:10' });
  assert.equal(clock.hourPillar.branch, '오', '시계 13:10 은 서울 해 위치로 12:38 이다');
  assert.equal(clock.solarTimeStr, '12:38');
  const picked = calculateSaju({ dateStr: '1976-05-12', hourBranchIdx: 7 });
  assert.equal(picked.hourPillar.branch, '미');
  assert.deepEqual(picked.correctionNotes, []);
  assert.deepEqual([picked.input.timeStr, picked.solarTimeStr, picked.dstApplied, picked.dayShiftedBySolarTime], ['', '', false, false]);

  const names = (s) => [s.yearPillar, s.monthPillar, s.dayPillar, s.hourPillar].map((p) => p.name).join(' ');
  for (const [dateStr, birthCityId] of [['1976-05-12', 'seoul'], ['1988-06-15', 'seoul'], ['1958-06-10', 'busan'], ['1995-07-14', 'jeju']]) {
    for (const slot of getShijinSlots(dateStr, birthCityId)) {
      const [h, m] = slot.endStr.split(':').map(Number);
      const timeStr = slot.endStr;
      assert.ok(h < 24 && m < 60);
      const bySlot = calculateSaju({ dateStr, birthCityId, hourBranchIdx: slot.hourBranchIdx, isNightZi: slot.isNightZi });
      const byClock = calculateSaju({ dateStr: slot.isNextDay ? shiftDateStr(dateStr, 1) : dateStr, birthCityId, timeStr });
      assert.equal(names(bySlot), names(byClock), `${dateStr} ${birthCityId} ${slot.label}`);
    }
  }
});

/* ---------- 10년 대운 ---------- */

const daewunOf = (dateStr, gender, timeStr = '12:00') => calculateDaewun(calculateSaju({ dateStr, timeStr }), gender, TODAY);
const pillarNames = (d) => d.periods.map((p) => p.pillar.name).join(' ');

test('10년 대운: 1976-05-12 남성은 순행해 지금 무술, 여성은 역행해 지금 무자', () => {
  const m = daewunOf('1976-05-12', 'M');
  assert.equal(m.forward, true);
  assert.equal(m.startAge, 8);
  assert.equal(pillarNames(m), '갑오 을미 병신 정유 무술 기해 경자 신축');
  assert.deepEqual([m.phase, m.current.pillar.name, m.current.startYear, m.current.endYear], ['current', '무술', 2023, 2033]);
  assert.equal(m.next.pillar.name, '기해');

  const f = daewunOf('1976-05-12', 'F');
  assert.equal(f.forward, false);
  assert.equal(f.startAge, 2);
  assert.equal(pillarNames(f), '임진 신묘 경인 기축 무자 정해 병술 을유');
  assert.deepEqual([f.current.pillar.name, f.current.startYear], ['무자', 2017]);

  assert.equal(daewunOf('1976-05-12', ''), null, '성별을 모르면 계산하지 않는다');
});

test('10년 대운: 입춘 전후로 태어난 해의 음양이 바뀌면 방향도 바뀜', () => {
  const before = daewunOf('1984-02-04', 'M'); // 계해년(음) 을축월
  const after = daewunOf('1984-02-05', 'M'); // 갑자년(양) 병인월
  assert.deepEqual([before.forward, before.periods[0].pillar.name], [false, '갑자']);
  assert.deepEqual([after.forward, after.periods[0].pillar.name], [true, '정묘']);
  assert.deepEqual([daewunOf('1984-02-04', 'F').forward, daewunOf('1984-02-05', 'F').forward], [true, false]);
  assert.equal(daewunOf('1984-02-04', 'F').startAge, 1, '절입 직전이라도 1세보다 빠르지 않다');
});

test('10년 대운: 1월 초와 12월 말 출생은 앞뒤 해의 절기까지 찾아감', () => {
  const january = daewunOf('1976-01-02', 'M'); // 을묘년(음) 남성 역행: 1975년 12월 대설까지
  assert.equal(january.forward, false);
  assert.ok(Math.abs(january.daysDiff - 25.4) < 0.1, `${january.daysDiff}`);
  assert.equal(january.startAge, 8);
  const december = daewunOf('1976-12-31', 'M'); // 병진년(양) 남성 순행: 1977년 1월 소한까지
  assert.equal(december.forward, true);
  assert.ok(Math.abs(december.daysDiff - 5.3) < 0.1, `${december.daysDiff}`);
  assert.equal(december.startAge, 2);
});

test('10년 대운: 구간이 10년씩 빈틈없이 이어지고, 시작 전과 끝난 뒤도 구분함', () => {
  for (const gender of ['M', 'F']) {
    for (let i = 0; i < 200; i++) {
      const d = daewunOf(shiftDateStr('1940-01-03', i * 151), gender);
      assert.ok(d.startAge >= 1 && d.startAge <= 10);
      assert.equal(d.periods.length, 8);
      d.periods.forEach((p, n) => {
        assert.equal(p.endYear - p.startYear, 10);
        if (n) assert.equal(p.startYear, d.periods[n - 1].endYear);
        assert.ok(p.theme.endsWith('10년') && p.metaphor.endsWith('10년') && p.tip);
        assert.doesNotMatch(p.summary, /\{X|undefined/);
      });
      assert.ok(d.periods.filter((p) => p.isCurrent).length <= 1);
    }
  }
  const baby = daewunOf('2026-05-20', 'M');
  assert.deepEqual([baby.phase, baby.current, baby.next], ['before', null, baby.periods[0]]);
  const elder = daewunOf('1930-05-12', 'M');
  assert.deepEqual([elder.phase, elder.current, elder.next], ['after', null, null]);
});

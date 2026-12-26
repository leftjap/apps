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
  calculateSaju,
  checkSamjae,
  getLichunJdUtc,
  josa,
  jdUtcToKst,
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

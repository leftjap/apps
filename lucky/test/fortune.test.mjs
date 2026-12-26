import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getDailyPillarRanking,
  getDailyZodiacRanking,
  getPersonalFortune,
  getPillarDailyCard,
  getTodayCompatibility,
} from '../src/fortune.js';
import {
  buildCompatShareText,
  buildMyShareText,
  buildSafeShareUrl,
  buildSnsRankingText,
  wrapKoreanLines,
} from '../src/card.js';
import { PILLAR_PROFILES } from '../src/content.js';
import { getPairBranchCompat } from '../src/saju.js';

test('60갑자 캐릭터 프로필 60종 완비', () => {
  assert.equal(PILLAR_PROFILES.length, 60);
  for (const p of PILLAR_PROFILES) {
    assert.ok(p.alias && p.analogy && p.trait);
  }
});

test('오늘의 12띠 순위: 1~12위 중복 없음, 한 줄 문구 12개 전부 상이, 12일 고정 패턴 완화', () => {
  const r1 = getDailyZodiacRanking('2026-12-26');
  const r2 = getDailyZodiacRanking('2026-12-26');
  assert.equal(r1.list.length, 12);
  assert.deepEqual(r1.list.map((x) => x.rank), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  assert.equal(new Set(r1.list.map((x) => x.branchIdx)).size, 12);
  assert.deepEqual(r1.list.map((x) => x.branchIdx), r2.list.map((x) => x.branchIdx));
  assert.equal(new Set(r1.list.map((x) => x.oneLiner)).size, 12);

  for (const item of r1.list.slice(0, 11)) {
    assert.ok(!item.oneLiner.includes('꼴찌'));
    assert.ok(item.shortLine.length <= 22, `SNS shortLine 과다 길이: ${item.shortLine}`);
  }

  // 60일 동안 꼴찌가 항상 충(branch+6)만 나오지 않는지 확인
  let nonChungLastCount = 0;
  for (let d = 0; d < 60; d++) {
    const dt = new Date(Date.UTC(2026, 0, 1 + d));
    const ds = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    const r = getDailyZodiacRanking(ds);
    if ((r.todayPillar.branchIdx + 6) % 12 !== r.last.branchIdx) nonChungLastCount += 1;
  }
  assert.ok(nonChungLastCount >= 10, `12띠 꼴찌가 충에 지나치게 고정됨: 비충 ${nonChungLastCount}/60`);

  const snsText = buildSnsRankingText(r1);
  assert.ok(snsText.includes('2026-12-26'));
  assert.ok(snsText.includes(r1.first.animal));
  assert.ok(snsText.includes(r1.last.animal));
});

test('오늘의 60일주 순위, 핵심 분야 최고점 보장, 공유 링크·내 화면 팩폭 100% 일치', () => {
  const r60 = getDailyPillarRanking('2026-12-26');
  assert.equal(r60.list.length, 60);
  assert.equal(new Set(r60.list.map((x) => x.rank)).size, 60);

  const f = getPersonalFortune({ dateStr: '1995-07-14', name: '지민' }, '2026-12-26');
  const sharedCard = getPillarDailyCard(f.daily.pillarIdx, '2026-12-26');
  assert.equal(f.daily.headline, sharedCard.headline);
  assert.equal(f.daily.rank, sharedCard.rank);

  // 모든 60유형에서 핵심 분야가 4개 분야 중 최고점인지 검증
  for (let p = 0; p < 60; p++) {
    const c = getPillarDailyCard(p, '2026-12-26');
    const focus = c.domains.find((d) => d.isFocus);
    const maxScore = Math.max(...c.domains.map((d) => d.score));
    assert.equal(focus.score, maxScore, `pillar ${p}: focus score ${focus.score} < max ${maxScore}`);
  }
});

test('오늘 둘의 합: 60x60 전체 조합 대칭성 및 지지쌍 라벨 일관성 검증', () => {
  const branchLabelMap = new Map();
  for (let a = 0; a < 12; a++) {
    for (let b = 0; b < 12; b++) {
      const r1 = getPairBranchCompat(a, b);
      const r2 = getPairBranchCompat(b, a);
      assert.deepEqual(r1, r2);
      const key = a <= b ? `${a}-${b}` : `${b}-${a}`;
      if (branchLabelMap.has(key)) assert.equal(branchLabelMap.get(key), r1.label);
      else branchLabelMap.set(key, r1.label);
      assert.ok(!r1.label.includes('날'), `궁합 라벨에 부자연스러운 '날' 포함: ${r1.label}`);
    }
  }

  const ab = getTodayCompatibility({
    dateStrA: '1993-04-12',
    nameA: '민수',
    dateStrB: '1995-11-28',
    nameB: '지연',
    todayDateStr: '2026-12-26',
  });
  const ba = getTodayCompatibility({
    dateStrA: '1995-11-28',
    nameA: '지연',
    dateStrB: '1993-04-12',
    nameB: '민수',
    todayDateStr: '2026-12-26',
  });
  assert.equal(ab.score, ba.score);
  assert.equal(ab.tier, ba.tier);
  assert.equal(ab.headline, ba.headline);
  assert.equal(ab.relationLabel, ba.relationLabel);
});

test('공유 링크·텍스트 기본값에 생년월일과 실명(이름) 모두 미포함', () => {
  const fortune = getPersonalFortune({ dateStr: '1995-07-14', name: '홍길동' }, '2026-12-26');
  const url = buildSafeShareUrl({
    mode: 'pillar',
    pillarIdx: fortune.daily.pillarIdx,
    dateStr: '2026-12-26',
    baseHref: 'https://lucky.example.com/',
  });
  assert.ok(!url.includes('1995'));
  assert.ok(!url.includes('홍길동'));

  const textDefault = buildMyShareText(fortune, url);
  assert.ok(!textDefault.includes('1995-07-14'));
  assert.ok(!textDefault.includes('홍길동'), '기본 공유 텍스트에 이름이 포함되면 안 됨');

  const textOptIn = buildMyShareText(fortune, url, { includeNickname: true });
  assert.ok(textOptIn.includes('홍길동'));
  assert.ok(!textOptIn.includes('1995'));

  const compat = getTodayCompatibility({
    dateStrA: '1995-07-14',
    nameA: '홍길동',
    dateStrB: '1994-03-02',
    nameB: '김영희',
    todayDateStr: '2026-12-26',
  });
  const compatText = buildCompatShareText(compat);
  assert.ok(!compatText.includes('홍길동'));
  assert.ok(!compatText.includes('김영희'));
  assert.ok(!compatText.includes('1995'));
  assert.ok(!compatText.includes('1994'));
});

test('wrapKoreanLines가 마지막 줄 텍스트를 버리지 않고 maxLines 초과 시에만 말줄임 처리', () => {
  // 가짜 ctx: 글자당 폭 10px
  const mockCtx = { measureText: (s) => ({ width: String(s).length * 10 }) };

  const fits2 = wrapKoreanLines(mockCtx, '좋아하는 플레이리스트', 90, 2);
  assert.equal(fits2.length, 2);
  assert.equal(fits2.join(' '), '좋아하는 플레이리스트');

  const clipped2 = wrapKoreanLines(mockCtx, '오늘은 문구를 길게 써도 마지막 줄이 한 글자로 잘리지 않고 깔끔하게 줄어들어야 합니다', 120, 2);
  assert.equal(clipped2.length, 2);
  assert.ok(clipped2[1].length > 3, `마지막 줄이 과도하게 잘림: ${clipped2[1]}`);
  assert.ok(clipped2[1].endsWith('…'));
  assert.ok(mockCtx.measureText(clipped2[1]).width <= 120);
});

test('무작위 생년월일 1,000명 스트레스 테스트 (예외 0건, 행운·조심·이름 조사 정상)', () => {
  const seenPillars = new Set();
  for (let i = 0; i < 1000; i++) {
    const year = 1950 + ((i * 37) % 75);
    const month = ((i * 7) % 12) + 1;
    const day = ((i * 13) % 28) + 1;
    const dateStr = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const timeStr = i % 3 === 0 ? '' : `${String((i * 5) % 24).padStart(2, '0')}:${String((i * 11) % 60).padStart(2, '0')}`;
    const f = getPersonalFortune(
      { dateStr, timeStr, name: i % 2 === 0 ? '유나' : '지민', birthCityId: i % 2 === 0 ? 'seoul' : 'busan' },
      '2026-12-26'
    );
    seenPillars.add(f.daily.pillarIdx);
    assert.ok(f.daily.rank >= 1 && f.daily.rank <= 60);
    assert.ok(f.daily.caution.watch && f.daily.caution.fix);
    assert.equal(f.daily.numbers.length, 2);
    assert.notEqual(f.daily.numbers[0], f.daily.numbers[1]);
    assert.equal(f.daily.domains.length, 4);
    assert.ok(!f.nameNote.summary.includes("'유나'은"));
    assert.ok(!f.nameNote.summary.includes("'지민'는"));
  }
  assert.ok(seenPillars.size >= 55, `60유형 분포 부족: ${seenPillars.size}`);
});

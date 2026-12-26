// 결정적(deterministic) 매일 12띠 순위 · 60일주 순위 · 개인 오늘 운세 · 오늘 둘의 합(궁합) 엔진
// 실시간 AI API 호출 0원: 같은 생일·같은 날짜면 어느 기기·공유 링크에서든 100% 동일한 결과가 계산됩니다.

import {
  BRANCHES,
  BRANCH_ELEMENT_IDX,
  ELEMENT_LABELS,
  STEM_ELEMENT_IDX,
  ZODIAC_ANIMALS,
  ZODIAC_EMOJI,
  calculateSaju,
  checkSamjae,
  formatPillar,
  getBranchRelation,
  getDayPillarIdx,
  getPairBranchCompat,
  getTenGod,
  hasJongseong,
  mod,
  parseDateStr,
  toJdn,
} from './saju.js';
import {
  CAUTION_PAIRS,
  COMPAT_TEMPLATES,
  DAILY_QUOTES,
  DOMAIN_COPY,
  LUCKY_ACTIONS,
  LUCKY_COLORS,
  LUCKY_ITEMS,
  PILLAR_PROFILES,
  SINSAL_COPY,
  ZODIAC_DAILY_LINES,
} from './content.js';

export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function getTodayPillar(dateStr) {
  const parsed = parseDateStr(dateStr);
  if (!parsed) throw new Error(`Invalid dateStr: ${dateStr}`);
  const idx = getDayPillarIdx(parsed.year, parsed.month, parsed.day);
  return formatPillar(idx);
}

function rankToTone(rank, total) {
  const ratio = rank / total;
  if (ratio <= 0.34) return 'good';
  if (ratio <= 0.68) return 'neutral';
  return 'caution';
}

function getLuckyExtras(seedKey, tone) {
  const h = hashStr(seedKey);
  const color = LUCKY_COLORS[h % LUCKY_COLORS.length];
  const item = LUCKY_ITEMS[(h >>> 5) % LUCKY_ITEMS.length];
  const action = LUCKY_ACTIONS[(h >>> 10) % LUCKY_ACTIONS.length];
  const n1 = (h % 45) + 1;
  let n2 = ((h >>> 16) % 45) + 1;
  if (n2 === n1) n2 = (n2 % 45) + 1;
  const numbers = [n1, n2].sort((a, b) => a - b);

  const cautionPool = CAUTION_PAIRS[tone] || CAUTION_PAIRS.neutral;
  const caution = cautionPool[(h >>> 8) % cautionPool.length];

  return {
    color,
    item,
    doAction: action.do,
    dontAction: action.dont,
    numbers,
    caution,
  };
}

// 1. 오늘의 12띠 순위 (1위~12위, 날짜 고정)
// 지지 관계 + 오늘 천간 오행 공명 + 날짜별 변동폭을 함께 반영해 12일 고정 패턴을 깨면서도 공정성 유지
export function getDailyZodiacRanking(dateStr) {
  const todayPillar = getTodayPillar(dateStr);
  const todayStemEl = STEM_ELEMENT_IDX[todayPillar.stemIdx];
  const items = [];

  for (let branchIdx = 0; branchIdx < 12; branchIdx++) {
    const rel = getBranchRelation(branchIdx, todayPillar.branchIdx);
    const zodiacEl = BRANCH_ELEMENT_IDX[branchIdx];
    const elDiff = mod(todayStemEl - zodiacEl, 5);
    // 천간 오행이 띠 오행을 생하면 +7, 같으면 +4, 설기 +2, 재성 +5, 극하면 -5
    const stemBonus = [4, 2, 5, -5, 7][elDiff];
    const dailySwing = ((hashStr(`zswing:${dateStr}:${branchIdx}`) % 2000) / 1000) * 14; // 0..28 변동
    const rawScore = 58 + rel.score * 0.9 + stemBonus + dailySwing;
    items.push({
      branchIdx,
      animal: ZODIAC_ANIMALS[branchIdx],
      emoji: ZODIAC_EMOJI[branchIdx],
      branch: BRANCHES[branchIdx],
      relation: rel,
      rawScore,
    });
  }

  items.sort((a, b) => b.rawScore - a.rawScore);

  const usedInTone = { good: new Set(), neutral: new Set(), caution: new Set() };

  const ranked = items.map((item, idx) => {
    const rank = idx + 1;
    const tone = rankToTone(rank, 12);
    const seedKey = `zodiac:${dateStr}:${item.branchIdx}`;
    const extras = getLuckyExtras(seedKey, tone);
    const h = hashStr(seedKey);

    let lineObj;
    if (rank === 12) {
      const lastPool = ZODIAC_DAILY_LINES.lastPlace;
      lineObj = lastPool[(h + item.branchIdx) % lastPool.length];
    } else {
      const linePool = ZODIAC_DAILY_LINES[tone];
      const start = (h + idx * 3) % linePool.length;
      let chosenIdx = start;
      for (let off = 0; off < linePool.length; off++) {
        const cand = (start + off) % linePool.length;
        if (!usedInTone[tone].has(cand)) {
          chosenIdx = cand;
          break;
        }
      }
      usedInTone[tone].add(chosenIdx);
      lineObj = linePool[chosenIdx];
    }
    const displayScore = Math.max(42, Math.min(98, Math.round(97 - idx * 4.5)));

    return {
      ...item,
      rank,
      tone,
      score: displayScore,
      oneLiner: lineObj.full,
      shortLine: lineObj.short,
      ...extras,
    };
  });

  return {
    dateStr,
    todayPillar,
    list: ranked,
    first: ranked[0],
    last: ranked[ranked.length - 1],
  };
}

const TEN_GOD_BASE_SCORE = [6, 2, 11, 4, 12, 13, -6, 9, 5, 10];
const TEN_GOD_FOCUS_DOMAIN = ['condition', 'money', 'work', 'love', 'money', 'money', 'work', 'work', 'condition', 'love'];

// 2. 오늘의 60갑자(일주) 순위 (1위~60위, 날짜 고정)
export function getDailyPillarRanking(dateStr) {
  const todayPillar = getTodayPillar(dateStr);
  const rows = [];

  for (let pillarIdx = 0; pillarIdx < 60; pillarIdx++) {
    const p = formatPillar(pillarIdx);
    const tenGod = getTenGod(p.stemIdx, todayPillar.stemIdx);
    const branchRel = getBranchRelation(p.branchIdx, todayPillar.branchIdx);
    const tie = (hashStr(`p60:${dateStr}:${pillarIdx}`) % 1000) / 1000;
    const rawScore = 62 + TEN_GOD_BASE_SCORE[tenGod.idx] * 1.1 + branchRel.score * 1.2 + tie * 5;
    rows.push({
      pillarIdx,
      pillar: p,
      tenGod,
      branchRel,
      rawScore,
    });
  }

  rows.sort((a, b) => b.rawScore - a.rawScore);

  const byPillarIdx = new Array(60);
  const list = rows.map((row, idx) => {
    const rank = idx + 1;
    const tone = rankToTone(rank, 60);
    const score = Math.max(40, Math.min(99, Math.round(99 - idx * 0.96)));
    const entry = {
      ...row,
      rank,
      topPercent: Math.max(1, Math.round((rank / 60) * 100)),
      tone,
      score,
      focusDomain: TEN_GOD_FOCUS_DOMAIN[row.tenGod.idx],
    };
    byPillarIdx[row.pillarIdx] = entry;
    return entry;
  });

  return { dateStr, todayPillar, list, byPillarIdx };
}

// 3. 특정 60갑자 유형의 오늘 카드
// 결정적 순환((jdn + 유형 오프셋) % pool.length)을 사용해 스토리지 없이도 20일 비반복 + 모든 기기·공유 링크 100% 일치 보장
export function getPillarDailyCard(pillarIdx, dateStr) {
  const pIdx = mod(Number(pillarIdx) || 0, 60);
  const parsed = parseDateStr(dateStr);
  if (!parsed) throw new Error(`Invalid dateStr: ${dateStr}`);
  const jdn = toJdn(parsed.year, parsed.month, parsed.day);

  const ranking60 = getDailyPillarRanking(dateStr);
  const entry = ranking60.byPillarIdx[pIdx];
  const profile = PILLAR_PROFILES[pIdx];
  const seedKey = `pcard:${dateStr}:${pIdx}`;
  const extras = getLuckyExtras(seedKey, entry.tone);

  const quotePool = DAILY_QUOTES[entry.tone];
  const pillarOffset = hashStr(`qoff:${entry.tone}:${pIdx}`) % quotePool.length;
  const pickedIdx = mod(jdn + pillarOffset, quotePool.length);
  const quoteId = `${entry.tone}:${pickedIdx}`;
  const headline = quotePool[pickedIdx];

  // 4개 분야별 오늘의 운세 (핵심 분야가 항상 최고점이 되도록 보장)
  const rawDomains = ['love', 'money', 'work', 'condition'].map((domainKey, dIdx) => {
    const pool = DOMAIN_COPY[domainKey][entry.tone];
    const h = hashStr(`dom:${dateStr}:${pIdx}:${domainKey}`);
    const copy = pool[(h + dIdx) % pool.length];
    const baseScore = Math.max(38, Math.min(94, entry.score + ((h % 9) - 4)));
    return {
      key: domainKey,
      isFocus: entry.focusDomain === domainKey,
      score: baseScore,
      title: copy.title,
      body: copy.body,
      tip: copy.tip,
    };
  });

  const nonFocusMax = Math.max(...rawDomains.filter((d) => !d.isFocus).map((d) => d.score));
  const domains = rawDomains.map((d) =>
    d.isFocus ? { ...d, score: Math.min(99, Math.max(d.score + 4, nonFocusMax + 2)) } : d
  );

  return {
    dateStr,
    todayPillar: ranking60.todayPillar,
    pillarIdx: pIdx,
    pillar: entry.pillar,
    profile,
    rank: entry.rank,
    topPercent: entry.topPercent,
    score: entry.score,
    tone: entry.tone,
    tenGod: entry.tenGod,
    branchRel: entry.branchRel,
    focusDomain: entry.focusDomain,
    quoteId,
    headline,
    ...extras,
    domains,
  };
}

// 4. 개인 맞춤 전체 오늘의 운세
export function getPersonalFortune(profileInput, dateStr) {
  const saju = calculateSaju(profileInput);
  const daily = getPillarDailyCard(saju.dayPillar.idx, dateStr);
  const zodiacRanking = getDailyZodiacRanking(dateStr);
  const myZodiacRank = zodiacRanking.list.find((z) => z.branchIdx === saju.zodiacIdx);
  const samjae = checkSamjae(saju.zodiacIdx, dateStr);

  let sameZodiacNote = '';
  if (daily.rank <= 18 && myZodiacRank.rank >= 7) {
    sameZodiacNote = `${saju.zodiacAnimal}띠 전체는 ${myZodiacRank.rank}위지만, 태어난 날 기운 덕분에 개인 순위는 상위권(${daily.rank}위)으로 치고 올라왔어요.`;
  } else if (daily.rank >= 43 && myZodiacRank.rank <= 5) {
    sameZodiacNote = `${saju.zodiacAnimal}띠 전체는 ${myZodiacRank.rank}위로 좋은 편이지만, 내 일주 기준으론 속도를 조금 줄여야 하는 날(${daily.rank}위)이에요.`;
  } else {
    sameZodiacNote = `${saju.zodiacAnimal}띠(${myZodiacRank.rank}위) 안에서도 태어난 날의 ${daily.pillar.stemElement} 기운이 더해져 60유형 중 ${daily.rank}위예요.`;
  }

  const sinsalCards = [
    { key: 'dohwa', name: '도화살', status: saju.sinsal.dohwa, ...SINSAL_COPY.dohwa[saju.sinsal.dohwa] },
    { key: 'yeokma', name: '역마살', status: saju.sinsal.yeokma, ...SINSAL_COPY.yeokma[saju.sinsal.yeokma] },
    { key: 'hwagae', name: '화개살', status: saju.sinsal.hwagae, ...SINSAL_COPY.hwagae[saju.sinsal.hwagae] },
  ];

  let cityNote = null;
  if (saju.input.currentCity) {
    const c = saju.input.currentCity;
    if (saju.input.birthCity && saju.input.birthCity.id !== c.id && c.id !== 'overseas') {
      cityNote = `${saju.input.birthCity.name}에서 출발해 지금 ${c.name}(${c.vibe})에서 지내는 중이라면, 주변 속도에 휘말리지 말고 내 페이스를 먼저 챙겨 보세요.`;
    } else {
      cityNote = `지금 지내는 ${c.name}의 ${c.vibe} 속에서, ${daily.doAction} 쪽이 특히 잘 맞아요.`;
    }
  }

  let nameNote = null;
  if (saju.nameSound) {
    const ns = saju.nameSound;
    const elemSeq = ns.elements.map((e) => ELEMENT_LABELS[e]).join(' → ');
    const nameWithParticle = `'${ns.name}'${hasJongseong(ns.name) ? '은' : '는'}`;
    if (ns.matchedNeeds.length > 0) {
      const filled = ns.matchedNeeds.map((e) => ELEMENT_LABELS[e]).join(', ');
      nameNote = {
        ...ns,
        summary: `'${ns.name}'의 소리 흐름(${elemSeq})이 사주에 적은 ${filled} 기운을 자연스럽게 채워 주는 편이에요.`,
      };
    } else if (ns.flowType === 'sangsaeng' || ns.flowType === 'smooth') {
      nameNote = {
        ...ns,
        summary: `'${ns.name}'의 소리 흐름(${elemSeq})이 서로 부드럽게 이어지는 상생 흐름이라 부를수록 안정감이 쌓여요.`,
      };
    } else if (ns.flowType === 'same') {
      nameNote = {
        ...ns,
        summary: `'${ns.name}'의 소리 흐름(${elemSeq})은 같은 기운이 거듭 울리는 구조라 인상이 또렷하고 단단해요.`,
      };
    } else {
      nameNote = {
        ...ns,
        summary: `${nameWithParticle} ${ns.vowelBalance}이 또렷한 이름(${elemSeq})이에요. 사주의 ${ELEMENT_LABELS[saju.strongestElement]} 기질에 개성을 더해 줍니다.`,
      };
    }
  }

  return {
    saju,
    daily,
    myZodiacRank,
    sameZodiacNote,
    samjae,
    sinsalCards,
    cityNote,
    nameNote,
  };
}

// 5. 오늘 둘의 합 (친구·연인·최애 비교 — 완전 대칭, 시간 보정된 일주 전달 가능)
export function getTodayCompatibility({
  dateStrA,
  pillarIdxA = null,
  nameA = '나',
  dateStrB,
  pillarIdxB = null,
  nameB = '상대',
  todayDateStr,
}) {
  const pA = parseDateStr(dateStrA);
  const pB = parseDateStr(dateStrB);
  if (!pA || !pB) throw new Error('두 사람의 생년월일을 모두 올바르게 입력해 주세요.');

  const dayIdxA = Number.isInteger(pillarIdxA) ? mod(pillarIdxA, 60) : getDayPillarIdx(pA.year, pA.month, pA.day);
  const dayIdxB = Number.isInteger(pillarIdxB) ? mod(pillarIdxB, 60) : getDayPillarIdx(pB.year, pB.month, pB.day);
  const pillarA = formatPillar(dayIdxA);
  const pillarB = formatPillar(dayIdxB);
  const todayPillar = getTodayPillar(todayDateStr);

  const [lowIdx, highIdx] = dayIdxA <= dayIdxB ? [dayIdxA, dayIdxB] : [dayIdxB, dayIdxA];
  const pLow = formatPillar(lowIdx);
  const pHigh = formatPillar(highIdx);

  // 완전 대칭 지지 관계 (순서·번호 무관하게 지지쌍마다 항상 동일한 라벨·점수)
  const pairBranchRel = getPairBranchCompat(pLow.branchIdx, pHigh.branchIdx);
  const elLow = STEM_ELEMENT_IDX[pLow.stemIdx];
  const elHigh = STEM_ELEMENT_IDX[pHigh.stemIdx];
  const elDiff = mod(elHigh - elLow, 5);
  let stemCompat = 5;
  if (elDiff === 0) stemCompat = 9;
  else if (elDiff === 1 || elDiff === 4) stemCompat = 14;
  else stemCompat = 1;

  const todayRelSum =
    getBranchRelation(pLow.branchIdx, todayPillar.branchIdx).score +
    getBranchRelation(pHigh.branchIdx, todayPillar.branchIdx).score;

  const symSeed = hashStr(`compat:${todayDateStr}:${lowIdx}:${highIdx}`);
  const jitter = (symSeed % 9) - 4;
  const score = Math.max(
    45,
    Math.min(99, Math.round(64 + pairBranchRel.score * 0.9 + stemCompat + todayRelSum * 0.35 + jitter))
  );

  const tier = score >= 82 ? 'high' : score >= 66 ? 'mid' : 'spicy';
  const pool = COMPAT_TEMPLATES[tier];
  const tpl = pool[symSeed % pool.length];

  return {
    todayDateStr,
    todayPillar,
    personA: { name: (nameA || '나').trim(), pillar: pillarA, profile: PILLAR_PROFILES[dayIdxA] },
    personB: { name: (nameB || '상대').trim(), pillar: pillarB, profile: PILLAR_PROFILES[dayIdxB] },
    score,
    tier,
    badge: tpl.badge,
    headline: tpl.headline,
    detail: tpl.detail,
    togetherTip: tpl.togetherTip,
    relationLabel: pairBranchRel.label,
  };
}

// 결정적(deterministic) 오늘 운세 엔진: 10일간 기질 흐름 · 오늘 대운이 든 사주 · 60일주 오늘 카드 · 개인 운세 · 오늘 둘의 합
// 실시간 AI 호출이 없고, 같은 생일·같은 날짜면 어느 기기와 공유 링크에서든 같은 결과가 나온다.
// 내부 가중치(weight)는 흐름 3단계를 나누는 데만 쓰고 화면에는 숫자로 보여 주지 않는다.

import {
  BRANCH_ELEMENT_IDX,
  BRANCH_MAIN_STEM,
  ELEMENTS,
  ELEMENT_LABELS,
  STEMS,
  STEMS_HANJA,
  STEM_ELEMENT_IDX,
  TEN_STEM_NATURES,
  TWELVE_BRANCH_NATURES,
  calculateDaewun,
  calculateSaju,
  checkSamjae,
  formatPillar,
  getBranchRelation,
  getDayPillarIdx,
  getPairBranchCompat,
  getTenGod,
  josa,
  mod,
  parseDateStr,
  shiftDateStr,
  toJdn,
} from './saju.js';
import {
  BRANCH_RELATION_COPY,
  CAUTION_PAIRS,
  COMPAT_BRANCH_NOTES,
  COMPAT_KEYWORDS,
  COMPAT_TODAY_NOTES,
  DAILY_QUOTES,
  DOMAIN_COPY,
  ELEMENT_DIGITS,
  ELEMENT_PAIR_NOTES,
  FLOW_META,
  FOCUS_COPY,
  FOCUS_TOPICS,
  GROUND_LINES,
  GROUND_WEATHER,
  LUCKY_ACTIONS,
  LUCKY_COLORS,
  LUCKY_ITEMS,
  LUCKY_REASON,
  PILLAR_PROFILES,
  SINSAL_COPY,
  SKY_WEATHER,
  SPOTLIGHT_HELPS,
  SPOTLIGHT_LEADS,
  SPOTLIGHT_STORIES,
  STEM_EFFECTS,
  STEM_PEOPLE,
  STEM_PROFILES,
  STEM_SCENES,
} from './content.js';

export function hashStr(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  // 끝부분이 비슷한 입력도 고르게 흩어지도록 한 번 더 섞는다
  h ^= h >>> 15;
  h = Math.imul(h, 2246822507);
  h ^= h >>> 13;
  return h >>> 0;
}

function requireDate(dateStr) {
  const parsed = parseDateStr(dateStr);
  if (!parsed) throw new Error(`Invalid dateStr: ${dateStr}`);
  return parsed;
}

export function getTodayPillar(dateStr) {
  const p = requireDate(dateStr);
  return formatPillar(getDayPillarIdx(p.year, p.month, p.day));
}

// 오늘 일진을 자연 언어로 번역: '큰 나무와 마른 흙의 날'
export function getDayWeather(dateStr) {
  const pillar = getTodayPillar(dateStr);
  const sky = TEN_STEM_NATURES[pillar.stemIdx].name;
  const ground = TWELVE_BRANCH_NATURES[pillar.branchIdx];
  const skyWithParticle = josa(sky, '과', '와');
  return {
    pillar,
    sky,
    ground,
    titleLines: [skyWithParticle, `${ground}의 날`],
    title: `${skyWithParticle} ${ground}의 날`,
    groundDescription: GROUND_WEATHER[pillar.branchIdx],
    description: `${SKY_WEATHER[pillar.stemIdx]} ${GROUND_WEATHER[pillar.branchIdx]}`,
  };
}

// 십신별 가중치 [비견, 겁재, 식신, 상관, 편재, 정재, 편관, 정관, 편인, 정인]
// 인성(나를 채움) > 비겁(내 편) > 식상·재성(내가 쓰고 거둠) > 관성(나를 누름) 순서를 지키면서,
// 60일진 어느 날에도 세 그룹이 2~6개로 나뉘도록 맞춘 값이다 (test/fortune.test.mjs 가 60일진을 모두 검사).
const SKY_WEIGHT = [5, 4, 1, -1, -1, -1, -4, -1, 6, 6];
const GROUND_WEIGHT = [4, 2, 3, 0, 0, 1, -8, -5, 4, 5];
const RISE_MIN = 6;
const REST_MAX = -1;

export function getStemFlow(stemIdx, todayPillar) {
  const skyGod = getTenGod(stemIdx, todayPillar.stemIdx);
  const groundGod = getTenGod(stemIdx, BRANCH_MAIN_STEM[todayPillar.branchIdx]);
  const weight = SKY_WEIGHT[skyGod.idx] + GROUND_WEIGHT[groundGod.idx];
  const flow = weight >= RISE_MIN ? 'rise' : weight <= REST_MAX ? 'rest' : 'steady';
  return { flow, weight, skyGod, groundGod };
}

function getGroundLine(stemIdx, branchIdx) {
  const x = TWELVE_BRANCH_NATURES[branchIdx];
  return GROUND_LINES[STEM_ELEMENT_IDX[stemIdx]][BRANCH_ELEMENT_IDX[branchIdx]]
    .replace('{X이}', josa(x, '이', '가'))
    .replace('{X은}', josa(x, '은', '는'))
    .replace('{X을}', josa(x, '을', '를'))
    .replace('{X}', x);
}

// 행운 요소: 힘 받는 날은 식상, 균형 잡힌 날은 재성, 숨 고를 날은 인성에 해당하는 오행에서 고른다
const LUCKY_ELEMENT_STEP = { rise: 1, steady: 2, rest: 4 };

function getLuckyExtras(seedKey, stemIdx, flow, cautionIdx = null) {
  const h = hashStr(seedKey);
  const h2 = hashStr(`${seedKey}:b`);
  const element = ELEMENTS[mod(STEM_ELEMENT_IDX[stemIdx] + LUCKY_ELEMENT_STEP[flow], 5)];
  const digits = ELEMENT_DIGITS[element];
  const numberPool = [];
  for (let n = 1; n <= 45; n++) if (digits.includes(n % 10)) numberPool.push(n);
  const first = h % numberPool.length;
  const second = (first + 1 + (h2 % (numberPool.length - 1))) % numberPool.length;
  const colors = LUCKY_COLORS[element];
  const items = LUCKY_ITEMS[element];
  const action = LUCKY_ACTIONS[(h2 >>> 8) % LUCKY_ACTIONS.length];
  const cautions = CAUTION_PAIRS[flow];
  return {
    luckyElement: element,
    luckyReason: `${LUCKY_REASON[flow]} ${ELEMENT_LABELS[element].split('(')[0]} 기운`,
    color: colors[(h >>> 6) % colors.length],
    item: items[(h >>> 12) % items.length],
    numbers: [numberPool[first], numberPool[second]].sort((a, b) => a - b),
    doAction: action.do,
    dontAction: action.dont,
    caution: cautions[cautionIdx === null ? (h2 >>> 16) % cautions.length : cautionIdx % cautions.length],
  };
}

// 1. 오늘의 10기질 흐름 (생일을 넣지 않아도 보이는 홈 화면의 본문)
export function getDailyStemFlow(dateStr) {
  const p = requireDate(dateStr);
  const jdn = toJdn(p.year, p.month, p.day);
  const weather = getDayWeather(dateStr);
  const todayPillar = weather.pillar;

  const all = TEN_STEM_NATURES.map((nature, stemIdx) => {
    const { flow, weight, skyGod, groundGod } = getStemFlow(stemIdx, todayPillar);
    const scene = STEM_SCENES[stemIdx][todayPillar.stemIdx];
    return {
      stemIdx,
      stem: STEMS[stemIdx],
      hanja: STEMS_HANJA[stemIdx],
      name: nature.name,
      element: nature.element,
      plainElement: nature.plain,
      profile: STEM_PROFILES[stemIdx],
      flow,
      flowLabel: FLOW_META[flow].label,
      weight,
      skyGod,
      groundGod,
      scene,
      relationLine: `${scene}이라 ${STEM_EFFECTS[skyGod.groupIdx][flow]}`,
      groundLine: getGroundLine(stemIdx, todayPillar.branchIdx),
    };
  });

  const groups = ['rise', 'steady', 'rest'].map((flow) => ({
    flow,
    ...FLOW_META[flow],
    items: all
      .filter((x) => x.flow === flow)
      .map((x, i) => ({ ...x, ...getLuckyExtras(`stem:${dateStr}:${x.stemIdx}`, x.stemIdx, flow, jdn + i) })),
  }));

  const byStem = new Array(10);
  for (const g of groups) for (const item of g.items) byStem[item.stemIdx] = item;

  return { dateStr, todayPillar, weather, groups, byStem };
}

/* ---------- 오늘 대운이 든 사주 ---------- */

// 천을귀인: 일간마다 귀인이 되는 지지 두 개
const GUIIN_BRANCHES = [[1, 7], [0, 8], [11, 9], [11, 9], [1, 7], [0, 8], [1, 7], [2, 6], [3, 5], [3, 5]];
const GUIIN_BONUS = 3;
const REPRESENTATIVE_ORDER = ['yukhap', 'samhap', 'help', 'same', 'output', 'control', 'neutral', 'pressure', 'hae', 'chung'];

const spotlightCache = new Map();

// 그날 힘 받는 기질 가운데 (가중치 + 귀인 가산)이 가장 큰 하나. 동점이면 율리우스일로 돌아가며 고른다.
// 귀인 가산은 힘 받는 기질 안에서만 순서를 바꾸므로 열 가지 기질 목록의 흐름과 어긋나지 않는다.
export function getTodayDaewunSpotlight(dateStr) {
  if (spotlightCache.has(dateStr)) return spotlightCache.get(dateStr);
  const p = requireDate(dateStr);
  const jdn = toJdn(p.year, p.month, p.day);
  const board = getDailyStemFlow(dateStr);
  const { todayPillar, weather } = board;

  const candidates = board.groups[0].items.map((stem) => {
    const hasGuiin = GUIIN_BRANCHES[stem.stemIdx].includes(todayPillar.branchIdx);
    return { stem, hasGuiin, score: stem.weight + (hasGuiin ? GUIIN_BONUS : 0) };
  });
  const best = Math.max(...candidates.map((c) => c.score));
  const tied = candidates.filter((c) => c.score === best);
  const { stem, hasGuiin } = tied[jdn % tied.length];

  // 같은 기질의 여섯 일주 중 오늘 땅 글자와 가장 잘 맞는 하나
  const pillars = Array.from({ length: 60 }, (_, i) => i)
    .filter((i) => i % 10 === stem.stemIdx)
    .map((i) => {
      const pillar = formatPillar(i);
      const branchRel = getBranchRelation(pillar.branchIdx, todayPillar.branchIdx);
      return { pillarIdx: i, pillar, profile: PILLAR_PROFILES[i], branchRel, order: REPRESENTATIVE_ORDER.indexOf(branchRel.type) };
    });
  const topOrder = Math.min(...pillars.map((x) => x.order));
  const topPillars = pillars.filter((x) => x.order === topOrder);
  const representative = topPillars[jdn % topPillars.length];

  const helps = SPOTLIGHT_HELPS[hasGuiin ? 'guiin' : 'plain'];
  const story = `${SPOTLIGHT_LEADS[todayPillar.branchIdx]}, ${SPOTLIGHT_STORIES[stem.stemIdx][todayPillar.stemIdx]}`;
  const spotlight = {
    dateStr,
    todayPillar,
    weather,
    stem,
    hasGuiin,
    representative,
    headline: stem.scene,
    story,
    help: helps[jdn % helps.length],
    person: STEM_PEOPLE[stem.stemIdx],
    hook: `열 명 중 한 명이 ${josa(stem.name, '이에요', '예요')}. 혹시 나도?`,
  };
  spotlightCache.set(dateStr, spotlight);
  return spotlight;
}

// 내 기질이 다음으로 주인공이 되는 날. 60일진이 한 바퀴 도는 동안 모든 기질이 여러 번 나온다
export function getNextSpotlightDate(stemIdx, fromDateStr) {
  requireDate(fromDateStr);
  for (let daysLeft = 1; daysLeft <= 60; daysLeft++) {
    const dateStr = shiftDateStr(fromDateStr, daysLeft);
    if (parseDateStr(dateStr) && getTodayDaewunSpotlight(dateStr).stem.stemIdx === mod(stemIdx, 10)) return { dateStr, daysLeft };
  }
  return null;
}

// 분야별 가중치: [비겁, 식상, 재성, 관성, 인성]
const DOMAIN_KEYS = ['love', 'money', 'work', 'condition'];
const DOMAIN_WEIGHT = {
  love: [-1, 2, 1, -1, 1],
  money: [-2, 1, 3, -1, 0],
  work: [0, 1, 1, 1, 2],
  condition: [2, -1, -1, -3, 2],
};
const DOMAIN_FLOWS_ALLOWED = {
  rise: ['rise', 'steady'],
  steady: ['rise', 'steady', 'rest'],
  rest: ['steady', 'rest'],
};

function getDomainFlows(stemFlow, branchRel) {
  const rows = DOMAIN_KEYS.map((key) => {
    const w = DOMAIN_WEIGHT[key];
    let score = w[stemFlow.skyGod.groupIdx] * 2 + w[stemFlow.groundGod.groupIdx];
    if (key === 'love' && (branchRel.type === 'yukhap' || branchRel.type === 'samhap')) score += 2;
    if (key === 'love' && (branchRel.type === 'chung' || branchRel.type === 'hae')) score -= 2;
    if (key === 'condition' && branchRel.type === 'chung') score -= 2;
    return { key, score };
  });

  const { flow } = stemFlow;
  const strength = (r) => (flow === 'rise' ? r.score : flow === 'rest' ? -r.score : Math.abs(r.score));
  const focus = rows.reduce((best, r) => (strength(r) > strength(best) ? r : best), rows[0]);

  return rows.map((r) => {
    const isFocus = r === focus;
    let label = r.score >= 3 ? 'rise' : r.score <= -2 ? 'rest' : 'steady';
    if (isFocus) label = flow === 'steady' ? (r.score >= 0 ? 'rise' : 'rest') : flow;
    if (!DOMAIN_FLOWS_ALLOWED[flow].includes(label)) label = 'steady';
    return { key: r.key, isFocus, flow: label };
  });
}

// 2. 60일주 유형의 오늘 카드. 흐름은 홈의 10기질 흐름과 항상 같고, 일지는 해설·분야별 흐름에 반영한다.
// 문구는 (율리우스일 + 유형 오프셋) % 20 으로 골라, 저장소 없이도 20일 동안 겹치지 않고 모든 기기에서 같다.
export function getPillarDailyCard(pillarIdx, dateStr) {
  const pIdx = mod(Number(pillarIdx) || 0, 60);
  const p = requireDate(dateStr);
  const jdn = toJdn(p.year, p.month, p.day);
  const pillar = formatPillar(pIdx);
  const board = getDailyStemFlow(dateStr);
  const stem = board.byStem[pillar.stemIdx];
  const branchRel = getBranchRelation(pillar.branchIdx, board.todayPillar.branchIdx);

  const quotes = DAILY_QUOTES[stem.flow];
  const quoteIdx = mod(jdn + hashStr(`qoff:${pIdx}`), quotes.length);

  const domains = getDomainFlows(stem, branchRel).map((d) => {
    const pool = DOMAIN_COPY[d.key][d.flow];
    const copy = pool[mod(jdn + hashStr(`dom:${pIdx}:${d.key}`), pool.length)];
    return { ...d, flowLabel: FLOW_META[d.flow].short, ...copy };
  });

  return {
    dateStr,
    todayPillar: board.todayPillar,
    weather: board.weather,
    pillarIdx: pIdx,
    pillar,
    profile: PILLAR_PROFILES[pIdx],
    stem,
    flow: stem.flow,
    flowLabel: stem.flowLabel,
    relationLine: stem.relationLine,
    groundLine: stem.groundLine,
    branchRel,
    branchLine: BRANCH_RELATION_COPY[branchRel.type],
    quoteId: `${stem.flow}:${quoteIdx}`,
    headline: quotes[quoteIdx],
    issueNo: `${dateStr.slice(5, 7)}${dateStr.slice(8, 10)}-${String(pIdx + 1).padStart(2, '0')}`,
    domains,
    focusDomain: domains.find((d) => d.isFocus).key,
    ...getLuckyExtras(`pcard:${dateStr}:${pIdx}`, pillar.stemIdx, stem.flow),
  };
}

function buildNameNote(saju) {
  const ns = saju.nameSound;
  if (!ns) return null;
  const plain = (e) => ELEMENT_LABELS[e].split('(')[0];
  const seq = ns.elements.map(plain).join(', ');
  const quoted = `‘${ns.name}’`;
  let summary;
  if (ns.matchedNeeds.length > 0) {
    summary = `${quoted}의 첫소리는 ${seq} 순서로 이어져요. 사주에 적은 ${ns.matchedNeeds.map(plain).join('·')} 기운을 소리로 채워 주는 이름이에요.`;
  } else if (ns.flowType === 'sangsaeng' || ns.flowType === 'smooth') {
    summary = `${quoted}의 첫소리는 ${seq} 순서로 이어져요. 앞 글자가 뒤 글자를 돕는 흐름이라 부를수록 편안해요.`;
  } else if (ns.flowType === 'same') {
    summary = `${quoted}의 첫소리는 ${seq}, 같은 기운이 거듭 울려요. 인상이 또렷하고 단단한 이름이에요.`;
  } else {
    const topic = `${quoted}${josa(ns.name, '은', '는').slice(ns.name.length)}`;
    summary = `${topic} 첫소리가 ${seq} 순서로 바뀌는 이름이에요. 글자마다 색이 달라 한 번 들으면 잘 잊히지 않아요.`;
  }
  return { ...ns, summary };
}

function buildCityNote(saju, daily) {
  const c = saju.input.currentCity;
  if (!c) return null;
  const birth = saju.input.birthCity;
  const moved = birth && birth.id !== c.id && c.id !== 'overseas';
  const lead = moved ? `${birth.name}에서 태어나 지금은 ${c.name}에서 지내고 있어요. ` : '';
  const head = `${lead}${josa(c.name, '은', '는')} ${c.vibe}을 가진 곳이에요.`;
  return `${head} 주변 속도에 맞추기 전에 ‘${daily.doAction}’부터 해 보세요.`;
}

// 내가 고른 관심사와 상황에 맞춘 풀이. 흐름은 daily 의 분야별 흐름을 그대로 쓰고, daily 자체는 건드리지 않는다
function buildFocusAdvice(daily, topicKey, situationKey) {
  const topic = FOCUS_TOPICS.find((t) => t.key === topicKey);
  if (!topic) return null;
  const situation = topic.situations.find((x) => x.key === situationKey) || null;
  const { flow, flowLabel } = daily.domains.find((d) => d.key === topic.key);
  const { title, body, tips } = FOCUS_COPY[topic.key][situation ? situation.key : 'any'][flow];
  const p = parseDateStr(daily.dateStr);
  return {
    topic: topic.key,
    topicLabel: topic.label,
    situation: situation ? situation.key : '',
    situationLabel: situation ? situation.label : '',
    flow,
    flowLabel,
    title,
    body,
    tip: tips[toJdn(p.year, p.month, p.day) % tips.length],
  };
}

// 3. 개인 맞춤 오늘의 운세
// daily 는 일주와 날짜만으로 정해져 공유 링크로 연 카드와 항상 같다. 성별·관심사는 daewun·focusAdvice 에만 쓰인다
export function getPersonalFortune(profileInput, dateStr) {
  const saju = calculateSaju(profileInput);
  const daily = getPillarDailyCard(saju.dayPillar.idx, dateStr);
  const spotlight = getTodayDaewunSpotlight(dateStr);
  const { stemIdx } = saju.dayPillar;
  return {
    saju,
    daily,
    spotlight,
    isSpotlight: spotlight.stem.stemIdx === stemIdx,
    nextSpotlight: getNextSpotlightDate(stemIdx, dateStr),
    daewun: calculateDaewun(saju, profileInput.gender, dateStr),
    focusAdvice: buildFocusAdvice(daily, profileInput.focusTopic, profileInput.focusSituation),
    samjae: checkSamjae(saju.zodiacIdx, dateStr),
    sinsalCards: [
      ['dohwa', '도화살'],
      ['yeokma', '역마살'],
      ['hwagae', '화개살'],
    ].map(([key, name]) => ({ key, name, status: saju.sinsal[key], ...SINSAL_COPY[key][saju.sinsal[key]] })),
    cityNote: buildCityNote(saju, daily),
    nameNote: buildNameNote(saju),
  };
}

// 두 사람의 관계 키워드. 강한 관계(충 > 합 > 같은 글자)부터 보고, 없으면 오행 관계로 정한다
function getCompatKeyword(branchType, stemDiff, isStemHap) {
  if (branchType === 'chung') return 'spark';
  if (branchType === 'yukhap' || branchType === 'samhap' || isStemHap) return 'synergy';
  if (stemDiff === 0) return { same: 'mirror', same_el: 'mirror', sangsaeng: 'calm' }[branchType] || 'tension';
  if (stemDiff === 1 || stemDiff === 4) return branchType === 'hae' || branchType === 'tension' ? 'calm' : 'nourish';
  return branchType === 'sangsaeng' ? 'calm' : 'tension';
}

// 4. 오늘 둘의 합 (A와 B를 바꿔도 키워드·문구·라벨이 같다. 시간 보정된 일주를 넘길 수 있다)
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

  const idxA = Number.isInteger(pillarIdxA) ? mod(pillarIdxA, 60) : getDayPillarIdx(pA.year, pA.month, pA.day);
  const idxB = Number.isInteger(pillarIdxB) ? mod(pillarIdxB, 60) : getDayPillarIdx(pB.year, pB.month, pB.day);

  const low = formatPillar(Math.min(idxA, idxB));
  const high = formatPillar(Math.max(idxA, idxB));
  const today = requireDate(todayDateStr);
  const jdn = toJdn(today.year, today.month, today.day);
  const board = getDailyStemFlow(todayDateStr);

  const branchRel = getPairBranchCompat(low.branchIdx, high.branchIdx);
  const elements = [STEM_ELEMENT_IDX[low.stemIdx], STEM_ELEMENT_IDX[high.stemIdx]].sort((a, b) => a - b);
  const stemDiff = mod(elements[1] - elements[0], 5);
  const isStemHap = Math.abs(low.stemIdx - high.stemIdx) === 5;
  const keywordKey = getCompatKeyword(branchRel.type, stemDiff, isStemHap);
  const keyword = COMPAT_KEYWORDS[keywordKey];
  const line = keyword.lines[mod(jdn + hashStr(`compat:${low.idx}:${high.idx}`), keyword.lines.length)];
  const todayKey = [board.byStem[low.stemIdx].flow, board.byStem[high.stemIdx].flow].sort().join('-');

  const person = (name, fallback, idx) => {
    const pillar = formatPillar(idx);
    return { name: (name || fallback).trim() || fallback, pillar, profile: PILLAR_PROFILES[idx], stem: board.byStem[pillar.stemIdx] };
  };

  return {
    todayDateStr,
    todayPillar: board.todayPillar,
    weather: board.weather,
    personA: person(nameA, '나', idxA),
    personB: person(nameB, '상대', idxB),
    keywordKey,
    keyword: keyword.label,
    headline: line.headline,
    detail: line.detail,
    togetherTip: line.tip,
    relationLabel: branchRel.label,
    elementNote: ELEMENT_PAIR_NOTES[`${ELEMENTS[elements[0]]}${ELEMENTS[elements[1]]}`],
    branchNote: COMPAT_BRANCH_NOTES[branchRel.type],
    todayNote: COMPAT_TODAY_NOTES[todayKey],
  };
}

// 순수 JavaScript 만세력(사주 3주/4주), 절기 천문 계산, 서머타임·진태양시 보정, 신살·삼재·한글 소리오행 엔진

export const STEMS = ['갑', '을', '병', '정', '무', '기', '경', '신', '임', '계'];
export const STEMS_HANJA = ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'];
export const BRANCHES = ['자', '축', '인', '묘', '진', '사', '오', '미', '신', '유', '술', '해'];
export const BRANCHES_HANJA = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'];
export const ZODIAC_ANIMALS = ['쥐', '소', '호랑이', '토끼', '용', '뱀', '말', '양', '원숭이', '닭', '개', '돼지'];

export const ELEMENTS = ['목', '화', '토', '금', '수'];
export const ELEMENT_LABELS = {
  목: '나무(목)',
  화: '불(화)',
  토: '흙(토)',
  금: '쇠(금)',
  수: '물(수)',
};

// 천간 오행·음양 (0=목,1=화,2=토,3=금,4=수)
export const STEM_ELEMENT_IDX = [0, 0, 1, 1, 2, 2, 3, 3, 4, 4];
export const STEM_YANG = [true, false, true, false, true, false, true, false, true, false];

// 지지 오행 (자=수, 축=토, 인=목, 묘=목, 진=토, 사=화, 오=화, 미=토, 신=금, 유=금, 술=토, 해=수)
export const BRANCH_ELEMENT_IDX = [4, 2, 0, 0, 2, 1, 1, 2, 3, 3, 2, 4];

// 10일간(타고난 기질)의 자연물 이름
export const TEN_STEM_NATURES = [
  { name: '큰 나무', element: '목', plain: '나무' },
  { name: '풀꽃', element: '목', plain: '나무' },
  { name: '태양', element: '화', plain: '불' },
  { name: '촛불', element: '화', plain: '불' },
  { name: '큰 산', element: '토', plain: '흙' },
  { name: '정원 흙', element: '토', plain: '흙' },
  { name: '원석', element: '금', plain: '쇠' },
  { name: '보석', element: '금', plain: '쇠' },
  { name: '바다', element: '수', plain: '물' },
  { name: '빗물', element: '수', plain: '물' },
];

// 12지지의 자연물 이름 (계절과 마르고 젖은 정도를 반영)
export const TWELVE_BRANCH_NATURES = [
  '한겨울 물', '언 흙', '새벽 숲', '봄 들판', '젖은 흙', '초여름 볕',
  '한낮 불길', '달궈진 흙', '가을 바위', '벼린 쇠', '마른 흙', '깊은 물',
];

// 지지 본기(각 지지가 품은 대표 천간): 지지의 십신은 이 천간으로 따진다
export const BRANCH_MAIN_STEM = [9, 5, 0, 1, 4, 2, 3, 5, 6, 7, 4, 8];

// 주요 도시 경도표 (진태양시 보정 및 도시 분위기 코멘트용)
export const CITIES = [
  { id: 'seoul', name: '서울', lon: 126.98, region: 'metro', vibe: '빠르게 돌아가는 대도시 리듬' },
  { id: 'incheon', name: '인천·경기', lon: 126.71, region: 'metro', vibe: '출퇴근과 이동이 잦은 수도권 리듬' },
  { id: 'busan', name: '부산', lon: 129.08, region: 'coast', vibe: '바다 바람처럼 시원하고 직진하는 리듬' },
  { id: 'daegu', name: '대구·경북', lon: 128.60, region: 'inland', vibe: '뜨겁고 추진력 있게 몰아붙이는 내륙 리듬' },
  { id: 'daejeon', name: '대전·충청', lon: 127.38, region: 'inland', vibe: '균형 잡고 차분히 쌓아 가는 중심 리듬' },
  { id: 'gwangju', name: '광주·전라', lon: 126.85, region: 'inland', vibe: '사람 정과 여유가 살아 있는 따뜻한 리듬' },
  { id: 'ulsan', name: '울산·경남', lon: 129.31, region: 'coast', vibe: '현장감 있고 실속 챙기는 바닷가 리듬' },
  { id: 'gangwon', name: '강원', lon: 127.73, region: 'mountain', vibe: '산과 바다 사이에서 숨 고르기 좋은 리듬' },
  { id: 'jeju', name: '제주', lon: 126.53, region: 'island', vibe: '바람 따라 자기 속도를 지키는 섬 리듬' },
  { id: 'overseas', name: '해외', lon: null, region: 'global', vibe: '시차와 경계를 넘나드는 글로벌 리듬' },
];

// 한국 공식 서머타임 기간 (로컬 표시 시각 기준, 해당 구간은 -60분 보정)
const KOREA_DST_RANGES = [
  [1948, 6, 1, 0, 0, 1948, 9, 13, 0, 0],
  [1949, 4, 3, 0, 0, 1949, 9, 11, 0, 0],
  [1950, 4, 1, 0, 0, 1950, 9, 10, 0, 0],
  [1951, 5, 6, 0, 0, 1951, 9, 9, 0, 0],
  [1955, 5, 5, 0, 0, 1955, 9, 9, 0, 0],
  [1956, 5, 20, 0, 0, 1956, 9, 30, 0, 0],
  [1957, 5, 5, 0, 0, 1957, 9, 22, 0, 0],
  [1958, 5, 4, 0, 0, 1958, 9, 21, 0, 0],
  [1959, 5, 3, 0, 0, 1959, 9, 20, 0, 0],
  [1960, 5, 1, 0, 0, 1960, 9, 18, 0, 0],
  [1987, 5, 10, 2, 0, 1987, 10, 11, 3, 0],
  [1988, 5, 8, 2, 0, 1988, 10, 9, 3, 0],
];

const DEG2RAD = Math.PI / 180;

export function mod(n, m) {
  return ((n % m) + m) % m;
}

export function formatPillar(idx) {
  const i = mod(idx, 60);
  const s = i % 10;
  const b = i % 12;
  return {
    idx: i,
    stemIdx: s,
    branchIdx: b,
    stem: STEMS[s],
    branch: BRANCHES[b],
    stemHanja: STEMS_HANJA[s],
    branchHanja: BRANCHES_HANJA[b],
    name: `${STEMS[s]}${BRANCHES[b]}`,
    hanja: `${STEMS_HANJA[s]}${BRANCHES_HANJA[b]}`,
    stemElement: ELEMENTS[STEM_ELEMENT_IDX[s]],
    branchElement: ELEMENTS[BRANCH_ELEMENT_IDX[b]],
  };
}

export function toJulianDay(year, month, day, hourUtc = 0) {
  let y = year;
  let m = month;
  if (m <= 2) {
    y -= 1;
    m += 12;
  }
  const A = Math.floor(y / 100);
  const B = 2 - A + Math.floor(A / 4);
  return Math.floor(365.25 * (y + 4716)) + Math.floor(30.6001 * (m + 1)) + day + hourUtc / 24 + B - 1524.5;
}

export function toJdn(year, month, day) {
  return Math.floor(toJulianDay(year, month, day, 12) + 0.5);
}

// Apparent geocentric solar longitude in degrees [0, 360) (Jean Meeus Ch. 25, 약 10분 이내 정밀도)
export function solarLongitudeDeg(jde) {
  const T = (jde - 2451545.0) / 36525.0;
  const T2 = T * T;
  const L0 = mod(280.46646 + 36000.76983 * T + 0.0003032 * T2, 360);
  const M = mod(357.52911 + 35999.05029 * T - 0.0001537 * T2, 360);
  const Mr = M * DEG2RAD;
  const C =
    (1.914602 - 0.004817 * T - 0.000014 * T2) * Math.sin(Mr) +
    (0.019993 - 0.000101 * T) * Math.sin(2 * Mr) +
    0.000289 * Math.sin(3 * Mr);
  const trueLon = L0 + C;
  const omega = (125.04 - 1934.136 * T) * DEG2RAD;
  const apparentLon = trueLon - 0.00569 - 0.00478 * Math.sin(omega);
  return mod(apparentLon, 360);
}

function deltaTSeconds(year) {
  if (year >= 2005 && year <= 2050) {
    const t = year - 2000;
    return 62.92 + 0.32217 * t + 0.005589 * t * t;
  }
  if (year >= 1986 && year < 2005) {
    const t = year - 2000;
    return 63.86 + 0.3345 * t - 0.060374 * t * t + 0.0017275 * t ** 3 + 0.000651814 * t ** 4;
  }
  const t = (year - 1950) / 100;
  return 29.07 + 40 * t + 10 * t * t;
}

export function findSolarTermJdUtc(year, approxMonth, approxDay, targetDeg) {
  const dtDays = deltaTSeconds(year) / 86400;
  let jdUtc = toJulianDay(year, approxMonth, approxDay, 0);
  for (let i = 0; i < 8; i++) {
    const lon = solarLongitudeDeg(jdUtc + dtDays);
    let diff = targetDeg - lon;
    if (diff > 180) diff -= 360;
    if (diff < -180) diff += 360;
    if (Math.abs(diff) < 1e-6) break;
    jdUtc += diff / 0.9856474;
  }
  return jdUtc;
}

const JIEQI_APPROX = [
  { month: 2, day: 4, deg: 315, sajuMonth: 0, name: '입춘' },
  { month: 3, day: 6, deg: 345, sajuMonth: 1, name: '경칩' },
  { month: 4, day: 5, deg: 15, sajuMonth: 2, name: '청명' },
  { month: 5, day: 5, deg: 45, sajuMonth: 3, name: '입하' },
  { month: 6, day: 6, deg: 75, sajuMonth: 4, name: '망종' },
  { month: 7, day: 7, deg: 105, sajuMonth: 5, name: '소서' },
  { month: 8, day: 7, deg: 135, sajuMonth: 6, name: '입추' },
  { month: 9, day: 8, deg: 165, sajuMonth: 7, name: '백로' },
  { month: 10, day: 8, deg: 195, sajuMonth: 8, name: '한로' },
  { month: 11, day: 7, deg: 225, sajuMonth: 9, name: '입동' },
  { month: 12, day: 7, deg: 255, sajuMonth: 10, name: '대설' },
  { month: 1, day: 6, deg: 285, sajuMonth: 11, name: '소한' },
];

const jieqiCache = new Map();

export function getLichunJdUtc(year) {
  const key = `lichun:${year}`;
  if (!jieqiCache.has(key)) {
    jieqiCache.set(key, findSolarTermJdUtc(year, 2, 4, 315));
  }
  return jieqiCache.get(key);
}

function getYearJieqiList(year) {
  const key = `list:${year}`;
  if (!jieqiCache.has(key)) {
    const list = JIEQI_APPROX.map((j) => ({
      sajuMonth: j.sajuMonth,
      name: j.name,
      jdUtc: findSolarTermJdUtc(year, j.month, j.day, j.deg),
    })).sort((a, b) => a.jdUtc - b.jdUtc);
    jieqiCache.set(key, list);
  }
  return jieqiCache.get(key);
}

export function jdUtcToKst(jdUtc) {
  const ms = Math.round((jdUtc - 2440587.5) * 86400000) + 9 * 3600000;
  const d = new Date(ms);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
  };
}

function compareDateTuple(a, b) {
  for (let i = 0; i < 5; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

export function isKoreaDst(year, month, day, hour, minute) {
  const cur = [year, month, day, hour, minute];
  for (const r of KOREA_DST_RANGES) {
    if (year < r[0] || year > r[5]) continue;
    const start = r.slice(0, 5);
    const end = r.slice(5, 10);
    if (compareDateTuple(cur, start) >= 0 && compareDateTuple(cur, end) < 0) {
      return true;
    }
  }
  return false;
}

// 한국 표준시 기준 경도: 1908-04-01~1911-12-31 및 1954-03-21~1961-08-10 00:30은 127.5°, 그 외 135°
export function getKoreaStandardMeridian(year, month, day, hour = 12, minute = 0) {
  const cur = [year, month, day, hour, minute];
  if (
    compareDateTuple(cur, [1908, 4, 1, 0, 0]) >= 0 &&
    compareDateTuple(cur, [1912, 1, 1, 0, 0]) < 0
  ) {
    return 127.5;
  }
  if (
    compareDateTuple(cur, [1954, 3, 21, 0, 0]) >= 0 &&
    compareDateTuple(cur, [1961, 8, 10, 0, 30]) < 0
  ) {
    return 127.5;
  }
  return 135;
}

export function parseDateStr(dateStr) {
  if (typeof dateStr !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr.trim());
  if (!m) return null;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

export function parseTimeStr(timeStr) {
  if (typeof timeStr !== 'string') return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(timeStr.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function getTodayKstStr(now = new Date()) {
  const kst = new Date(now.getTime() + 9 * 3600000);
  const y = kst.getUTCFullYear();
  const m = String(kst.getUTCMonth() + 1).padStart(2, '0');
  const d = String(kst.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getDayPillarIdx(year, month, day) {
  return mod(toJdn(year, month, day) + 49, 60);
}

export function stemBranchToIdx(stemIdx, branchIdx) {
  const s = mod(stemIdx, 10);
  const b = mod(branchIdx, 12);
  for (let i = 0; i < 60; i++) {
    if (i % 10 === s && i % 12 === b) return i;
  }
  throw new Error(`Invalid stem/branch pair: ${s}, ${b}`);
}

// 한국어 받침 유무 (조사 은/는 자동 선택용)
export function hasJongseong(word) {
  const s = String(word || '').normalize('NFC').trim();
  if (!s) return false;
  const code = s.charCodeAt(s.length - 1);
  if (code >= 0xac00 && code <= 0xd7a3) {
    return (code - 0xac00) % 28 !== 0;
  }
  return false;
}

// 받침에 맞춰 조사를 붙인다: josa('흙', '이', '가') -> '흙이'
export function josa(word, withBatchim, withoutBatchim) {
  return `${word}${hasJongseong(word) ? withBatchim : withoutBatchim}`;
}

export function withTopicParticle(word) {
  return `${word}${hasJongseong(word) ? '은' : '는'}`;
}

// 연주·월주·일주·시주 계산 (시간 모름 허용: hour === null, 또는 timeStr "HH:MM")
export function calculateSaju({
  dateStr,
  timeStr = '',
  hour = null,
  minute = 0,
  birthCityId = 'seoul',
  currentCityId = '',
  name = '',
}) {
  const parsed = parseDateStr(dateStr);
  if (!parsed) throw new Error('올바른 생년월일(YYYY-MM-DD, 1900~2100년)을 입력해 주세요.');

  let hasTime = false;
  let rawHour = 12;
  let rawMin = 0;
  const parsedTime = parseTimeStr(timeStr);
  if (parsedTime) {
    hasTime = true;
    rawHour = parsedTime.hour;
    rawMin = parsedTime.minute;
  } else if (hour !== null && hour !== '' && Number.isFinite(Number(hour))) {
    hasTime = true;
    rawHour = Math.max(0, Math.min(23, Math.trunc(Number(hour))));
    rawMin = Math.max(0, Math.min(59, Math.trunc(Number(minute || 0))));
  }

  const birthCity = CITIES.find((c) => c.id === birthCityId) || CITIES[0];
  const currentCity = CITIES.find((c) => c.id === currentCityId) || null;
  const isKoreaBirth = birthCity.lon !== null;

  let dstMinutes = 0;
  let solarMinutesOffset = 0;
  const notes = [];

  let stdOffsetMinutes = 540; // KST UTC+9
  if (isKoreaBirth) {
    const meridian = getKoreaStandardMeridian(parsed.year, parsed.month, parsed.day, rawHour, rawMin);
    stdOffsetMinutes = meridian * 4;
    if (hasTime) {
      if (isKoreaDst(parsed.year, parsed.month, parsed.day, rawHour, rawMin)) {
        dstMinutes = -60;
        notes.push(`${parsed.year}년 서머타임 -60분 보정`);
      }
      solarMinutesOffset = Math.round((birthCity.lon - meridian) * 4);
      if (solarMinutesOffset !== 0) {
        notes.push(`${birthCity.name} 진태양시 ${solarMinutesOffset > 0 ? '+' : ''}${solarMinutesOffset}분 보정`);
      }
    }
  } else {
    notes.push('해외 출생은 한국 시각 기준으로 절기를 비교하므로 절기 경계일엔 오차가 있을 수 있어요');
  }

  const baseUtcMs =
    Date.UTC(parsed.year, parsed.month - 1, parsed.day, rawHour, rawMin) -
    stdOffsetMinutes * 60000 +
    dstMinutes * 60000;
  const jdUtc = baseUtcMs / 86400000 + 2440587.5;

  let adjYear = parsed.year;
  let adjMonth = parsed.month;
  let adjDay = parsed.day;
  let adjHour = rawHour;
  let adjMin = rawMin;

  if (hasTime && isKoreaBirth) {
    const totalAdjustMin = dstMinutes + solarMinutesOffset;
    const adjMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day, rawHour, rawMin) + totalAdjustMin * 60000;
    const adjDate = new Date(adjMs);
    adjYear = adjDate.getUTCFullYear();
    adjMonth = adjDate.getUTCMonth() + 1;
    adjDay = adjDate.getUTCDate();
    adjHour = adjDate.getUTCHours();
    adjMin = adjDate.getUTCMinutes();
  }

  // 1. Year pillar (입춘 기준)
  const lichunJd = getLichunJdUtc(parsed.year);
  const lichunKst = jdUtcToKst(lichunJd);
  const sajuYear = jdUtc >= lichunJd ? parsed.year : parsed.year - 1;
  const yearIdx = mod(sajuYear - 4, 60);
  const yearPillar = formatPillar(yearIdx);

  // 입춘 전 출생 안내 (1월 1일 ~ 입춘 사이)
  if (sajuYear < parsed.year) {
    notes.push(`입춘(${lichunKst.month}월 ${lichunKst.day}일) 이전 출생이라 사주 기준 ${sajuYear}년 ${ZODIAC_ANIMALS[yearPillar.branchIdx]}띠로 계산했어요`);
  }

  // 2. Month pillar (12절입일 기준 + 오호둔법)
  const thisYearTerms = getYearJieqiList(parsed.year);
  let sajuMonth = 10; // default 자월 (before 소한)
  let nearSolarTerm = null;
  for (const term of thisYearTerms) {
    if (jdUtc >= term.jdUtc) {
      sajuMonth = term.sajuMonth;
    }
    const termKst = jdUtcToKst(term.jdUtc);
    if (termKst.month === parsed.month && termKst.day === parsed.day) {
      nearSolarTerm = term.name;
    }
  }
  if (!hasTime && nearSolarTerm) {
    notes.push(`${nearSolarTerm} 당일 출생은 태어난 시각에 따라 띠나 월주가 달라질 수 있어요`);
  }

  const monthBranchIdx = mod(2 + sajuMonth, 12);
  const monthStemIdx = mod((yearPillar.stemIdx % 5) * 2 + 2 + sajuMonth, 10);
  const monthPillar = formatPillar(stemBranchToIdx(monthStemIdx, monthBranchIdx));

  // 3. Day pillar
  const dayIdx = getDayPillarIdx(adjYear, adjMonth, adjDay);
  const dayPillar = formatPillar(dayIdx);

  // 4. Hour pillar (태양시 23:00-00:59 = 자시, 01:00-02:59 = 축시 ...)
  // 야자시(23:00~23:59): 일주는 당일 유지, 시주 천간은 다음 날 일간(dayStemIdx + 1) 적용하여 21:30 -> 23:30 -> 00:30 연속성 유지
  let hourPillar = null;
  if (hasTime) {
    const solarTotalMin = adjHour * 60 + adjMin;
    const hourBranchIdx = Math.floor(mod(solarTotalMin + 60, 1440) / 120);
    const stemBaseDay = adjHour === 23 ? mod(dayPillar.stemIdx + 1, 10) : dayPillar.stemIdx;
    const hourStemIdx = mod((stemBaseDay % 5) * 2 + hourBranchIdx, 10);
    hourPillar = formatPillar(stemBranchToIdx(hourStemIdx, hourBranchIdx));
  }

  const pillars = [yearPillar, monthPillar, dayPillar, ...(hourPillar ? [hourPillar] : [])];

  // 5. 오행 분포 (천간 + 지지)
  const elementCounts = { 목: 0, 화: 0, 토: 0, 금: 0, 수: 0 };
  for (const p of pillars) {
    elementCounts[p.stemElement] += 1;
    elementCounts[p.branchElement] += 1;
  }
  const counts = Object.entries(elementCounts);
  const maxCount = Math.max(...counts.map(([, c]) => c));
  const minCount = Math.min(...counts.map(([, c]) => c));
  const strongestElements = counts.filter(([, c]) => c === maxCount).map(([el]) => el);
  const weakestElements = counts.filter(([, c]) => c === minCount).map(([el]) => el);
  const missingElements = counts.filter(([, c]) => c === 0).map(([el]) => el);

  // 6. 신살 (도화살·역마살·화개살)
  const sinsal = computeSinsal(pillars, hasTime);

  // 7. 한글 이름 소리오행 (훈민정음 해례본 기준)
  const safeName = typeof name === 'string' ? name.normalize('NFC').trim() : '';
  const nameSound = analyzeHangulName(safeName, missingElements.length ? missingElements : weakestElements);

  return {
    input: {
      dateStr,
      timeStr: hasTime ? `${String(rawHour).padStart(2, '0')}:${String(rawMin).padStart(2, '0')}` : '',
      hasTime,
      hour: hasTime ? rawHour : null,
      minute: hasTime ? rawMin : 0,
      birthCity,
      currentCity,
      name: safeName,
    },
    sajuYear,
    zodiacIdx: yearPillar.branchIdx,
    zodiacAnimal: ZODIAC_ANIMALS[yearPillar.branchIdx],
    yearPillar,
    monthPillar,
    dayPillar,
    hourPillar,
    elementCounts,
    strongestElement: strongestElements[0],
    strongestElements,
    weakestElement: weakestElements[0],
    weakestElements,
    missingElements,
    sinsal,
    nameSound,
    correctionNotes: notes,
  };
}

function getTriadTargets(branchIdx) {
  const b = mod(branchIdx, 12);
  if (b === 2 || b === 6 || b === 10) return { dohwa: 3, yeokma: 8, hwagae: 10 };
  if (b === 5 || b === 9 || b === 1) return { dohwa: 6, yeokma: 11, hwagae: 1 };
  if (b === 8 || b === 0 || b === 4) return { dohwa: 9, yeokma: 2, hwagae: 4 };
  return { dohwa: 0, yeokma: 5, hwagae: 7 };
}

export function computeSinsal(pillars, hasTime) {
  const yearB = pillars[0].branchIdx;
  const dayB = pillars[2].branchIdx;
  const fromYear = getTriadTargets(yearB);
  const fromDay = getTriadTargets(dayB);

  // 화개살은 기준 기둥 자기 자신(예: 용띠의 진)으로만 성립하면 4개 띠가 100% 자동 해당되므로 다른 기둥에 있을 때만 인정
  const checkOtherPillars = (key) => {
    const matchFromYear = pillars.some((p, idx) => idx !== 0 && p.branchIdx === fromYear[key]);
    const matchFromDay = pillars.some((p, idx) => idx !== 2 && p.branchIdx === fromDay[key]);
    if (matchFromYear || matchFromDay) return 'present';
    return hasTime ? 'absent' : 'unknown_time';
  };

  return {
    dohwa: checkOtherPillars('dohwa'),
    yeokma: checkOtherPillars('yeokma'),
    hwagae: checkOtherPillars('hwagae'),
  };
}

export function checkSamjae(birthBranchIdx, targetDateStr) {
  const parsed = parseDateStr(targetDateStr);
  if (!parsed) return null;
  const jdUtc = toJulianDay(parsed.year, parsed.month, parsed.day, 3); // KST noon
  const lichunJd = getLichunJdUtc(parsed.year);
  const targetYear = jdUtc >= lichunJd ? parsed.year : parsed.year - 1;
  const targetBranch = mod(targetYear - 4, 12);
  const b = mod(birthBranchIdx, 12);

  let seq;
  if (b === 8 || b === 0 || b === 4) seq = [2, 3, 4];
  else if (b === 2 || b === 6 || b === 10) seq = [8, 9, 10];
  else if (b === 5 || b === 9 || b === 1) seq = [11, 0, 1];
  else seq = [5, 6, 7];

  const pos = seq.indexOf(targetBranch);
  if (pos === -1) return { active: false, phase: null, targetYear };
  const phases = ['들삼재', '눌삼재', '날삼재'];
  return { active: true, phase: phases[pos], targetYear };
}

// 훈민정음 해례본 소리(초성) 오행 배속
const CHOSEONG_LIST = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const CHOSEONG_ELEMENT = {
  ㄱ: '목', ㄲ: '목', ㅋ: '목',
  ㄴ: '화', ㄷ: '화', ㄸ: '화', ㄹ: '화', ㅌ: '화',
  ㅁ: '토', ㅂ: '토', ㅃ: '토', ㅍ: '토',
  ㅅ: '금', ㅆ: '금', ㅈ: '금', ㅉ: '금', ㅊ: '금',
  ㅇ: '수', ㅎ: '수',
};
const JUNGSEONG_LIST = ['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅓ', 'ㅔ', 'ㅕ', 'ㅖ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ', 'ㅜ', 'ㅝ', 'ㅞ', 'ㅟ', 'ㅠ', 'ㅡ', 'ㅢ', 'ㅣ'];
const YANG_VOWELS = new Set(['ㅏ', 'ㅐ', 'ㅑ', 'ㅒ', 'ㅗ', 'ㅘ', 'ㅙ', 'ㅚ', 'ㅛ']);

export function analyzeHangulName(rawName, neededElements = []) {
  const cleaned = typeof rawName === 'string' ? rawName.normalize('NFC').trim() : '';
  if (!cleaned) return null;

  const syllables = [];
  let yangCount = 0;
  let yinCount = 0;

  for (const ch of cleaned) {
    const code = ch.charCodeAt(0);
    if (code >= 0xac00 && code <= 0xd7a3) {
      const idx = code - 0xac00;
      const choIdx = Math.floor(idx / 588);
      const jungIdx = Math.floor((idx % 588) / 28);
      const cho = CHOSEONG_LIST[choIdx];
      const jung = JUNGSEONG_LIST[jungIdx];
      const el = CHOSEONG_ELEMENT[cho];
      if (YANG_VOWELS.has(jung)) yangCount += 1;
      else yinCount += 1;
      syllables.push({ char: ch, cho, element: el });
    }
  }

  if (syllables.length === 0) return null;

  const elements = syllables.map((s) => s.element);
  const matchedNeeds = [...new Set(elements.filter((el) => neededElements.includes(el)))];

  // 순수 상생(목->화->토->금->수->목)과 동일 오행 반복을 정확히 구분
  let sangsaengPairs = 0;
  let samePairs = 0;
  for (let i = 0; i < elements.length - 1; i++) {
    const a = ELEMENTS.indexOf(elements[i]);
    const b = ELEMENTS.indexOf(elements[i + 1]);
    if (mod(a + 1, 5) === b) sangsaengPairs += 1;
    else if (a === b) samePairs += 1;
  }

  const pairCount = elements.length - 1;
  let flowType = 'mixed';
  if (pairCount >= 1 && sangsaengPairs === pairCount) flowType = 'sangsaeng';
  else if (pairCount >= 1 && samePairs === pairCount) flowType = 'same';
  else if (pairCount >= 1 && sangsaengPairs + samePairs === pairCount) flowType = 'smooth';

  return {
    name: cleaned,
    standard: '훈민정음 해례본 소리 기준',
    syllables,
    elements,
    matchedNeeds,
    flowType,
    flowGood: flowType === 'sangsaeng' || flowType === 'smooth',
    vowelBalance: yangCount > 0 && yinCount > 0 ? '균형' : yangCount > 0 ? '밝은 울림(양)' : '차분한 울림(음)',
  };
}

export const TEN_GODS = ['비견', '겁재', '식신', '상관', '편재', '정재', '편관', '정관', '편인', '정인'];

export function getTenGod(dayStemIdx, otherStemIdx) {
  const meEl = STEM_ELEMENT_IDX[mod(dayStemIdx, 10)];
  const otherEl = STEM_ELEMENT_IDX[mod(otherStemIdx, 10)];
  const samePolarity = STEM_YANG[mod(dayStemIdx, 10)] === STEM_YANG[mod(otherStemIdx, 10)];
  const rel = mod(otherEl - meEl, 5);
  const idx = rel * 2 + (samePolarity ? 0 : 1);
  return { idx, name: TEN_GODS[idx], groupIdx: rel };
}

const YUKHAP_PAIRS = new Set(['0-1', '2-11', '3-10', '4-9', '5-8', '6-7']);
const SAMHAP_GROUPS = [
  [8, 0, 4],
  [2, 6, 10],
  [5, 9, 1],
  [11, 3, 7],
];
const HAE_PAIRS = new Set(['0-7', '1-6', '2-5', '3-4', '8-11', '9-10']);

// 개인 vs 오늘 일진 지지 관계 (방향성 있음: 오늘이 나에게 주는 기운)
export function getBranchRelation(aIdx, bIdx) {
  const a = mod(aIdx, 12);
  const b = mod(bIdx, 12);
  const pair = a < b ? `${a}-${b}` : `${b}-${a}`;
  if (a === b) return { type: 'same', label: '같은 결', score: 4 };
  if (YUKHAP_PAIRS.has(pair)) return { type: 'yukhap', label: '찰떡 합(육합)', score: 16 };
  if (mod(a + 6, 12) === b) return { type: 'chung', label: '정면 충돌(충)', score: -14 };
  for (const g of SAMHAP_GROUPS) {
    if (g.includes(a) && g.includes(b)) {
      return { type: 'samhap', label: '시너지 합(삼합)', score: 12 };
    }
  }
  if (HAE_PAIRS.has(pair)) return { type: 'hae', label: '살짝 엇갈림(해)', score: -7 };

  const eA = BRANCH_ELEMENT_IDX[a];
  const eB = BRANCH_ELEMENT_IDX[b];
  if (mod(eB + 1, 5) === eA) return { type: 'help', label: '힘 보태는 날', score: 8 };
  if (mod(eA + 1, 5) === eB) return { type: 'output', label: '에너지 쓰는 날', score: 3 };
  if (mod(eA + 2, 5) === eB) return { type: 'control', label: '주도권 쥐는 날', score: 5 };
  if (mod(eB + 2, 5) === eA) return { type: 'pressure', label: '신경 쓰이는 날', score: -4 };
  return { type: 'neutral', label: '무난한 흐름', score: 1 };
}

// 두 사람 사이 궁합 전용 지지 관계 (완전 대칭: A,B 순서 및 번호와 무관하게 항상 동일한 점수와 라벨!)
export function getPairBranchCompat(aIdx, bIdx) {
  const a = mod(aIdx, 12);
  const b = mod(bIdx, 12);
  const pair = a < b ? `${a}-${b}` : `${b}-${a}`;
  if (a === b) return { type: 'same', label: '닮은 결의 콤비', score: 7 };
  if (YUKHAP_PAIRS.has(pair)) return { type: 'yukhap', label: '찰떡 궁합(육합)', score: 15 };
  if (mod(a + 6, 12) === b) return { type: 'chung', label: '강렬한 자극(충)', score: -11 };
  for (const g of SAMHAP_GROUPS) {
    if (g.includes(a) && g.includes(b)) {
      return { type: 'samhap', label: '시너지 조합(삼합)', score: 12 };
    }
  }
  if (HAE_PAIRS.has(pair)) return { type: 'hae', label: '살짝 엇박자(해)', score: -6 };

  const eA = BRANCH_ELEMENT_IDX[a];
  const eB = BRANCH_ELEMENT_IDX[b];
  const diff = mod(eB - eA, 5);
  if (diff === 0) return { type: 'same_el', label: '같은 오행 호흡', score: 6 };
  if (diff === 1 || diff === 4) return { type: 'sangsaeng', label: '서로 채우는 상생', score: 9 };
  return { type: 'tension', label: '밀고 당기는 긴장감', score: -1 };
}

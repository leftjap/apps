// 순수 JavaScript 만세력(사주 3주/4주), 한국 음력 변환, 절기 천문 계산, 서머타임·진태양시 보정,
// 12시진 버튼, 10년 대운, 신살·삼재·한글 소리오행 엔진

import { DAEWUN_THEMES } from './content.js';
import { DECADE_BODY, DECADE_PACE } from './readings.js';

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

/* ---------- 날짜 도우미 ---------- */

const pad2 = (n) => String(n).padStart(2, '0');

export function toDateStr(year, month, day) {
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

export function shiftDateStr(dateStr, deltaDays) {
  const p = parseDateStr(dateStr);
  if (!p) return getTodayKstStr();
  const d = new Date(Date.UTC(p.year, p.month - 1, p.day + deltaDays));
  return toDateStr(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

/* ---------- 한국 음력 (한국천문연구원 1900~2050년 기준 정적 표) ---------- */

// 기준일 1900-01-31 = 음력 1900-01-01.
// code >> 13 은 윤달 번호(0이면 없음), 비트 i 가 1이면 i번째 달이 30일, 0이면 29일이다(윤달은 본달 바로 뒤 칸).
const KOREAN_LUNAR_TABLE = [
  0x116d2, 0x752, 0xea5, 0xb64a, 0x64b, 0xa9b, 0x9556, 0x56a, 0xb59, 0x5752,
  0x752, 0xdb25, 0xb25, 0xa4b, 0xb29b, 0xaad, 0x56a, 0x4b69, 0xba9, 0xfb52,
  0xd92, 0xd25, 0xba4d, 0x956, 0x2b5, 0x95ad, 0x6d4, 0xda9, 0x5d92, 0xe92,
  0xcd26, 0x527, 0xa57, 0xb2b6, 0xada, 0x6d4, 0x6ea9, 0x749, 0xf693, 0xa93,
  0x52b, 0xca5b, 0x96d, 0xb6a, 0x9b54, 0xba4, 0xb49, 0x5a93, 0xa95, 0xf52b,
  0x52d, 0xaad, 0xb56a, 0xdb2, 0xda4, 0x7d49, 0xd4a, 0x11a95, 0xa96, 0x556,
  0xcab5, 0xad5, 0x6d2, 0x8ea5, 0xea5, 0xe4a, 0x6c96, 0xa9b, 0xf556, 0x56a,
  0xb59, 0xb752, 0x752, 0x725, 0x964b, 0xa4b, 0x112ab, 0x2ad, 0x56b, 0xcb69,
  0xda9, 0xd92, 0x9b25, 0xd25, 0x15a4d, 0xa56, 0x2b6, 0xd5ad, 0x6d4, 0xda9,
  0xbd92, 0xe92, 0xd26, 0x6a56, 0xa57, 0x112b6, 0xb5a, 0x6d4, 0xaec9, 0x749,
  0x693, 0x9527, 0x52b, 0xa5b, 0x555a, 0x36a, 0xfb55, 0xba4, 0xb49, 0xba93,
  0xa95, 0x52d, 0x6a5d, 0xaad, 0x135aa, 0x5d2, 0xda5, 0xbd49, 0xd4a, 0xa95,
  0x952d, 0x556, 0xab5, 0x55aa, 0x6d2, 0xcea5, 0xea5, 0xe4a, 0xac96, 0xc9b,
  0x55a, 0x6ad5, 0xb69, 0x17752, 0x752, 0xb25, 0xd64b, 0xa4b, 0x4ab, 0xa55b,
  0x56d, 0xb69, 0x5b52, 0xd92, 0xfd25, 0xd25, 0xa4d, 0xb4ad, 0x2b6, 0x5b5,
  0x6da9,
];
const LUNAR_FIRST_YEAR = 1900;
const LUNAR_LAST_YEAR = LUNAR_FIRST_YEAR + KOREAN_LUNAR_TABLE.length - 1;
const LUNAR_EPOCH_MS = Date.UTC(1900, 0, 31);

const getLunarCode = (lunarYear) => (Number.isInteger(lunarYear) ? KOREAN_LUNAR_TABLE[lunarYear - LUNAR_FIRST_YEAR] || 0 : 0);

// 그해의 윤달 번호 (0이면 윤달 없음)
export function getLunarLeapMonth(lunarYear) {
  return getLunarCode(lunarYear) >> 13;
}

// 음력 한 달의 날수 (없는 달이면 0)
export function getLunarMonthDays(lunarYear, lunarMonth, isLeap = false) {
  const code = getLunarCode(lunarYear);
  if (!code || !Number.isInteger(lunarMonth) || lunarMonth < 1 || lunarMonth > 12) return 0;
  const leap = code >> 13;
  if (isLeap && leap !== lunarMonth) return 0;
  const slot = lunarMonth - 1 + (isLeap || (leap && lunarMonth > leap) ? 1 : 0);
  return code & (1 << slot) ? 30 : 29;
}

function getLunarYearDays(lunarYear) {
  const code = getLunarCode(lunarYear);
  const slots = code >> 13 ? 13 : 12;
  let days = 0;
  for (let i = 0; i < slots; i++) days += code & (1 << i) ? 30 : 29;
  return days;
}

// 음력 -> 양력. 없는 30일, 없는 윤달, 표 밖의 해는 null
export function lunarToSolar(lunarYear, lunarMonth, lunarDay, isLeap = false) {
  const monthDays = getLunarMonthDays(lunarYear, lunarMonth, isLeap);
  if (!monthDays || !Number.isInteger(lunarDay) || lunarDay < 1 || lunarDay > monthDays) return null;
  let offset = lunarDay - 1;
  for (let y = LUNAR_FIRST_YEAR; y < lunarYear; y++) offset += getLunarYearDays(y);
  const leap = getLunarLeapMonth(lunarYear);
  for (let m = 1; m < lunarMonth; m++) {
    offset += getLunarMonthDays(lunarYear, m, false);
    if (m === leap) offset += getLunarMonthDays(lunarYear, m, true);
  }
  if (isLeap) offset += getLunarMonthDays(lunarYear, lunarMonth, false);
  const d = new Date(LUNAR_EPOCH_MS + offset * 86400000);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return { dateStr: toDateStr(year, month, day), year, month, day };
}

/* ---------- 생년월일·시각을 숫자로 읽기 ---------- */

export function getAge(birthDateStr, todayStr) {
  const age = Number(todayStr.slice(0, 4)) - Number(birthDateStr.slice(0, 4));
  return todayStr.slice(5) < birthDateStr.slice(5) ? age - 1 : age;
}

// 입력을 [연, 월, 일]로 나눈다. 구분자가 있으면 그 자리대로, 없으면 8자리나 6자리로 읽는다
function splitBirthDigits(src, todayStr, allowAmbiguousSixDigit) {
  if (/[^\d\s.\-/,년월일]/.test(src)) return { status: 'invalid' };
  const groups = src.split(/\D+/).filter(Boolean);
  const pivot = Number(todayStr.slice(2, 4));
  const fullYear = (yy) => (yy <= pivot ? 2000 + yy : 1900 + yy);
  if (groups.length === 3) {
    const [y, m, d] = groups;
    if ((y.length !== 4 && y.length !== 2) || m.length > 2 || d.length > 2) return { status: 'invalid' };
    return { status: 'ok', parts: [y.length === 2 ? fullYear(Number(y)) : Number(y), Number(m), Number(d)] };
  }
  const digits = groups.join('');
  if (!digits || groups.length > 3 || digits.length > 8) return { status: 'invalid' };
  if (groups.length === 2) return { status: 'incomplete' };
  if (digits.length === 8) return { status: 'ok', parts: [digits.slice(0, 4), digits.slice(4, 6), digits.slice(6)].map(Number) };
  if (digits.length !== 6) return { status: 'incomplete' };
  // 19·20으로 시작하는 여섯 자리는 8자리를 치는 중일 수 있어, 입력이 끝났을 때만 여섯 자리로 읽는다
  // (197605 처럼 여섯 자리로는 없는 날짜면 끝났어도 덜 친 것으로 본다)
  const [yy, mm, dd] = [digits.slice(0, 2), digits.slice(2, 4), digits.slice(4)].map(Number);
  const isRealDate = mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31;
  if (/^(19|20)/.test(digits) && !(allowAmbiguousSixDigit && isRealDate)) return { status: 'incomplete' };
  return { status: 'ok', parts: [fullYear(yy), mm, dd] };
}

// status: 'empty' | 'incomplete' | 'invalid' | 'ok'. ok 가 아니면 message 에 이유가 있다
export function parseFlexibleBirthInput(
  raw,
  { calendar = 'solar', isLeap = false, todayStr = getTodayKstStr(), allowAmbiguousSixDigit = false } = {}
) {
  const src = String(raw ?? '').normalize('NFKC').trim();
  const isLunar = calendar === 'lunar';
  const result = {
    status: 'empty',
    message: '생년월일을 숫자로 넣어 주세요.',
    calendar: isLunar ? 'lunar' : 'solar',
    year: null,
    month: null,
    day: null,
    solarDateStr: '',
    lunar: null,
    hasLeapMonthForInput: false,
    age: null,
  };
  if (!src) return result;

  const { status, parts } = splitBirthDigits(src, todayStr, allowAmbiguousSixDigit);
  if (status !== 'ok') {
    result.status = status;
    result.message = '19760512처럼 숫자 여덟 자리로 넣어 주세요.';
    return result;
  }
  const [y, m, d] = parts;
  Object.assign(result, { status: 'invalid', year: y, month: m, day: d });
  const fail = (message) => Object.assign(result, { message });

  const lastYear = Number(todayStr.slice(0, 4));
  if (y < 1900 || y > lastYear) return fail(`태어난 해는 1900년부터 ${lastYear}년까지 넣을 수 있어요.`);
  if (m < 1 || m > 12) return fail('태어난 달은 1월부터 12월까지예요.');

  let solarDateStr;
  if (isLunar) {
    if (y > LUNAR_LAST_YEAR) return fail(`음력은 ${LUNAR_LAST_YEAR}년까지 바꿀 수 있어요.`);
    result.hasLeapMonthForInput = getLunarLeapMonth(y) === m;
    const monthDays = getLunarMonthDays(y, m, isLeap);
    if (!monthDays) return fail(`${y}년에는 윤${m}월이 없어요.`);
    if (d < 1 || d > monthDays) return fail(`음력 ${y}년 ${isLeap ? '윤' : ''}${m}월은 ${monthDays}일까지예요.`);
    solarDateStr = lunarToSolar(y, m, d, isLeap).dateStr;
    result.lunar = { year: y, month: m, day: d, isLeap: Boolean(isLeap) };
  } else {
    const monthDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (d < 1 || d > monthDays) return fail(`${y}년 ${m}월은 ${monthDays}일까지예요.`);
    solarDateStr = toDateStr(y, m, d);
  }
  if (solarDateStr > todayStr) return fail('아직 오지 않은 날짜예요. 태어난 해를 확인해 주세요.');
  return Object.assign(result, { status: 'ok', message: '', solarDateStr, age: getAge(solarDateStr, todayStr) });
}

// '1430', '14:30', '930', '0905', '14시 30분' -> { hour, minute, timeStr }. 읽을 수 없으면 null
export function parseFlexibleTimeInput(raw) {
  const src = String(raw ?? '').normalize('NFKC').trim();
  if (!src || /[^\d\s:.시분]/.test(src)) return null;
  const groups = src.split(/\D+/).filter(Boolean);
  let hour;
  let minute;
  if (groups.length === 2 && groups[0].length <= 2 && groups[1].length <= 2) {
    [hour, minute] = groups.map(Number);
  } else if (groups.length === 1 && (groups[0].length === 3 || groups[0].length === 4)) {
    hour = Number(groups[0].slice(0, -2));
    minute = Number(groups[0].slice(-2));
  } else {
    return null;
  }
  if (hour > 23 || minute > 59) return null;
  return { hour, minute, timeStr: `${pad2(hour)}:${pad2(minute)}` };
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

/* ---------- 태양시와 12시진 ---------- */

// 시계 시각을 그 도시의 태양시로 바꿀 때 더할 분. 서머타임과 경도 차이를 나눠서 돌려준다
function getSolarOffset(year, month, day, hour, minute, city) {
  if (city.lon === null) return { meridian: 135, dstMinutes: 0, lonMinutes: 0 };
  const meridian = getKoreaStandardMeridian(year, month, day, hour, minute);
  return {
    meridian,
    dstMinutes: isKoreaDst(year, month, day, hour, minute) ? -60 : 0,
    lonMinutes: Math.round((city.lon - meridian) * 4),
  };
}

const toHourBranch = (totalMinutes) => Math.floor(mod(totalMinutes + 60, 1440) / 120);
const toClockStr = (totalMinutes) => `${pad2(Math.floor(mod(totalMinutes, 1440) / 60))}:${pad2(mod(totalMinutes, 60))}`;
const SHIJIN_MOODS = ['한밤중', '깊은 밤', '새벽', '이른 아침', '아침', '늦은 아침', '한낮', '이른 오후', '늦은 오후', '해 질 녘', '저녁', '늦은 저녁'];

// 태어난 날과 도시에 맞춘 12시진 버튼 13개. 자시는 태어난 날짜의 자정 전과 자정 후로 나눈다.
// 시각은 그날 실제 벽시계에 찍히던 시각이다(서머타임과 옛 표준시 포함).
export function getShijinSlots(dateStr, birthCityId = 'seoul') {
  const p = parseDateStr(dateStr);
  if (!p) return [];
  const city = CITIES.find((c) => c.id === birthCityId) || CITIES[0];
  const make = (hourBranchIdx, isNightZi) => ({
    key: `${hourBranchIdx}${isNightZi ? 'n' : ''}`,
    hourBranchIdx,
    isNightZi,
    name: `${BRANCHES[hourBranchIdx]}시`,
    label: hourBranchIdx === 0 ? `자정 ${isNightZi ? '전' : '후'} 자시` : `${BRANCHES[hourBranchIdx]}시`,
    mood: hourBranchIdx === 0 ? `자정 ${isNightZi ? '직전' : '직후'}` : SHIJIN_MOODS[hourBranchIdx],
    from: null,
    to: null,
    isNextDay: false, // 서머타임 때는 해가 정한 자정 전 자시가 다음 날 시계로 넘어간다
  });
  const slots = [...BRANCHES.map((_, b) => make(b, false)), make(0, true)];
  const put = (slot, minute) => {
    if (slot.from === null) slot.from = minute;
    slot.to = minute;
  };

  const last = slots[12];
  for (let minute = 0; minute < 1440 + 180; minute++) {
    const isNextDay = minute >= 1440;
    if (isNextDay && last.from !== null && !last.isNextDay) break;
    const date = isNextDay ? shiftDateStr(dateStr, 1) : dateStr;
    const [y, m, d] = date.split('-').map(Number);
    const clock = minute % 1440;
    const { dstMinutes, lonMinutes } = getSolarOffset(y, m, d, Math.floor(clock / 60), clock % 60, city);
    const branch = toHourBranch(clock + dstMinutes + lonMinutes);
    if (isNextDay) {
      if (branch === 0 && clock + dstMinutes + lonMinutes < 0) {
        last.isNextDay = true;
        put(last, minute);
      }
      continue;
    }
    if (branch === 0) put(clock < 720 ? slots[0] : last, minute);
    else if (!(branch === 11 && clock < 720)) put(slots[branch], minute);
  }
  return slots.map((s) => {
    const startStr = toClockStr(s.from);
    const endStr = toClockStr(s.to);
    return { ...s, startStr, endStr, rangeText: `${s.isNextDay ? '다음 날 ' : ''}${startStr}~${endStr}` };
  });
}

// 연주·월주·일주·시주 계산.
// 시각은 셋 중 하나로 받는다: 시계 시각(timeStr 또는 hour·minute, 태양시로 보정), 12시진 버튼(hourBranchIdx, 보정 없음), 모름.
export function calculateSaju({
  dateStr,
  timeStr = '',
  hour = null,
  minute = 0,
  hourBranchIdx = null,
  isNightZi = false,
  birthCityId = 'seoul',
  currentCityId = '',
  name = '',
}) {
  const parsed = parseDateStr(dateStr);
  if (!parsed) throw new Error('올바른 생년월일(YYYY-MM-DD, 1900~2100년)을 입력해 주세요.');

  const birthCity = CITIES.find((c) => c.id === birthCityId) || CITIES[0];
  const currentCity = CITIES.find((c) => c.id === currentCityId) || null;
  const isKoreaBirth = birthCity.lon !== null;
  const notes = [];

  // 시진 버튼으로 고른 시각은 이미 태양시 기준이라 다시 보정하지 않는다
  const slotIdx = Number.isInteger(hourBranchIdx) && hourBranchIdx >= 0 && hourBranchIdx <= 11 ? hourBranchIdx : null;
  const slotIsNightZi = slotIdx === 0 && isNightZi === true;

  let hasTime = slotIdx !== null;
  let rawHour = 12;
  let rawMin = 0;
  if (slotIdx === null) {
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
  }
  const hasClockTime = hasTime && slotIdx === null;

  const offset = getSolarOffset(parsed.year, parsed.month, parsed.day, rawHour, rawMin, birthCity);
  const dstMinutes = hasClockTime ? offset.dstMinutes : 0;
  const solarMinutesOffset = hasClockTime ? offset.lonMinutes : 0;
  if (dstMinutes) notes.push(`${parsed.year}년 서머타임 -60분 보정`);
  if (solarMinutesOffset) notes.push(`${birthCity.name} 진태양시 ${solarMinutesOffset > 0 ? '+' : ''}${solarMinutesOffset}분 보정`);
  if (!isKoreaBirth) notes.push('해외 출생은 한국 시각 기준으로 절기를 비교하므로 절기 경계일엔 오차가 있을 수 있어요');

  const birthMidnightMs = Date.UTC(parsed.year, parsed.month - 1, parsed.day);
  const rawTotalMin = rawHour * 60 + rawMin;
  let jdUtc;
  let solarTotalMin; // 태어난 날짜 0시부터 잰 태양시(분). 음수면 전날, 1440 이상이면 다음 날
  if (slotIdx !== null) {
    solarTotalMin = slotIdx === 0 ? (slotIsNightZi ? 1410 : 30) : slotIdx * 120; // 고른 시진의 한가운데
    jdUtc = (birthMidnightMs + (solarTotalMin - (birthCity.lon ?? 135) * 4) * 60000) / 86400000 + 2440587.5;
  } else {
    solarTotalMin = rawTotalMin + dstMinutes + solarMinutesOffset;
    jdUtc = (birthMidnightMs + (rawTotalMin - offset.meridian * 4 + dstMinutes) * 60000) / 86400000 + 2440587.5;
  }

  const adjDate = new Date(birthMidnightMs + solarTotalMin * 60000);
  const adjYear = adjDate.getUTCFullYear();
  const adjMonth = adjDate.getUTCMonth() + 1;
  const adjDay = adjDate.getUTCDate();
  const adjHour = adjDate.getUTCHours();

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
    const stemBaseDay = adjHour === 23 ? mod(dayPillar.stemIdx + 1, 10) : dayPillar.stemIdx;
    const branchIdx = toHourBranch(solarTotalMin);
    const hourStemIdx = mod((stemBaseDay % 5) * 2 + branchIdx, 10);
    hourPillar = formatPillar(stemBranchToIdx(hourStemIdx, branchIdx));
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
      timeStr: hasClockTime ? toClockStr(rawTotalMin) : '',
      hasTime,
      hour: hasClockTime ? rawHour : null,
      minute: hasClockTime ? rawMin : 0,
      hourBranchIdx: slotIdx,
      isNightZi: slotIsNightZi,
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
    birthYear: parsed.year,
    birthJdUtc: jdUtc,
    // 시계 시각과 태양시가 시주·일주를 바꿨는지 화면에서 설명할 때 쓴다 (시진 버튼과 모름은 null·false)
    clockHourBranchIdx: hasClockTime ? toHourBranch(rawTotalMin) : null,
    solarHourBranchIdx: hasClockTime ? toHourBranch(solarTotalMin) : null,
    solarTimeStr: hasClockTime ? toClockStr(solarTotalMin) : '',
    dstApplied: dstMinutes !== 0,
    dayShiftedBySolarTime: hasClockTime && (solarTotalMin < 0 || solarTotalMin >= 1440),
    clockDayPillar: formatPillar(getDayPillarIdx(parsed.year, parsed.month, parsed.day)),
  };
}

/* ---------- 십신 분포와 힘의 크기 ---------- */

// 지장간: [천간, 비율]. 본기 하나만 있는 지지는 비율이 1 이다
const HIDDEN_STEMS = [
  [[9, 1]], [[5, 0.6], [9, 0.25], [7, 0.15]], [[0, 0.6], [2, 0.25], [4, 0.15]], [[1, 1]], [[4, 0.6], [1, 0.25], [9, 0.15]], [[2, 0.6], [6, 0.25], [4, 0.15]],
  [[3, 0.7], [5, 0.3]], [[5, 0.6], [3, 0.25], [1, 0.15]], [[6, 0.6], [8, 0.25], [4, 0.15]], [[7, 1]], [[4, 0.6], [7, 0.25], [3, 0.15]], [[8, 0.7], [0, 0.3]],
];
const BRANCH_POWER = [1, 3, 1.5, 1]; // 해, 달, 날, 시. 태어난 달이 가장 크다
const STRONG_MIN = 0.5;

// 나(일간)를 뺀 글자들을 십신 묶음 [비겁, 식상, 재성, 관성, 인성] 비율로 나눈다. 풀이를 고르는 데만 쓰고 화면에는 내지 않는다
export function analyzeChart(saju) {
  const me = saju.dayPillar.stemIdx;
  const pillars = [saju.yearPillar, saju.monthPillar, saju.dayPillar, saju.hourPillar];
  const power = [0, 0, 0, 0, 0];
  pillars.forEach((p, i) => {
    if (!p) return;
    if (i !== 2) power[getTenGod(me, p.stemIdx).groupIdx] += 1;
    for (const [stem, share] of HIDDEN_STEMS[p.branchIdx]) power[getTenGod(me, stem).groupIdx] += BRANCH_POWER[i] * share;
  });
  const total = power.reduce((a, b) => a + b, 0);
  const share = power.map((x) => x / total);
  const monthGod = getTenGod(me, BRANCH_MAIN_STEM[saju.monthPillar.branchIdx]);
  const dayGod = getTenGod(me, BRANCH_MAIN_STEM[saju.dayPillar.branchIdx]);
  const top = Math.max(...share);
  const topGroup = top - share[monthGod.groupIdx] < 0.001 ? monthGod.groupIdx : share.indexOf(top); // 같으면 태어난 달을 따른다
  return { share, isStrong: share[0] + share[4] >= STRONG_MIN, topGroup, monthGod, dayGod };
}

/* ---------- 10년 대운 ---------- */

// 양년생 남성과 음년생 여성은 순행, 나머지는 역행.
// 출생 시각에서 다음(역행이면 이전) 절입까지의 날수를 3으로 나눠 시작 나이를 정하고, 월주에서 한 칸씩 옮긴다.
// 연도는 시작 나이를 세는나이로 보고 매긴 '무렵' 값이다. endYear 는 다음 대운이 시작되는 해다.
export function calculateDaewun(saju, gender, targetDateStr) {
  const target = parseDateStr(targetDateStr);
  if (!saju || !target || (gender !== 'M' && gender !== 'F')) return null;

  const isYangYear = saju.yearPillar.stemIdx % 2 === 0;
  const forward = isYangYear === (gender === 'M');
  const y = saju.birthYear;
  const terms = [y - 1, y, y + 1].flatMap(getYearJieqiList).map((t) => t.jdUtc).sort((a, b) => a - b);
  const birth = saju.birthJdUtc;
  const boundary = forward ? terms.find((jd) => jd > birth) : terms.findLast((jd) => jd <= birth);
  const daysDiff = Math.abs(boundary - birth);
  const startAge = Math.max(1, Math.min(10, Math.round(daysDiff / 3)));

  const dayStem = saju.dayPillar.stemIdx;
  // 힘을 채워야 하는 사주에는 비겁·인성이, 힘이 넉넉한 사주에는 식상·재성·관성이 잘 맞는다
  const { isStrong } = analyzeChart(saju);
  const isHelpful = (god) => (god.groupIdx === 0 || god.groupIdx === 4) !== isStrong;
  const periods = Array.from({ length: 8 }, (_, i) => {
    const pillar = formatPillar(saju.monthPillar.idx + (forward ? i + 1 : -(i + 1)));
    const skyGod = getTenGod(dayStem, pillar.stemIdx);
    const groundGod = getTenGod(dayStem, BRANCH_MAIN_STEM[pillar.branchIdx]);
    const startYear = y + startAge - 1 + i * 10;
    return {
      index: i,
      pillar,
      startAge: startAge + i * 10,
      endAge: startAge + i * 10 + 9,
      startYear,
      endYear: startYear + 10,
      isCurrent: target.year >= startYear && target.year < startYear + 10,
      skyGod,
      groundGod,
      theme: DAEWUN_THEMES[skyGod.groupIdx][groundGod.groupIdx],
      body: DECADE_BODY[skyGod.groupIdx][groundGod.groupIdx],
      pace: DECADE_PACE[['slow', 'mixed', 'push'][Number(isHelpful(skyGod)) + Number(isHelpful(groundGod))]],
    };
  });

  const currentIndex = periods.findIndex((p) => p.isCurrent);
  const phase = currentIndex >= 0 ? 'current' : target.year < periods[0].startYear ? 'before' : 'after';
  return {
    gender,
    forward,
    daysDiff,
    startAge,
    periods,
    phase,
    currentIndex,
    current: periods[currentIndex] || null,
    next: phase === 'before' ? periods[0] : periods[currentIndex + 1] && currentIndex >= 0 ? periods[currentIndex + 1] : null,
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

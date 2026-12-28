// 공유용 포스터 PNG(1080×1350, 4:5) 4종과 개인정보(생년월일·이름) 없는 공유 링크·텍스트 생성기

import { FLOW_SYMBOLS, SEAL_GLYPH, STEM_SYMBOLS } from './symbols.js';

const DISPLAY = '"Gowun Batang", "Noto Serif KR", AppleMyungjo, "Nanum Myeongjo", Batang, serif';
const HANJA = '"Noto Serif KR", AppleMyungjo, "Songti SC", serif';
const SANS = '"Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
const MONO = '"IBM Plex Mono", ui-monospace, Menlo, "Pretendard Variable", "Apple SD Gothic Neo", monospace';

export const CARD_W = 1080;
export const CARD_H = 1350;
const EDGE = 100; // 글이 시작되는 왼쪽 선
const INNER = CARD_W - EDGE * 2;

const C = {
  paper: '#F4EFE6',
  leaf: '#FBF9F4',
  ink: '#1A1612',
  ink2: '#5B534A',
  rule: 'rgba(26, 22, 18, 0.22)',
  seal: '#B83B2A',
  목: '#265943',
  화: '#B83B2A',
  토: '#8F6225',
  금: '#485360',
  수: '#224160',
};
const FLOW_COLOR = { rise: C.화, steady: C.목, rest: C.수 };

// 줄바꿈 유틸: 끝까지 정확히 줄을 나눈 뒤 maxLines 초과 시에만 마지막 줄에 말줄임(…) 처리
export function wrapKoreanLines(ctx, text, maxWidth, maxLines = 4) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const allLines = [];

  for (const para of raw.split('\n')) {
    let line = '';
    const tokens = para.split(/([ \t]+)/);
    for (const token of tokens) {
      if (!token) continue;
      if (ctx.measureText(line + token).width <= maxWidth) {
        line += token;
        continue;
      }
      if (line.trim()) {
        allLines.push(line.trimEnd());
        line = '';
      }
      // 단일 토큰이 maxWidth보다 길면 글자 단위로 분할
      const trimmedTok = token.trimStart();
      for (const ch of trimmedTok) {
        if (ctx.measureText(line + ch).width > maxWidth && line.length > 0) {
          allLines.push(line.trimEnd());
          line = ch;
        } else {
          line += ch;
        }
      }
    }
    if (line.trim()) allLines.push(line.trimEnd());
  }

  if (allLines.length <= maxLines) return allLines;

  const clipped = allLines.slice(0, maxLines);
  let last = clipped[maxLines - 1];
  while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
    last = last.slice(0, -1).trimEnd();
  }
  clipped[maxLines - 1] = `${last}…`;
  return clipped;
}

// CSS text-wrap: balance 와 같은 효과: 줄 수를 늘리지 않는 가장 좁은 폭으로 다시 나눈다
export function balanceKoreanLines(ctx, text, maxWidth, maxLines = 4) {
  const base = wrapKoreanLines(ctx, text, maxWidth, 99);
  if (base.length < 2 || base.length > maxLines) return wrapKoreanLines(ctx, text, maxWidth, maxLines);
  const widest = Math.max(...String(text).split(/[ \t\n]+/).map((w) => ctx.measureText(w).width));
  let lo = Math.min(widest, maxWidth);
  let hi = maxWidth;
  while (hi - lo > 4) {
    const mid = (lo + hi) / 2;
    if (wrapKoreanLines(ctx, text, mid, 99).length <= base.length) hi = mid;
    else lo = mid;
  }
  return wrapKoreanLines(ctx, text, hi, maxLines);
}

/* ---------- 그리기 도우미 ---------- */

function setFont(ctx, size, family = SANS, weight = 400, tracking = 0) {
  ctx.font = `${weight} ${size}px ${family}`;
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${(size * tracking).toFixed(2)}px`;
}

function text(ctx, str, x, y, { size, family, weight, tracking, color = C.ink, align = 'left', max = 0 }) {
  let s = size;
  setFont(ctx, s, family, weight, tracking);
  while (max && s > size * 0.6 && ctx.measureText(str).width > max) {
    s -= 1;
    setFont(ctx, s, family, weight, tracking);
  }
  ctx.fillStyle = color;
  ctx.textAlign = align;
  ctx.fillText(str, x, y);
  const { width } = ctx.measureText(str);
  ctx.textAlign = 'left';
  return width;
}

function paragraph(ctx, str, x, y, { size, family = SANS, weight = 400, tracking = 0, color = C.ink, width, lines = 3, leading = 1.45, align = 'left', balance = false }) {
  setFont(ctx, size, family, weight, tracking);
  const rows = (balance ? balanceKoreanLines : wrapKoreanLines)(ctx, str, width, lines);
  ctx.fillStyle = color;
  ctx.textAlign = align;
  rows.forEach((row, i) => ctx.fillText(row, x, y + i * size * leading));
  ctx.textAlign = 'left';
  return y + (rows.length - 1) * size * leading;
}

// 큰 문구: 주어진 상자 안에 들어가는 가장 큰 크기를 찾아 세로 가운데에 놓는다
function bigQuote(ctx, str, { x, top, height, width, max, min, lines, align = 'left' }) {
  const leading = 1.26;
  let size = max;
  let rows = [];
  for (; size >= min; size -= 2) {
    setFont(ctx, size, DISPLAY, 700, -0.05);
    rows = balanceKoreanLines(ctx, str, width, lines);
    if (rows.length * size * leading <= height && !rows[rows.length - 1].endsWith('…')) break;
  }
  const block = (rows.length - 1) * size * leading;
  const first = top + (height - block) / 2 + size * 0.36;
  ctx.fillStyle = C.ink;
  ctx.textAlign = align;
  rows.forEach((row, i) => ctx.fillText(row, x, first + i * size * leading));
  ctx.textAlign = 'left';
}

function line(ctx, x1, y1, x2, y2, { color = C.ink, width = 1.5, dash = [] } = {}) {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(dash);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function symbol(ctx, d, grid, x, y, size, color, weight = 3) {
  const k = size / grid;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(k, k);
  ctx.strokeStyle = color;
  ctx.lineWidth = weight / k;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.stroke(new Path2D(d));
  ctx.restore();
}

function sheet() {
  const canvas = document.createElement('canvas');
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  const ctx = canvas.getContext('2d');
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = C.paper;
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.fillStyle = C.leaf;
  ctx.fillRect(48, 48, CARD_W - 96, CARD_H - 96);
  ctx.strokeStyle = C.ink;
  ctx.lineWidth = 2;
  ctx.strokeRect(48, 48, CARD_W - 96, CARD_H - 96);
  ctx.lineWidth = 1;
  ctx.strokeRect(58.5, 58.5, CARD_W - 117, CARD_H - 117);
  return { canvas, ctx };
}

function masthead(ctx, dateStr, weather) {
  ctx.fillStyle = C.seal;
  ctx.fillRect(EDGE, 98, 54, 54);
  ctx.save();
  ctx.translate(EDGE, 98);
  ctx.scale(54 / 24, 54 / 24);
  ctx.strokeStyle = C.leaf;
  ctx.lineWidth = 1.8;
  ctx.stroke(new Path2D(SEAL_GLYPH));
  ctx.restore();
  text(ctx, '오늘의 럭키', EDGE + 72, 138, { size: 38, family: DISPLAY, weight: 700, tracking: -0.03 });
  text(ctx, dateStr.replaceAll('-', '.'), CARD_W - EDGE, 120, { size: 25, family: MONO, weight: 500, align: 'right' });
  text(ctx, weather.title, CARD_W - EDGE, 154, { size: 24, color: C.ink2, align: 'right' });
  line(ctx, EDGE, 180, CARD_W - EDGE, 180, { width: 2 });
  line(ctx, EDGE, 187, CARD_W - EDGE, 187, { width: 1 });
}

function footer(ctx, left, right) {
  line(ctx, EDGE, 1222, CARD_W - EDGE, 1222, { width: 1, color: C.rule });
  text(ctx, left, EDGE, 1262, { size: 24, color: C.ink2 });
  text(ctx, right, CARD_W - EDGE, 1262, { size: 23, family: MONO, color: C.ink2, align: 'right' });
}

function drawFlowTag(ctx, flow, label, x, y, size = 32) {
  symbol(ctx, FLOW_SYMBOLS[flow], 24, x, y - size * 0.95, size * 1.2, FLOW_COLOR[flow], 3);
  text(ctx, label, x + size * 1.45, y, { size, weight: 700, color: FLOW_COLOR[flow] });
}

// 한글 웹폰트는 글자 묶음별로 나뉘어 있어, 카드에 쓸 글자를 넘겨 필요한 묶음을 먼저 받는다.
// 네트워크가 없거나 느리면 2.5초 뒤 시스템 글꼴로 그린다.
export async function ensureCardFonts(sample) {
  if (typeof document === 'undefined' || !document.fonts || !document.fonts.load) return;
  const str = `${sample}오늘의 럭키0123456789.×`;
  const jobs = [
    document.fonts.load('700 40px "Gowun Batang"', str),
    document.fonts.load('700 40px "Noto Serif KR"', str),
    document.fonts.load('500 24px "IBM Plex Mono"', '0123456789.-'),
    document.fonts.load('400 24px "IBM Plex Mono"', '0123456789.-'),
    document.fonts.load('400 28px "Pretendard Variable"', str),
    document.fonts.load('700 28px "Pretendard Variable"', str),
  ];
  await Promise.race([Promise.allSettled(jobs), new Promise((resolve) => setTimeout(resolve, 2500))]);
}

/* ---------- 1. 오늘 대운이 든 사주 포스터 ---------- */

export function renderSpotlightPosterCanvas(spotlight) {
  const { canvas, ctx } = sheet();
  const { stem } = spotlight;
  masthead(ctx, spotlight.dateStr, spotlight.weather);

  // 주인공: 오행 색으로 채운 판 위에 이름과 심볼
  const top = 214;
  const height = 424;
  const left = EDGE + 40;
  ctx.fillStyle = C[stem.element];
  ctx.fillRect(EDGE, top, INNER, height);
  symbol(ctx, STEM_SYMBOLS[stem.stemIdx], 48, CARD_W - EDGE - 40 - 316, top + 42, 316, C.leaf, 6);
  ctx.fillStyle = C.leaf;
  ctx.fillRect(left, top + 40, 330, 62);
  text(ctx, '오늘 대운이 든 사주', left + 165, top + 82, { size: 32, weight: 700, color: C.ink, align: 'center', max: 300 });
  if (spotlight.hasGuiin) text(ctx, '귀인 오는 날', left, top + 150, { size: 30, weight: 700, color: C.leaf });
  text(ctx, stem.name, left - 4, top + 316, { size: 156, family: DISPLAY, weight: 700, tracking: -0.07, color: C.leaf, max: 500 });
  text(ctx, `${stem.hanja} · ${stem.plainElement} 기질`, left, top + 378, { size: 34, family: `${HANJA.split(',')[0]}, ${SANS}`, weight: 500, color: C.leaf });

  bigQuote(ctx, spotlight.headline, { x: EDGE, top: 656, height: 190, width: INNER, max: 78, min: 50, lines: 2 });
  paragraph(ctx, `${spotlight.story} ${spotlight.help}`, EDGE, 896, { size: 33, width: INNER, lines: 4, leading: 1.5 });

  // 궁금증을 남기는 마지막 줄
  ctx.fillStyle = C.seal;
  ctx.fillRect(EDGE, 1084, INNER, 112);
  text(ctx, spotlight.hook, CARD_W / 2, 1156, { size: 44, family: DISPLAY, weight: 700, tracking: -0.04, color: C.leaf, align: 'center', max: INNER - 60 });

  footer(ctx, '여기서 대운은 하루짜리 큰 운이에요', spotlight.todayPillar.hanja);
  return canvas;
}

/* ---------- 2. 내 오늘의 운세 카드 ---------- */

export function renderPersonalCardCanvas(fortune, { includeNickname = false } = {}) {
  const { canvas, ctx } = sheet();
  const { daily, saju } = fortune;
  const elColor = C[daily.stem.element];
  masthead(ctx, daily.dateStr, daily.weather);

  // 누구의 카드인가
  symbol(ctx, STEM_SYMBOLS[daily.stem.stemIdx], 48, CARD_W - EDGE - 196, 222, 196, elColor, 4);
  drawFlowTag(ctx, daily.flow, daily.flowLabel, EDGE, 262, 34);
  const nick = includeNickname && saju.input.name ? saju.input.name : '';
  text(ctx, daily.profile.alias, EDGE, 334, { size: 58, family: DISPLAY, weight: 700, tracking: -0.045, max: INNER - 230 });
  const kindW = text(ctx, `${daily.stem.name}, ${daily.stem.plainElement} 기질`, EDGE, 386, { size: 28, weight: 600, color: elColor });
  text(ctx, nick ? `${nick}의 카드` : `${daily.pillar.name} 일주`, EDGE + kindW + 22, 386, { size: 26, color: C.ink2, max: INNER - 230 - kindW });

  // 한 줄
  bigQuote(ctx, daily.headline, { x: EDGE, top: 430, height: 350, width: INNER, max: 98, min: 54, lines: 4 });

  // 절취선
  const cut = 822;
  line(ctx, 80, cut, CARD_W - 80, cut, { dash: [10, 9], width: 2 });
  for (const [x, a, b] of [[48, -Math.PI / 2, Math.PI / 2], [CARD_W - 48, Math.PI / 2, (Math.PI * 3) / 2]]) {
    ctx.beginPath();
    ctx.arc(x, cut, 25, a, b);
    ctx.fillStyle = C.paper;
    ctx.fill();
    ctx.fillRect(x - 13, cut - 25, 26, 50);
    ctx.beginPath();
    ctx.arc(x, cut, 25, a, b);
    ctx.strokeStyle = C.ink;
    ctx.lineWidth = 2;
    ctx.stroke();
  }

  // 조심할 점과 대처법
  const half = INNER / 2;
  text(ctx, '조심할 점', EDGE, 890, { size: 26, weight: 700, color: C.화 });
  paragraph(ctx, daily.caution.watch, EDGE, 932, { size: 28, width: half - 40, lines: 3, balance: true });
  line(ctx, EDGE + half, 866, EDGE + half, 1022, { width: 1, color: C.rule });
  text(ctx, '바로 해 볼 대처법', EDGE + half + 36, 890, { size: 26, weight: 700, color: C.목 });
  paragraph(ctx, daily.caution.fix, EDGE + half + 36, 932, { size: 28, width: half - 40, lines: 3, balance: true });

  // 행운 요소
  line(ctx, EDGE, 1056, CARD_W - EDGE, 1056, { width: 1.5 });
  const col = INNER / 3;
  const cells = ['행운 색', '행운 숫자', '행운 아이템'];
  cells.forEach((label, i) => {
    const x = EDGE + i * col + (i ? 30 : 0);
    if (i) line(ctx, EDGE + i * col, 1076, EDGE + i * col, 1196, { width: 1, color: C.rule });
    text(ctx, label, x, 1100, { size: 24, color: C.ink2 });
  });
  ctx.fillStyle = daily.color.hex;
  ctx.fillRect(EDGE, 1124, 72, 64);
  ctx.strokeStyle = C.rule;
  ctx.lineWidth = 1;
  ctx.strokeRect(EDGE, 1124, 72, 64);
  text(ctx, daily.color.name, EDGE + 90, 1167, { size: 32, weight: 600, max: col - 110 });
  text(ctx, daily.numbers.join(', '), EDGE + col + 30, 1175, { size: 54, family: DISPLAY, weight: 700, tracking: -0.02, max: col - 50 });
  text(ctx, daily.item, EDGE + col * 2 + 30, 1167, { size: 32, weight: 600, max: col - 34 });

  footer(ctx, '태어난 날의 기질로 읽는 하루', `No. ${daily.issueNo}`);
  return canvas;
}

/* ---------- 3. 오늘의 10기질 포스터 ---------- */

export function renderStemBoardCanvas(board) {
  const { canvas, ctx } = sheet();
  masthead(ctx, board.dateStr, board.weather);

  text(ctx, '열 가지 기질의 오늘', EDGE, 268, { size: 66, family: DISPLAY, weight: 700, tracking: -0.055, max: INNER });
  paragraph(ctx, board.weather.groundDescription, EDGE, 318, { size: 26, color: C.ink2, width: INNER, lines: 1 });

  const rowH = 66;
  let y = 346;
  for (const g of board.groups) {
    const color = FLOW_COLOR[g.flow];
    line(ctx, EDGE, y, CARD_W - EDGE, y, { width: 2 });
    drawFlowTag(ctx, g.flow, g.label, EDGE, y + 38, 27);
    y += 52;
    g.items.forEach((s, i) => {
      if (g.flow === 'rise') {
        ctx.fillStyle = color;
        ctx.fillRect(EDGE, y + 1, INNER, rowH - (i === g.items.length - 1 ? 1 : 0));
      }
      if (i) line(ctx, EDGE, y, CARD_W - EDGE, y, { width: 1, color: g.flow === 'rise' ? 'rgba(251, 249, 244, 0.4)' : C.rule });
      const on = g.flow === 'rise' ? C.leaf : C.ink;
      const pad = g.flow === 'rise' ? 14 : 0;
      symbol(ctx, STEM_SYMBOLS[s.stemIdx], 48, EDGE + pad, y + 8, 50, g.flow === 'rise' ? C.leaf : C[s.element], 2.4);
      const w = text(ctx, s.name, EDGE + 82, y + 44, { size: 32, family: DISPLAY, weight: 700, tracking: -0.03, color: on });
      text(ctx, s.hanja, EDGE + 82 + w + 12, y + 43, { size: 23, family: HANJA, weight: 500, color: g.flow === 'rise' ? C.leaf : C.ink2 });
      text(ctx, s.scene, CARD_W - EDGE - pad, y + 43, { size: 27, color: on, align: 'right', max: 570 });
      y += rowH;
    });
    y += 14;
  }

  footer(ctx, '내 기질은 태어난 날로 정해져요', board.todayPillar.hanja);
  return canvas;
}

/* ---------- 4. 오늘 둘의 합 카드 ---------- */

export function renderCompatCardCanvas(compat, { includeNickname = false } = {}) {
  const { canvas, ctx } = sheet();
  const { personA: a, personB: b } = compat;
  masthead(ctx, compat.todayDateStr, compat.weather);

  const mid = CARD_W / 2;
  const r = 138;
  [[a, mid - 112], [b, mid + 112]].forEach(([p, cx]) => {
    const color = C[p.stem.element];
    ctx.beginPath();
    ctx.arc(cx, 372, r, 0, Math.PI * 2);
    ctx.strokeStyle = color;
    ctx.lineWidth = 3;
    ctx.stroke();
  });
  symbol(ctx, STEM_SYMBOLS[a.stem.stemIdx], 48, mid - 146 - 68, 304, 136, C[a.stem.element], 3.6);
  symbol(ctx, STEM_SYMBOLS[b.stem.stemIdx], 48, mid + 146 - 68, 304, 136, C[b.stem.element], 3.6);

  text(ctx, compat.keyword, mid, 632, { size: 98, family: DISPLAY, weight: 700, tracking: -0.06, align: 'center', max: INNER });
  text(ctx, `${a.profile.alias} × ${b.profile.alias}`, mid, 692, { size: 31, weight: 600, align: 'center', max: INNER });
  const sub = includeNickname ? `${a.name}, ${b.name}` : `${a.stem.name}${a.stem.name === b.stem.name ? ' 둘' : `, ${b.stem.name}`}`;
  text(ctx, sub, mid, 734, { size: 26, color: C.ink2, align: 'center', max: INNER });

  line(ctx, EDGE, 774, CARD_W - EDGE, 774, { dash: [10, 9], width: 2 });
  bigQuote(ctx, compat.headline, { x: mid, top: 790, height: 190, width: INNER, max: 62, min: 40, lines: 3, align: 'center' });
  line(ctx, EDGE, 996, CARD_W - EDGE, 996, { width: 1, color: C.rule });
  paragraph(ctx, compat.elementNote, EDGE, 1040, { size: 27, color: C.ink2, width: INNER, lines: 1 });
  text(ctx, '오늘 같이 해 볼 일', EDGE, 1102, { size: 26, weight: 700, color: C.목 });
  paragraph(ctx, compat.togetherTip, EDGE, 1146, { size: 31, weight: 600, width: INNER, lines: 2, balance: true });

  footer(ctx, '태어난 날의 기질로 보는 두 사람', compat.todayPillar.hanja);
  return canvas;
}

/* ---------- 공유 링크와 텍스트 ---------- */

// 생년월일과 이름은 절대 넣지 않는다 (60유형 번호와 날짜만)
export function buildSafeShareUrl({ pillarIdx = null, dateStr = '', baseHref }) {
  try {
    const rawBase = baseHref || (typeof window !== 'undefined' ? window.location.href : 'https://example.com/');
    const url = new URL(rawBase);
    url.search = '';
    url.hash = '';
    if (Number.isInteger(pillarIdx)) {
      url.searchParams.set('v', '60');
      url.searchParams.set('p', String(pillarIdx));
      url.searchParams.set('d', dateStr);
    }
    return url.toString();
  } catch {
    return '';
  }
}

const withLink = (lines, label, url) => (url && /^https?:/i.test(url) ? [...lines, '', `${label} ${url}`] : lines);

// SNS 용 기본 텍스트: 오늘 대운이 든 사주 + 열 가지 기질의 흐름 요약
export function buildSpotlightShareText(spotlight, board = null, shareUrl = '') {
  const { stem } = spotlight;
  const lines = [
    `${spotlight.dateStr.replaceAll('-', '.')} 오늘 대운이 든 사주: ${stem.name}(${stem.stem})`,
    spotlight.headline,
    '',
    `${spotlight.story} ${spotlight.help}`,
    '',
    `이런 사람이에요: ${spotlight.person}`,
  ];
  if (board) lines.push('', ...board.groups.map((g) => `${g.label}: ${g.items.map((s) => s.name).join(', ')}`));
  lines.push('', spotlight.hook);
  return withLink(lines, '내 사주에도 대운이 들었나 보기:', shareUrl).join('\n');
}

// 오늘의 10기질 전체 텍스트
export function buildBoardShareText(board, shareUrl = '') {
  const lines = [`${board.dateStr.replaceAll('-', '.')} 오늘은 ${board.weather.title}`, board.weather.description];
  for (const g of board.groups) {
    lines.push('', `[${g.label}]`, ...g.items.map((s) => `${s.name}(${s.stem}): ${s.scene}`));
  }
  lines.push('', '내 기질은 태어난 날로 정해져요.');
  return withLink(lines, '내 기질 찾기:', shareUrl).join('\n');
}

export function buildMyShareText(fortune, shareUrl = '', { includeNickname = false } = {}) {
  const { daily, saju } = fortune;
  const owner = includeNickname && saju.input.name ? `${saju.input.name}, ` : '';
  const lines = [
    `${daily.dateStr.replaceAll('-', '.')} 오늘의 운세 영수증`,
    `${owner}${daily.profile.alias} (${daily.stem.name}) · ${daily.flowLabel}`,
    '',
    `“${daily.headline}”`,
    '',
    `조심할 점: ${daily.caution.watch}`,
    `대처법: ${daily.caution.fix}`,
    `행운: ${daily.color.name}, ${daily.numbers.join('·')}, ${daily.item}`,
  ];
  return withLink(lines, '나도 보기:', shareUrl).join('\n');
}

export function buildCompatShareText(compat, { includeNickname = false } = {}) {
  const { personA: a, personB: b } = compat;
  const lines = [`${compat.todayDateStr.replaceAll('-', '.')} 오늘 둘의 합: ${compat.keyword}`];
  if (includeNickname) lines.push(`${a.name} × ${b.name}`);
  lines.push(`${a.profile.alias} × ${b.profile.alias}`, '', `“${compat.headline}”`, '', `오늘 같이 해 볼 일: ${compat.togetherTip}`);
  return lines.join('\n').replaceAll('\u00a0', ' ');
}

export function canvasToDataUrl(canvas) {
  return canvas.toDataURL('image/png');
}

export function downloadCanvasPng(canvas, filename) {
  try {
    const dataUrl = canvasToDataUrl(canvas);
    const link = document.createElement('a');
    link.download = filename;
    link.href = dataUrl;
    document.body.appendChild(link);
    link.click();
    link.remove();
    return { ok: true, dataUrl };
  } catch {
    return { ok: false, dataUrl: '' };
  }
}

// 직접 그린 선화 심볼과 '오늘의 풍경' 도형 데이터.
// 화면(SVG)과 공유 카드(Canvas Path2D)가 같은 좌표를 쓰므로 두 결과가 항상 같은 그림이 된다.

const n1 = (v) => Math.round(v * 10) / 10;

export function circlePath(cx, cy, r) {
  return `M${n1(cx - r)} ${n1(cy)}a${n1(r)} ${n1(r)} 0 1 0 ${n1(r * 2)} 0a${n1(r)} ${n1(r)} 0 1 0 ${n1(-r * 2)} 0Z`;
}

function ellipsePath(cx, cy, rx, ry) {
  return `M${n1(cx - rx)} ${n1(cy)}a${n1(rx)} ${n1(ry)} 0 1 0 ${n1(rx * 2)} 0a${n1(rx)} ${n1(ry)} 0 1 0 ${n1(-rx * 2)} 0Z`;
}

function blossomPath(cx, cy, dist, r) {
  let d = '';
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / 5;
    d += circlePath(cx + Math.cos(a) * dist, cy + Math.sin(a) * dist, r);
  }
  return d;
}

function raysPath(cx, cy, r1, r2, r3, count) {
  let d = '';
  for (let i = 0; i < count; i++) {
    const a = -Math.PI / 2 + (i * Math.PI * 2) / count;
    const end = i % 2 === 0 ? r3 : r2;
    d += `M${n1(cx + Math.cos(a) * r1)} ${n1(cy + Math.sin(a) * r1)}L${n1(cx + Math.cos(a) * end)} ${n1(cy + Math.sin(a) * end)}`;
  }
  return d;
}

function wavePath(x0, x1, y, len, amp) {
  let d = `M${n1(x0)} ${n1(y)}`;
  let up = true;
  for (let x = x0; x < x1 - 0.01; x += len) {
    const s = up ? -amp : amp;
    d += `c${n1(len * 0.36)} ${n1(s)} ${n1(len * 0.64)} ${n1(s)} ${n1(len)} 0`;
    up = !up;
  }
  return d;
}

// 10일간 자연 심볼 (48 격자, 1.5px 선화)
export const STEM_SYMBOLS = [
  'M24 4C17 12 14 20 14 27a10 10 0 0 0 20 0C34 20 31 12 24 4ZM24 15v29M24 26l5-5M24 32l-5.5-5.5M13 44h22',
  `M24 44V20M24 38c-7 0-10.5-3.5-10.5-9 6.5 0 10.5 3 10.5 9ZM24 33c0-5.5 4-8.5 10.5-8.5 0 5.5-3.5 8.5-10.5 8.5Z${blossomPath(24, 12, 5, 3.6)}`,
  `${circlePath(24, 24, 9.5)}${raysPath(24, 24, 13.5, 17, 20.5, 16)}`,
  'M24 4c5 6 7 9.5 7 13a7 7 0 0 1-14 0c0-3.5 2-7 7-13ZM24 14c1.9 2.4 2.6 3.7 2.6 4.9a2.6 2.6 0 0 1-5.2 0c0-1.2.7-2.5 2.6-4.9ZM24 24v5.5M18 29.5h12V44H18ZM18 34c2 0 2 3 4 3M13 44h22',
  'M4 40 19 11l8.5 15L32 19l12 21ZM13.5 21.7l3.5 3 3-3.2 4 3.3M4 44.5h40',
  'M5 29h38v15H5ZM24 29v15M17 29l-5 15M31 29l5 15M24 29V17M24 23.5c-5.5 0-8-3-8-7.5 5.5 0 8 3 8 7.5ZM24 19c0-4.5 2.5-7 7.5-7 0 4.5-2.5 7-7.5 7Z',
  'M13 13 27 6l13 11 3 14-12 11H15L5 28ZM13 13l8 12 19-8M21 25l-6 17M21 25l10 17M21 25 5 28',
  'M14 9h20l9.5 12L24 43 4.5 21ZM4.5 21h39M14 9l4.5 12L24 43l5.5-22L34 9M18.5 21 24 9l5.5 12',
  `${wavePath(4, 44, 15, 10, 8)}${wavePath(4, 44, 24, 10, 8)}${wavePath(4, 44, 33, 10, 8)}M9 41h30`,
  `M11 6v9M18 10v13M26 5v10M32 11v12M38 6v8M24 23v7${ellipsePath(24, 38, 17, 5)}${ellipsePath(24, 38, 8, 2.2)}`,
];

// 흐름 기호 3종 (24 격자): 같은 곡선 위에서 점의 위치만 달라진다
export const FLOW_SYMBOLS = {
  rise: `M3 20C10 20 15 16 17.6 9${circlePath(18.8, 5.8, 2.8)}`,
  steady: `M2.5 12H9M15 12h6.5${circlePath(12, 12, 2.8)}`,
  rest: `M3 4c7 0 12 4 14.6 11${circlePath(18.8, 18.2, 2.8)}`,
};

// 신살·보조 심볼 (24 격자)
export const MARK_SYMBOLS = {
  dohwa: `${blossomPath(12, 12, 5, 3.5)}${circlePath(12, 12, 1.2)}`,
  yeokma: 'M5 21V11a7 7 0 0 1 14 0v10h-4V11a3 3 0 0 0-6 0v10ZM7 12v.01M7.8 8.2v.01M12 6v.01M16.2 8.2v.01M17 12v.01',
  hwagae: 'M2.5 12.5a9.5 8 0 0 1 19 0ZM12 4.5v-2M12 12.5v9M7.5 12.5c0-4 1.8-6.8 4.5-8 2.7 1.2 4.5 4 4.5 8',
  meet: `${circlePath(8.5, 12, 6)}${circlePath(15.5, 12, 6)}`,
  samjae: 'M4 7c3-2.5 5 2.5 8 0s5 2.5 8 0M4 12h16M4 17l4-2 4 2 4-2 4 2',
  name: 'M6 9.5v5M10 6v12M14 8.5v7M18 10.5v3M2.5 12v.01M21.5 12v.01',
  city: 'M3 21h18M5 21V9l6-3v15M11 21V11h8v10M8 11.5v.01M8 15v.01M15 14.5v.01M15 18v.01',
};

// 관심사 네 가지 (24 격자)
export const TOPIC_SYMBOLS = {
  love: 'M12 20C5.5 15.5 3.5 12 3.5 8.8A4.3 4.3 0 0 1 12 7.5a4.3 4.3 0 0 1 8.5 1.3C20.5 12 18.5 15.5 12 20Z',
  money: `${circlePath(12, 12, 9)}M9 9h6v6H9Z`,
  work: 'M3.5 8.5h17v11h-17ZM9 8.5V5h6v3.5M3.5 13.5h17M12 12v3',
  condition: 'M3 8h15.5v9H3ZM18.5 11H21v3h-2.5M6.5 11v3M10 11v3M13.5 11v3',
};

export const ICONS = {
  ask: 'M4 5h16v11h-9l-4 4v-4H4ZM8 9h8M8 12h5',
  back: 'M20 12H5M10.5 6.5 5 12l5.5 5.5',
  arrow: 'M4 12h15M13.5 6.5 19 12l-5.5 5.5',
  copy: 'M8.5 8.5h11v11h-11ZM15.5 8.5v-4h-11v11h4',
  save: 'M12 4v11M7.5 10.5 12 15l4.5-4.5M4.5 19.5h15',
  link: 'M10 14l4-4M8.5 11.5l-2.6 2.6a3 3 0 0 0 4.2 4.2l2.6-2.6M15.5 12.5l2.6-2.6a3 3 0 0 0-4.2-4.2l-2.6 2.6',
  edit: 'M5 19l1-4L16 5l3 3L9 18ZM14 7l3 3',
  cross: 'M6 6l12 12M18 6 6 18',
};

// 낙관: 한글 '럭'을 전각처럼 짠 도장 (24 격자, 바탕은 사각형)
export const SEAL_GLYPH = 'M6 5.5h6.5V9H6v3.5h7M17.5 4.5v9M14.5 8.8h3M6.5 16.5h11v4';

function grassPath(count, y, hMin, hStep, seed) {
  let d = '';
  for (let i = 0; i < count; i++) {
    const x = 4 + (i * 352) / (count - 1);
    const h = hMin + ((i * seed) % 5) * hStep;
    d += `M${n1(x)} ${y}v${n1(-h)}`;
  }
  return d;
}

const HORIZON = 124;

function skyPrims(stemIdx) {
  switch (stemIdx) {
    case 0:
      return [
        { d: `M92 ${HORIZON}V66M268 ${HORIZON}V54M306 ${HORIZON}V80`, s: 'ink', w: 1 },
        { d: 'M92 44C81 58 77 72 77 82a15 15 0 0 0 30 0C107 72 103 58 92 44ZM268 26c-13 17-18 34-18 46a18 18 0 0 0 36 0c0-12-5-29-18-46ZM306 62c-8 10-11 21-11 28a11 11 0 0 0 22 0c0-7-3-18-11-28Z', s: 'ink', w: 1 },
        { d: 'M180 6c-24 28-34 56-34 76a34 30 0 0 0 68 0c0-20-10-48-34-76Z', f: 'stem' },
        { d: `M180 108v${HORIZON - 108}`, s: 'ink', w: 1.5 },
        { d: `M180 40v${112 - 40}M180 78l15-15M180 94l-17-17M180 104l12-12`, s: 'paper', w: 1.5 },
      ];
    case 1: {
      const blooms = [[60, 74, 8], [108, 50, 10], [146, 82, 7], [180, 34, 14], [222, 70, 9], [262, 46, 10], [306, 80, 7]];
      return [
        { d: blooms.map(([x, y]) => `M${x} ${HORIZON}C${x + 6} ${HORIZON - 22} ${x - 5} ${y + 26} ${x} ${y}`).join(''), s: 'ink', w: 1 },
        { d: blooms.map(([x, y, r]) => blossomPath(x, y, r * 0.95, r * 0.72)).join(''), f: 'stem' },
        { d: blooms.map(([x, y, r]) => circlePath(x, y, r * 0.42)).join(''), f: 'paper' },
        { d: `M180 ${HORIZON - 14}c-14 0-22-8-22-20 14 0 22 8 22 20ZM180 ${HORIZON - 26}c0-12 8-19 21-19 0 12-8 19-21 19Z`, f: 'stem' },
      ];
    }
    case 2:
      return [
        { d: `${circlePath(180, 78, 66)}${circlePath(180, 78, 84)}${circlePath(180, 78, 106)}${circlePath(180, 78, 132)}`, s: 'stem', w: 1 },
        { d: circlePath(180, 78, 50), f: 'stem' },
      ];
    case 3:
      return [
        { d: `${circlePath(180, 54, 46)}${circlePath(180, 54, 66)}${circlePath(180, 54, 92)}`, s: 'stem', w: 1, dash: [2, 5] },
        { d: 'M180 6c21 25 28 38 28 52a28 28 0 0 1-56 0c0-14 7-27 28-52Z', f: 'stem' },
        { d: 'M180 44c8 10 11 15 11 21a11 11 0 0 1-22 0c0-6 3-11 11-21Z', f: 'paper' },
        { d: `M180 86v12M160 98h40v${HORIZON - 98}h-40ZM160 104c7 0 6 10 13 10`, s: 'ink', w: 1.25 },
      ];
    case 4:
      return [
        { d: `M20 ${HORIZON} 92 44l32 40M356 ${HORIZON} 276 34l-34 46`, s: 'ink', w: 1 },
        { d: `M78 ${HORIZON} 180 8l102 ${HORIZON - 8}Z`, f: 'stem' },
        { d: `M153 39l12 10 13-12 13 13 14-13M132 63l18 13 16-12 20 15 18-13 24 14`, s: 'paper', w: 1.5 },
      ];
    case 5:
      return [
        { d: `M20 ${HORIZON}a62 40 0 0 1 124 0ZM216 ${HORIZON}a62 40 0 0 1 124 0Z`, s: 'ink', w: 1 },
        { d: `M94 ${HORIZON}a86 62 0 0 1 172 0Z`, f: 'stem' },
        { d: `M122 ${HORIZON}a58 42 0 0 1 116 0M150 ${HORIZON}a30 22 0 0 1 60 0`, s: 'paper', w: 1.5 },
        { d: 'M180 62V34M180 48c-13 0-20-7-20-18 13 0 20 7 20 18ZM180 38c0-11 7-17 19-17 0 11-7 17-19 17Z', s: 'ink', w: 1.25 },
      ];
    case 6:
      return [
        { d: `M52 ${HORIZON}l10-28 26-12 22 18 6 22M250 ${HORIZON}l4-32 24-20 30 16 8 36`, s: 'ink', w: 1 },
        { d: `M112 ${HORIZON}l-6-42 34-46 48-18 46 30 18 48-10 28Z`, f: 'stem' },
        { d: `M140 36l28 40 66-28M168 76l-22 48M168 76l42 48M168 76l-62 6`, s: 'paper', w: 1.5 },
      ];
    case 7:
      return [
        { d: raysPath(180, 58, 78, 92, 106, 24), s: 'stem', w: 1 },
        { d: 'M144 14h72l34 38-70 72-70-72Z', f: 'stem' },
        { d: 'M110 52h140M144 14l18 38 18 72 18-72 18-38M162 52l18-38 18 38', s: 'paper', w: 1.5 },
      ];
    case 8:
      return [
        { d: circlePath(180, 68, 56), f: 'stem' },
        { d: `${wavePath(116, 244, 70, 16, 8)}${wavePath(116, 244, 86, 16, 8)}${wavePath(116, 244, 102, 16, 8)}${wavePath(116, 244, 118, 16, 8)}`, s: 'paper', w: 1.75 },
        { d: `${wavePath(4, 116, 102, 16, 8)}${wavePath(244, 356, 102, 16, 8)}${wavePath(20, 116, 86, 16, 8)}${wavePath(244, 340, 86, 16, 8)}`, s: 'ink', w: 1 },
      ];
    default: {
      let thin = '';
      let thick = '';
      for (let i = 0; i < 33; i++) {
        const x = 20 + i * 10;
        const y = 4 + ((i * 37) % 48);
        const h = 16 + ((i * 23) % 44);
        const seg = `M${x} ${y}v${h}`;
        if (i % 3 === 1) thick += seg;
        else thin += seg;
      }
      return [
        { d: thin, s: 'ink', w: 1 },
        { d: thick, s: 'stem', w: 4 },
        { d: `${ellipsePath(180, 116, 64, 7)}${ellipsePath(180, 116, 32, 3.4)}${ellipsePath(74, 118, 30, 4)}${ellipsePath(290, 117, 36, 5)}`, s: 'stem', w: 1.25 },
      ];
    }
  }
}

function groundPrims(branchIdx) {
  const H = HORIZON;
  const strata = `M0 ${H + 14}h360M0 ${H + 28}h360M0 ${H + 42}h360`;
  switch (branchIdx) {
    case 0:
      return [{ d: `${wavePath(0, 360, H + 13, 20, 7)}${wavePath(0, 360, H + 26, 20, 7)}${wavePath(0, 360, H + 39, 20, 7)}`, s: 'branch', w: 1.25 }];
    case 11:
      return [
        { d: `M0 ${H}h360v56H0Z`, f: 'branch' },
        { d: `${wavePath(0, 360, H + 15, 30, 9)}${wavePath(0, 360, H + 29, 30, 9)}${wavePath(0, 360, H + 43, 30, 9)}`, s: 'paper', w: 1.25 },
      ];
    case 1:
      return [{ d: strata, s: 'branch', w: 1.5, dash: [14, 6] }, { d: `M0 ${H + 21}h360M0 ${H + 35}h360M0 ${H + 49}h360`, s: 'branch', w: 1, dash: [2, 8] }];
    case 4:
      return [{ d: `M0 ${H + 12}h360M0 ${H + 22}h360`, s: 'branch', w: 1.5 }, { d: `${wavePath(0, 360, H + 35, 18, 5)}${wavePath(0, 360, H + 46, 18, 5)}`, s: 'branch', w: 1.25 }];
    case 7:
      return [{ d: strata, s: 'branch', w: 1.5 }, { d: `M6 ${H + 7}h360M12 ${H + 21}h360M6 ${H + 35}h360M12 ${H + 49}h360`, s: 'branch', w: 2.5, dash: [2.5, 10] }];
    case 10: {
      // 층마다 간격과 기울기가 다른 갈라짐
      let cracks = '';
      for (let i = 0; i < 17; i++) {
        const x = 8 + i * 21 + ((i * 7) % 11);
        const row = i % 3;
        cracks += `M${x} ${H + row * 14}l${((i * 5) % 9) - 4} 6 ${((i * 7) % 11) - 5} 8`;
        if (i % 4 === 1) cracks += `l${i % 8 === 1 ? 8 : -7} 9 ${i % 8 === 1 ? -3 : 4} 5`;
      }
      return [{ d: strata, s: 'branch', w: 1 }, { d: cracks, s: 'branch', w: 2 }];
    }
    case 2:
      return [{ d: grassPath(46, H + 54, 22, 7, 3), s: 'branch', w: 2 }];
    case 3:
      return [{ d: grassPath(72, H + 54, 10, 7, 7), s: 'branch', w: 1.25 }];
    case 5:
    case 6: {
      let d = '';
      const step = branchIdx === 6 ? 24 : 18;
      const h = branchIdx === 6 ? 40 : 26;
      for (let x = 0; x < 360; x += step) d += `M${x} ${H + 56}q${step * 0.42} ${-h * 0.5} ${step / 2} ${-h}q${step * 0.08} ${h * 0.5} ${step / 2} ${h}Z`;
      return branchIdx === 6 ? [{ d, f: 'branch' }] : [{ d, s: 'branch', w: 1.25 }, { d: `M0 ${H + 12}h360M0 ${H + 20}h360`, s: 'branch', w: 1 }];
    }
    case 8: {
      let d = '';
      for (let x = 0; x < 360; x += 45) d += `M${x} ${H + 56}l12-34 20-10 13 44ZM${x + 12} ${H + 22}l8 34 12-44`;
      return [{ d, s: 'branch', w: 1.25 }];
    }
    default: {
      let d = '';
      for (let x = -44; x < 360; x += 9) d += `M${x + 48} ${H + 4}l-40 50`;
      return [{ d, s: 'branch', w: 1.25 }];
    }
  }
}

export const SCENE_VIEWBOX = { w: 360, h: 180 };

// 하늘에는 오늘의 천간, 땅에는 오늘의 지지를 그린다 (60일진마다 다른 그림)
export function getScenePrims(stemIdx, branchIdx) {
  return [
    ...skyPrims(stemIdx),
    { d: `M0 ${HORIZON}h360v56H0Z`, f: 'paper' },
    ...groundPrims(branchIdx),
    { d: `M0 ${HORIZON}h360`, s: 'ink', w: 1.5 },
  ];
}

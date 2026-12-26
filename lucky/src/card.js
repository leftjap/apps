// Canvas 기반 공유용 PNG 카드 생성기 + 개인정보(생년월일·실명) 없는 공유 링크/텍스트 빌더

const FONT_STACK = '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Pretendard", "Noto Sans KR", sans-serif';

function roundRect(ctx, x, y, w, h, r) {
  const rad = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.arcTo(x + w, y, x + w, y + h, rad);
  ctx.arcTo(x + w, y + h, x, y + h, rad);
  ctx.arcTo(x, y + h, x, y, rad);
  ctx.arcTo(x, y, x + w, y, rad);
  ctx.closePath();
}

// 줄바꿈 유틸: 끝까지 정확히 줄을 나눈 뒤 maxLines 초과 시에만 마지막 줄에 말줄임(…) 처리
export function wrapKoreanLines(ctx, text, maxWidth, maxLines = 4) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  const allLines = [];

  for (const para of raw.split('\n')) {
    let line = '';
    const tokens = para.split(/(\s+)/);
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

// 한 줄 제목이 maxWidth를 넘지 않도록 폰트 크기 자동 축소 후 말줄임
function drawFittedSingleLine(ctx, text, x, y, maxWidth, startSize, minSize, weight = 800) {
  let size = startSize;
  let str = String(text || '');
  while (size > minSize) {
    ctx.font = `${weight} ${size}px ${FONT_STACK}`;
    if (ctx.measureText(str).width <= maxWidth) break;
    size -= 2;
  }
  ctx.font = `${weight} ${size}px ${FONT_STACK}`;
  if (ctx.measureText(str).width > maxWidth) {
    while (str.length > 1 && ctx.measureText(`${str}…`).width > maxWidth) {
      str = str.slice(0, -1).trimEnd();
    }
    str = `${str}…`;
  }
  ctx.fillText(str, x, y);
}

// 1. 공유 링크 생성 — 생년월일·실명 절대 미포함!
export function buildSafeShareUrl({ mode, pillarIdx, zodiacIdx, dateStr, baseHref }) {
  try {
    const rawBase = baseHref || (typeof window !== 'undefined' ? window.location.href : 'https://example.com/');
    const url = new URL(rawBase);
    url.search = '';
    url.hash = '';
    if (mode === 'pillar') {
      url.searchParams.set('v', '60');
      url.searchParams.set('p', String(pillarIdx));
      url.searchParams.set('d', dateStr);
    } else if (mode === 'zodiac') {
      url.searchParams.set('v', 'zodiac');
      url.searchParams.set('z', String(zodiacIdx));
      url.searchParams.set('d', dateStr);
    }
    return url.toString();
  } catch {
    return '';
  }
}

// 2. SNS(X·스레드)용 매일 12띠 순위 복사 텍스트
export function buildSnsRankingText(ranking) {
  const lines = [
    `[${ranking.dateStr} 12띠 운세 순위 · ${ranking.todayPillar.name}일]`,
    '',
    ...ranking.list.map((z) => {
      const medal = z.rank === 1 ? '👑' : z.rank === 12 ? '🧯' : `${z.rank}위`;
      return `${medal} ${z.emoji} ${z.animal}띠 — ${z.oneLiner}`;
    }),
    '',
    `✨ 1위 ${ranking.first.animal}띠 행운: ${ranking.first.color.name} · 숫자 ${ranking.first.numbers.join(', ')} · ${ranking.first.item}`,
    `🧯 12위 ${ranking.last.animal}띠 대처법: ${ranking.last.caution.fix}`,
    '',
    '같은 띠여도 태어난 날에 따라 60유형 중 진짜 순위가 달라져요!',
  ];
  return lines.join('\n');
}

// 3. 내 오늘 운세 텍스트 복사 (기본: 생년월일·이름 미포함! includeNickname=true일 때만 별명 포함)
export function buildMyShareText(fortune, shareUrl = '', { includeNickname = false } = {}) {
  const { daily, saju } = fortune;
  const headerOwner = includeNickname && saju.input.name ? `${saju.input.name} · ` : '';
  const lines = [
    `[${daily.dateStr}] ${headerOwner}오늘의 럭키 영수증`,
    `🏆 60유형 중 ${daily.rank}위 (상위 ${daily.topPercent}%) · ${daily.profile.alias}`,
    `💬 "${daily.headline}"`,
    `⚠️ 조심: ${daily.caution.watch}`,
    `✅ 대처법: ${daily.caution.fix}`,
    `🍀 행운: ${daily.color.name} · 숫자 ${daily.numbers.join(', ')} · ${daily.item}`,
  ];
  if (shareUrl && /^https?:/i.test(shareUrl)) {
    lines.push('', `👉 나도 오늘 순위 보기: ${shareUrl}`);
  }
  return lines.join('\n');
}

// 4. 오늘 둘의 합 텍스트 복사 (기본: 생년월일·실명 미포함, 캐릭터 별명 중심)
export function buildCompatShareText(compat, { includeNickname = false } = {}) {
  const pairTitle = includeNickname
    ? `${compat.personA.name}(${compat.personA.profile.alias}) × ${compat.personB.name}(${compat.personB.profile.alias})`
    : `${compat.personA.profile.alias} × ${compat.personB.profile.alias}`;
  return [
    `[${compat.todayDateStr}] 오늘 둘의 합: ${compat.score}점 (${compat.badge})`,
    pairTitle,
    `💬 "${compat.headline}"`,
    `🤝 같이 해 볼 일: ${compat.togetherTip}`,
  ].join('\n');
}

// 5. 내 오늘의 럭키 영수증 PNG 카드 (1080x1350, 기본 실명·생년월일 미노출)
export function renderPersonalCardCanvas(fortune, { includeNickname = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');
  const { daily, saju } = fortune;

  ctx.fillStyle = '#FBF7F0';
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.save();
  ctx.shadowColor = 'rgba(34, 28, 22, 0.10)';
  ctx.shadowBlur = 32;
  ctx.shadowOffsetY = 12;
  roundRect(ctx, 76, 76, 928, 1198, 40);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.restore();

  roundRect(ctx, 76, 76, 928, 1198, 40);
  ctx.strokeStyle = '#1E1B18';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#1E1B18';
  ctx.font = `700 32px ${FONT_STACK}`;
  ctx.fillText('TODAY LUCKY RECEIPT', 132, 152);

  ctx.fillStyle = '#574F46';
  ctx.font = `600 28px ${FONT_STACK}`;
  ctx.textAlign = 'right';
  ctx.fillText(`${daily.dateStr} · ${daily.todayPillar.name}일`, 948, 152);
  ctx.textAlign = 'left';

  ctx.setLineDash([10, 10]);
  ctx.beginPath();
  ctx.moveTo(126, 184);
  ctx.lineTo(954, 184);
  ctx.strokeStyle = '#D8CFC3';
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.setLineDash([]);

  const badgeColor = daily.tone === 'good' ? '#B83214' : daily.tone === 'neutral' ? '#2056C7' : '#5A4D41';
  roundRect(ctx, 132, 220, 320, 66, 33);
  ctx.fillStyle = badgeColor;
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 32px ${FONT_STACK}`;
  ctx.fillText(`60유형 중 ${daily.rank}위`, 170, 265);

  ctx.fillStyle = '#574F46';
  ctx.font = `700 28px ${FONT_STACK}`;
  ctx.fillText(`상위 ${daily.topPercent}% · ${saju.zodiacEmoji} ${saju.zodiacAnimal}띠`, 474, 264);

  const ownerTitle =
    includeNickname && saju.input.name ? `${saju.input.name} · ${daily.profile.alias}` : daily.profile.alias;
  ctx.fillStyle = '#1E1B18';
  drawFittedSingleLine(ctx, ownerTitle, 132, 355, 816, 44, 28, 800);

  roundRect(ctx, 132, 396, 816, 260, 28);
  ctx.fillStyle = '#FFF5E6';
  ctx.fill();
  ctx.strokeStyle = '#F0D5B2';
  ctx.lineWidth = 3;
  ctx.stroke();

  ctx.fillStyle = '#1E1B18';
  ctx.font = `800 42px ${FONT_STACK}`;
  const quoteLines = wrapKoreanLines(ctx, `“${daily.headline}”`, 736, 4);
  quoteLines.forEach((line, i) => {
    ctx.fillText(line, 172, 472 + i * 56);
  });

  ctx.fillStyle = '#B83214';
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillText('⚠️ 조심할 점', 132, 728);
  ctx.fillStyle = '#2B2622';
  ctx.font = `600 30px ${FONT_STACK}`;
  wrapKoreanLines(ctx, daily.caution.watch, 816, 2).forEach((l, i) => {
    ctx.fillText(l, 132, 772 + i * 42);
  });

  ctx.fillStyle = '#1D6340';
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillText('✅ 바로 해 볼 대처법', 132, 872);
  ctx.fillStyle = '#2B2622';
  ctx.font = `600 30px ${FONT_STACK}`;
  wrapKoreanLines(ctx, daily.caution.fix, 816, 2).forEach((l, i) => {
    ctx.fillText(l, 132, 916 + i * 42);
  });

  const chips = [
    { label: '행운 색깔', value: daily.color.name, dot: daily.color.hex },
    { label: '행운 숫자', value: daily.numbers.join(' · '), dot: null },
    { label: '행운 아이템', value: daily.item, dot: null },
  ];
  chips.forEach((chip, idx) => {
    const cx = 132 + idx * 278;
    roundRect(ctx, cx, 1004, 258, 136, 22);
    ctx.fillStyle = '#F6F1E9';
    ctx.fill();
    ctx.fillStyle = '#574F46';
    ctx.font = `700 24px ${FONT_STACK}`;
    ctx.fillText(chip.label, cx + 22, 1046);
    if (chip.dot) {
      ctx.beginPath();
      ctx.arc(cx + 34, 1094, 12, 0, Math.PI * 2);
      ctx.fillStyle = chip.dot;
      ctx.fill();
      ctx.fillStyle = '#1E1B18';
      drawFittedSingleLine(ctx, chip.value, cx + 56, 1104, 184, 28, 20, 800);
    } else {
      ctx.fillStyle = '#1E1B18';
      ctx.font = `800 25px ${FONT_STACK}`;
      wrapKoreanLines(ctx, chip.value, 214, 2).forEach((l, li) => {
        ctx.fillText(l, cx + 22, 1092 + li * 32);
      });
    }
  });

  ctx.fillStyle = '#6B6258';
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillText('오늘의 럭키 · 같은 띠라도 태어난 날로 달라지는 데일리 사주', 132, 1220);

  return canvas;
}

// 6. SNS 매일 발행용 12띠 순위표 PNG 카드 (1080x1350, shortLine으로 잘림 없음!)
export function renderZodiacRankingCanvas(ranking) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1350;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FBF7F0';
  ctx.fillRect(0, 0, 1080, 1350);

  roundRect(ctx, 64, 56, 952, 1238, 36);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#1E1B18';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#B83214';
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillText(`${ranking.dateStr} · ${ranking.todayPillar.name}일`, 114, 126);

  ctx.fillStyle = '#1E1B18';
  ctx.font = `900 50px ${FONT_STACK}`;
  ctx.fillText('오늘의 12띠 운세 순위', 114, 188);

  ranking.list.forEach((z, idx) => {
    const y = 240 + idx * 79;
    const isTop = z.rank === 1;
    const isBottom = z.rank === 12;

    if (isTop || isBottom) {
      roundRect(ctx, 106, y - 44, 868, 66, 18);
      ctx.fillStyle = isTop ? '#FFF1EC' : '#F2EFEA';
      ctx.fill();
    }

    ctx.fillStyle = isTop ? '#B83214' : isBottom ? '#574F46' : '#1E1B18';
    ctx.font = `900 30px ${FONT_STACK}`;
    ctx.fillText(`${String(z.rank).padStart(2, ' ')}위`, 124, y);

    ctx.font = `800 29px ${FONT_STACK}`;
    ctx.fillText(`${z.emoji} ${z.animal}띠`, 216, y);

    ctx.fillStyle = '#3E3832';
    drawFittedSingleLine(ctx, z.shortLine || z.oneLiner, 404, y, 506, 26, 21, 600);

    ctx.beginPath();
    ctx.arc(942, y - 9, 11, 0, Math.PI * 2);
    ctx.fillStyle = z.color.hex;
    ctx.fill();
  });

  ctx.fillStyle = '#574F46';
  ctx.font = `700 25px ${FONT_STACK}`;
  ctx.fillText('오늘의 럭키 · 내 생일로 60유형 중 진짜 순위 확인하기', 114, 1248);

  return canvas;
}

// 7. 오늘 둘의 합 PNG 카드 (1080x1080, 기본 실명·생년월일 미노출)
export function renderCompatCardCanvas(compat, { includeNickname = false } = {}) {
  const canvas = document.createElement('canvas');
  canvas.width = 1080;
  canvas.height = 1080;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#FBF7F0';
  ctx.fillRect(0, 0, 1080, 1080);

  roundRect(ctx, 72, 72, 936, 936, 40);
  ctx.fillStyle = '#FFFFFF';
  ctx.fill();
  ctx.strokeStyle = '#1E1B18';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.fillStyle = '#574F46';
  ctx.font = `700 28px ${FONT_STACK}`;
  ctx.fillText(`${compat.todayDateStr} · 오늘 둘의 합`, 128, 148);

  roundRect(ctx, 128, 186, 300, 58, 29);
  ctx.fillStyle = compat.tier === 'high' ? '#B83214' : compat.tier === 'mid' ? '#2056C7' : '#6A3FD8';
  ctx.fill();
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillText(compat.badge, 158, 224);

  ctx.fillStyle = '#1E1B18';
  ctx.font = `900 112px ${FONT_STACK}`;
  ctx.fillText(`${compat.score}점`, 128, 368);

  const pairLine = includeNickname
    ? `${compat.personA.name}  ×  ${compat.personB.name}`
    : `${compat.personA.profile.alias}  ×  ${compat.personB.profile.alias}`;
  ctx.fillStyle = '#3E3832';
  drawFittedSingleLine(ctx, pairLine, 128, 434, 824, 34, 22, 700);

  roundRect(ctx, 128, 480, 824, 210, 26);
  ctx.fillStyle = '#FFF5E6';
  ctx.fill();
  ctx.fillStyle = '#1E1B18';
  ctx.font = `800 40px ${FONT_STACK}`;
  wrapKoreanLines(ctx, `“${compat.headline}”`, 748, 3).forEach((l, i) => {
    ctx.fillText(l, 166, 558 + i * 54);
  });

  ctx.fillStyle = '#1D6340';
  ctx.font = `800 28px ${FONT_STACK}`;
  ctx.fillText('🤝 같이 해 볼 일', 128, 764);
  ctx.fillStyle = '#2B2622';
  ctx.font = `600 30px ${FONT_STACK}`;
  wrapKoreanLines(ctx, compat.togetherTip, 824, 2).forEach((l, i) => {
    ctx.fillText(l, 128, 810 + i * 44);
  });

  ctx.fillStyle = '#6B6258';
  ctx.font = `600 24px ${FONT_STACK}`;
  ctx.fillText('오늘의 럭키 · 생년월일은 공유 이미지에 표시되지 않아요', 128, 944);

  return canvas;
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

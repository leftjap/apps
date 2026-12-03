import fs from 'node:fs';
import path from 'node:path';
import { AI_EDIT_MENUS } from '../src/features/aiEditRules.js';

function quantityTargets(n, ratios) {
  return ratios.map(ratio => Math.max(5, Math.round(n * ratio / 5) * 5));
}

export function quantityLine(n, ratios) {
  const [a, b, c] = quantityTargets(n, ratios);
  return `고쳐 쓸 원문은 공백을 빼고 ${n}자다. 예시의 분량 비율에 맞추면 결과 1은 약 ${a}자, 결과 2는 약 ${b}자, 결과 3은 약 ${c}자다.`;
}

export function customQuantityLine(n) {
  return `고쳐 쓸 원문은 공백을 빼고 ${n}자다. 지시에 글자 수나 원문 대비 분량(예: 절반, 50자)이 명시되면 세 안 모두 그 목표 길이에 가깝게 맞춘다. ` +
    '분량 지정이 없으면 지시에 자연스럽게 어울리는 분량으로 쓴다.';
}

const HTML_ENTITIES = {
  nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'",
};

function decodeEntities(text) {
  return text.replace(/&(?:#(\d+)|#x([0-9a-f]+)|([a-z]+));/gi, (match, dec, hex, name) => {
    if (dec) return String.fromCodePoint(Number(dec));
    if (hex) return String.fromCodePoint(parseInt(hex, 16));
    return HTML_ENTITIES[name.toLowerCase()] ?? match;
  });
}

export function htmlToPlainText(html) {
  if (typeof html !== 'string' || !html) return '';
  const withBreaks = html
    .replace(/\r\n/g, '\n')
    .replace(/<\/(?:div|p|h[1-6]|li|blockquote|ul|ol)>\s*<(?:div|p|h[1-6]|li|blockquote|ul|ol)(?:\s[^>]*)?>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(?:div|p|h[1-6]|li|blockquote|ul|ol)>/gi, '\n')
    .replace(/<(?:div|p|h[1-6]|li|blockquote|ul|ol)(?:\s[^>]*)?>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeEntities(withBreaks)
    .split('\n')
    .map(line => line.replace(/[ \t]+$/g, ''))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findSourceSpan(docText, source) {
  const trimmed = source.trim();
  if (!docText || !trimmed) return null;
  const direct = docText.indexOf(trimmed);
  if (direct !== -1) return { start: direct, end: direct + trimmed.length };
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  if (!tokens.length) return null;
  const pattern = new RegExp(tokens.map(escapeRegex).join('\\s+'));
  const match = pattern.exec(docText);
  return match ? { start: match.index, end: match.index + match[0].length } : null;
}

function trimBefore(text, maxChars) {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(-maxChars);
  const paraBreak = slice.indexOf('\n');
  if (paraBreak !== -1 && paraBreak < maxChars * 0.5) return slice.slice(paraBreak + 1).trim();
  const spaceBreak = slice.indexOf(' ');
  const body = spaceBreak !== -1 && spaceBreak < maxChars * 0.3 ? slice.slice(spaceBreak + 1).trim() : slice.trim();
  return `…${body}`;
}

function trimAfter(text, maxChars) {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const slice = clean.slice(0, maxChars);
  const paraBreak = slice.lastIndexOf('\n');
  if (paraBreak > maxChars * 0.5) return slice.slice(0, paraBreak).trim();
  const spaceBreak = slice.lastIndexOf(' ');
  const body = spaceBreak > maxChars * 0.7 ? slice.slice(0, spaceBreak).trim() : slice.trim();
  return `${body}…`;
}

export function extractContext(entry, source, { maxChars = 280 } = {}) {
  if (!entry || typeof entry !== 'object') return '';
  const title = typeof entry.title === 'string' ? entry.title.trim().slice(0, 120) : '';
  const docText = htmlToPlainText(entry.content ?? '');
  const span = typeof source === 'string' ? findSourceSpan(docText, source) : null;
  const before = span ? trimBefore(docText.slice(0, span.start), maxChars) : '';
  const after = span ? trimAfter(docText.slice(span.end), maxChars) : '';
  const lines = [];
  if (title) lines.push(`제목: ${title}`);
  if (before) lines.push(`앞 문맥: ${before}`);
  if (after) lines.push(`뒤 문맥: ${after}`);
  if (!lines.length) return '';
  return `[참고 문맥 — 수정 대상이 아닙니다. 글의 말투·시점·흐름 참고용이며 출력에 포함하지 마세요.]\n${lines.join('\n')}`;
}

export function fillPrompt(template, source, line, instruction, contextBlock = '') {
  const custom = instruction !== undefined;
  const needsLine = template.includes('{{분량}}');
  if (!template.includes('{{원문}}') || (needsLine && typeof line !== 'string') || (custom && !template.includes('{{지시}}'))) {
    throw new Error('지시문에 분량 또는 원문 자리가 없습니다');
  }
  const normalized = !contextBlock && template.includes('{{문맥}}')
    ? template.replace(/[ \t]*\{\{문맥\}\}[ \t]*(?:\r?\n){1,2}/g, '').replace(/(?:\r?\n){1,2}[ \t]*\{\{문맥\}\}[ \t]*/g, '')
    : template;
  const values = { 분량: line ?? '', 원문: source, 지시: instruction, 문맥: contextBlock };
  return normalized.replace(/\{\{(분량|원문|지시|문맥)\}\}/g, (marker, name) => (name === '지시' && !custom ? marker : values[name]));
}

const numbered = /^(?:\([ \t]*(?<parenthesized>\d+)[ \t]*\)|안[ \t]+(?<prefixed>\d+)(?=[ \t:：]|$)|(?<number>\d+)(?:[ \t]*[)]|[ \t]*\.(?!\d)|[ \t]*(?:번|안)(?=[ \t:：]|$)|(?=[ \t]*$))|(?<circled>[①-⑳]))/u;
const headingNumber = /^(?<number>\d+)(?:[ \t]*\/[ \t]*(?<total>\d+)|(?![ \t]*\/))(?=[ \t:：]|$)/u;
const closingNote = /^[ \t]*(?:(?:#{1,6}[ \t]+)?(?:\*\*)?(?:설명|참고|편집 의도|수정 방향|덧붙임)(?:\*\*)?[ \t]*(?=[:：\n]|$)|(?:위[ \t]+)?(?:세[ \t]*가지[ \t]*안|세[ \t]*안|각[ \t]*안)(?=은|는|의|을|를|[ \t])|원하시면[ \t])/u;

function generationMarker(line) {
  const plain = line.replaceAll('**', '');
  const prefix = /^[ \t]*(?:(#{1,6})[ \t]+)?/.exec(plain);
  const rest = plain.slice(prefix[0].length);
  const marker = numbered.exec(rest) ?? (prefix[1] && headingNumber.exec(rest));
  if (!marker) return null;
  const { parenthesized, prefixed, number, total, circled } = marker.groups;
  const value = circled ? circled.codePointAt(0) - '①'.codePointAt(0) + 1 : Number(parenthesized ?? prefixed ?? number);
  // Find the label in the original line so bold formatting in the body is preserved.
  const length = prefix[0].length + marker[0].length;
  let end = 0;
  let bold = false;
  for (let offset = 0; offset < length; offset++, end++) {
    while (line.startsWith('**', end)) {
      bold = !bold;
      end += 2;
    }
  }
  const after = /^[ \t]*(\*\*)?/.exec(line.slice(end));
  end += bold || !after[1] ? after[0].length : after[0].length - 2;
  const separator = /^[ \t]*[:：][ \t]*/u.exec(line.slice(end));
  return { number: value, total, end: end + (separator?.[0].length ?? 0) };
}

const openingNote = new RegExp(
  String.raw`^(?:(?:아래는|다음은)[ \t]+)?(?:요청하신(?:[ \t]+대로)?[ \t]+)?(?:두|세|[23])[ \t]*(?:가지[ \t]*)?(?:수정|편집|대)?(?:안|버전)` +
  String.raw`(?:(?:입니다|이에요|예요)(?=[ \t.!:：—–-]|$)|(?:을|를|으로|로)[ \t]+(?:아래에[ \t]+)?(?:정리|제시|작성|고쳤|준비|만들))`,
  'u',
);
const bareFractionLabel = /^[ \t]*\d+[ \t]*\/[ \t]*\d+(?=[ \t:：]|$)/mu;

function parseJsonAlternatives(text) {
  const fenced = /^```(?:json)?[ \t]*\n([\s\S]*?)\n```$/i.exec(text);
  const candidate = (fenced ? fenced[1] : text).trim();
  if (!candidate.startsWith('{') || !candidate.endsWith('}')) return undefined;
  let parsed;
  try {
    parsed = JSON.parse(candidate);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || !Object.hasOwn(parsed, 'edits')) {
    return undefined;
  }
  if (!Array.isArray(parsed.edits) || parsed.edits.length !== 3) return null;
  const parts = parsed.edits.map(item => (typeof item === 'string' ? item.trim() : ''));
  return parts.every(Boolean) ? parts : null;
}

export function splitAlternatives(reply) {
  const text = reply.replace(/\r\n/g, '\n').trim();
  const fromJson = parseJsonAlternatives(text);
  if (fromJson !== undefined) return fromJson;

  const markers = [];
  for (const line of text.matchAll(/[^\n]+/g)) {
    const marker = generationMarker(line[0]);
    if (marker) markers.push({ ...marker, start: line.index, end: line.index + marker.end });
  }
  if (markers.length === 2 && markers[0].number === 2 && markers[1].number === 3) {
    const first = text.slice(0, markers[0].start).trim();
    const leadLines = first.split('\n').map(line => line.replaceAll('**', '').trim().replace(/^#{1,6}[ \t]+/u, ''));
    const hasNote = leadLines.some(line => openingNote.test(line) || closingNote.test(line));
    if (!first || hasNote || bareFractionLabel.test(text.replaceAll('**', ''))) return null;
    markers.unshift({ number: 1, start: 0, end: 0 });
  }
  if (markers.length !== 3 || markers.some(({ number, total }, i) => number !== i + 1 || (total && total !== '3'))) return null;
  const blocks = markers.map(({ end }, i) => text.slice(end, markers[i + 1]?.start));
  const lastParagraph = blocks[2].split(/\n(?:[ \t]*\n)+/).at(-1);
  if (lastParagraph.length < blocks[2].length && closingNote.test(lastParagraph)) {
    blocks[2] = blocks[2].slice(0, -lastParagraph.length);
  }
  const parts = blocks.map(block => block.trim());
  return parts.every(Boolean) ? parts : null;
}

export function loadConfig(dir) {
  const ratios = JSON.parse(fs.readFileSync(path.join(dir, 'ratios.json'), 'utf8'));
  if (!ratios || typeof ratios !== 'object' || Array.isArray(ratios)) {
    throw new Error('ratios.json은 메뉴별 비율을 담은 객체여야 합니다');
  }
  for (const menu of AI_EDIT_MENUS) {
    if (!Object.hasOwn(ratios, menu)) throw new Error(menu + ' 비율이 없습니다');
    const values = ratios[menu];
    if (!Array.isArray(values) || values.length !== 3 || !values.every(value => Number.isFinite(value) && value > 0)) {
      throw new Error(menu + ' 비율에는 양수 세 개가 필요합니다');
    }
  }
  if (Object.keys(ratios).length !== AI_EDIT_MENUS.length) throw new Error('ratios.json에 알 수 없는 메뉴가 있습니다');
  return ratios;
}

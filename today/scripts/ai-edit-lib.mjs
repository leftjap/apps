import fs from 'node:fs';
import path from 'node:path';
import { AI_EDIT_MENUS } from '../src/features/aiEditRules.js';

const CUSTOM_INCREASE_RATIOS = [1.5, 1.9, 1.45];
const CUSTOM_DECREASE_RATIOS = [0.8, 0.65, 0.7];

function quantityTargets(n, ratios) {
  return ratios.map(ratio => Math.max(5, Math.round(n * ratio / 5) * 5));
}

export function quantityLine(n, ratios) {
  const [a, b, c] = quantityTargets(n, ratios);
  return `고쳐 쓸 원문은 공백을 빼고 ${n}자다. 예시의 분량 비율에 맞추면 결과 1은 약 ${a}자, 결과 2는 약 ${b}자, 결과 3은 약 ${c}자다.`;
}

export function customQuantityLine(n) {
  const [a, b, c] = quantityTargets(n, CUSTOM_INCREASE_RATIOS);
  const [d, e, f] = quantityTargets(n, CUSTOM_DECREASE_RATIOS);
  return `고쳐 쓸 원문은 공백을 빼고 ${n}자다. 지시가 글을 줄이라는 뜻이 아니면 결과 1은 약 ${a}자, 결과 2는 약 ${b}자, 결과 3은 약 ${c}자로 쓰고, 줄이라는 뜻이면 결과 1은 약 ${d}자, 결과 2는 약 ${e}자, 결과 3은 약 ${f}자로 쓴다.`;
}

export function fillPrompt(template, source, line, instruction) {
  const custom = instruction !== undefined;
  if (!template.includes('{{분량}}') || !template.includes('{{원문}}') || (custom && !template.includes('{{지시}}'))) {
    throw new Error('지시문에 분량 또는 원문 자리가 없습니다');
  }
  const values = { 분량: line, 원문: source, 지시: instruction };
  return template.replace(/\{\{(분량|원문|지시)\}\}/g, (marker, name) => name === '지시' && !custom ? marker : values[name]);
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

export function splitAlternatives(reply) {
  const text = reply.replace(/\r\n/g, '\n').trim();
  const markers = [];
  for (const line of text.matchAll(/[^\n]+/g)) {
    const marker = generationMarker(line[0]);
    if (marker) markers.push({ ...marker, start: line.index, end: line.index + marker.end });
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

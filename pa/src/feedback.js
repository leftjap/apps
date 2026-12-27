// Pure helpers that keep displayed feedback consistent with what was actually measured.

const HANGUL_RE = /[ㄱ-ㅎㅏ-ㅣ가-힣]/;

// Case, spacing, hyphen and punctuation differences are not misreadings ("raincoat" vs "rain coat").
function compactWords(s) {
  return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

// Drops entries that are notes or spelling variants rather than words read differently from the script.
export function cleanMisreads(items, lang = 'en') {
  const seen = new Set();
  const out = [];
  for (const m of items || []) {
    // Model sometimes appends a Korean remark: "word (발음 불분명)"
    const stripNote = (s) => String(s || '')
      .replace(/\s*[([][^)\]]*[)\]]/g, (note) => (HANGUL_RE.test(note) ? '' : note))
      .trim();
    const expected = stripNote(m.expected);
    const heard = stripNote(m.heard);
    if (!expected && !heard) continue;
    if (m.kind === 'sub') {
      if (compactWords(expected) === compactWords(heard)) continue;
      if (lang === 'en' && HANGUL_RE.test(heard)) continue;
    }
    const key = `${m.seg}|${m.kind}|${compactWords(expected)}|${compactWords(heard)}`;
    // The same word can be missed twice in one sentence, so only pair/insert repeats are duplicates.
    if (m.kind !== 'omit' && seen.has(key)) continue;
    seen.add(key);
    out.push({ ...m, expected, heard });
  }
  return out;
}

// Matches the server's accuracy cap, so the "check the script" verdict appears only when misreads lowered the score.
export const MISREAD_ACC_CAP = 0.96;

export function isMajorMisread(verdict, acc, misreadCount) {
  if (verdict === 'script_mismatch' || verdict === 'no_speech') return true;
  if (!misreadCount) return false;
  if (acc === null || acc === undefined || !Number.isFinite(Number(acc))) return misreadCount >= 3;
  return Number(acc) < MISREAD_ACC_CAP;
}

export function scoreVersionOf(attempt) {
  return Number(attempt?.feedback?.score_version || 1);
}

// True when a newer scoring version exists among the loaded attempts: the two scores are not comparable.
export function isOldScoring(attempt, attempts) {
  if (attempt?.status !== 'done' || attempt.total_score === null || attempt.total_score === undefined) return false;
  const newest = (attempts || [])
    .filter((a) => a.status === 'done' && a.total_score !== null)
    .reduce((v, a) => Math.max(v, scoreVersionOf(a)), 0);
  return scoreVersionOf(attempt) < newest;
}

// Everyday wording for model-written Korean: no phonetic symbols, no "휴지".
export function plainFeedbackText(s) {
  return String(s || '')
    .replace(/\s*\[[^\]]*[ˈˌəɪʊɛæɑɔʌθðʃʒŋɹɾː][^\]]*\]/g, '')
    .replace(/휴지/g, '끊어읽기')
    .trim();
}

// Links an overall item remark ("natural intonation") with sentence remarks in the same item ("sentence 2 is flat").
export function withSentenceNote(summary, category, issues) {
  const nums = Array.from(
    new Set((issues || []).filter((i) => i.category === category).map((i) => Number(i.segment_index) + 1)),
  ).filter((n) => Number.isInteger(n) && n > 0).sort((a, b) => a - b);
  const base = plainFeedbackText(summary).replace(/[.\s]+$/, '');
  if (!nums.length) return base;
  const note = `${nums.join('·')}번 문장에 다듬을 곳이 있어요`;
  return base ? `${base} · ${note}` : note;
}

// Finds whole-word matches in an HTML text part. A phrase occurring more than once is ambiguous and stays unmarked.
export function markPhraseOnce(html, phrase) {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  const re = new RegExp(`(^|[^\\p{L}\\p{N}'])(${escaped})(?![\\p{L}\\p{N}'])`, 'giu');
  const parts = html.split(/(<[^>]+>)/g);
  let count = 0;
  for (let i = 0; i < parts.length; i += 2) count += (parts[i].match(re) || []).length;
  if (count !== 1) return html;
  for (let i = 0; i < parts.length; i += 2) {
    parts[i] = parts[i].replace(re, '$1<mark class="mis-mark">$2</mark>');
  }
  return parts.join('');
}

// ---------- "Compare here" card ----------
// Pronunciation is excluded (hard to hear in one pass), tone too (mostly loudness remarks, and playback evens loudness out).
const COMPARE_CATEGORIES = new Set(['intonation', 'stress', 'pause', 'speed']);
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };
const COMPARE_RECENT = 10;

export function isScoredOk(attempt) {
  return attempt?.status === 'done' && attempt.feedback?.verdict === 'ok';
}

// One remark per sentence (the most severe). Sentences with misread words are skipped: the words would differ, not the delivery.
function compareIssuesBySentence(fb) {
  const misread = new Set((fb?.misread_items || []).map((m) => m?.segment_index).filter(Number.isInteger));
  const out = new Map();
  for (const iss of fb?.phrase_issues || []) {
    const seg = Number(iss?.segment_index);
    if (!Number.isInteger(seg) || seg < 0 || misread.has(seg)) continue;
    if (!COMPARE_CATEGORIES.has(iss.category) || !plainFeedbackText(iss.issue)) continue;
    const prev = out.get(seg);
    if (!prev || (SEVERITY_ORDER[iss.severity] ?? 3) < (SEVERITY_ORDER[prev.severity] ?? 3)) out.set(seg, iss);
  }
  return out;
}

// Repeatedly noted sentences first: one remark can be chance, the same place noted across recordings rarely is.
function rankCompareSentences(bySentence, earlier) {
  const counts = new Map();
  for (const a of earlier.slice(-COMPARE_RECENT)) {
    for (const seg of compareIssuesBySentence(a.feedback).keys()) counts.set(seg, (counts.get(seg) || 0) + 1);
  }
  return Array.from(bySentence.keys()).sort((a, b) =>
    (counts.get(b) || 0) - (counts.get(a) || 0) ||
    (SEVERITY_ORDER[bySentence.get(a).severity] ?? 3) - (SEVERITY_ORDER[bySentence.get(b).severity] ?? 3) ||
    a - b);
}

// Picks the sentence to compare, or null. canPlay(seg) tells whether both sides of the sentence are cut out reliably.
// Earlier recordings are replayed in order so that the same sentence is not shown twice in a row when there is another one.
export function pickCompareIssue(attempt, attempts, canPlay, segmentCount) {
  if (!isScoredOk(attempt)) return null;
  const at = Date.parse(attempt.created_at);
  const earlier = (attempts || [])
    .filter((a) => a.id !== attempt.id && isScoredOk(a) && Date.parse(a.created_at) < at)
    .filter((a) => !segmentCount || !a.feedback.total_segments || a.feedback.total_segments === segmentCount)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
  const choose = (ranked, last) => ranked.find((seg) => seg !== last) ?? ranked[0] ?? null;

  let last = null;
  earlier.forEach((a, i) => {
    last = choose(rankCompareSentences(compareIssuesBySentence(a.feedback), earlier.slice(0, i)), last) ?? last;
  });
  const current = compareIssuesBySentence(attempt.feedback);
  const seg = choose(rankCompareSentences(current, earlier).filter(canPlay), last);
  return seg === null ? null : { seg, issue: current.get(seg) };
}

// The remark is the AI's opinion, so it is shown as one. The item name is left out because the AI often switches it for the same spot.
export function compareReasonText(issue, sentence) {
  const text = plainFeedbackText(issue?.issue).replace(/[.\s]+$/, '');
  const phrase = String(issue?.phrase || '').trim();
  const known = phrase && compactWords(sentence).includes(compactWords(phrase));
  if (!known || compactWords(text).includes(compactWords(phrase))) return `AI 의견 · ${text}`;
  return `AI 의견 · “${phrase}” ${text}`;
}

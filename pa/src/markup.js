export function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderScriptHtml(text) {
  const escaped = escapeHtml(text);
  return escaped.replace(/\*\*([^*]+)\*\*|(?<=^|\s)\/\/(?=\s|$)|(?<=^|\s)\/(?=\s|$)/g, (match, bold) => {
    if (bold !== undefined) return `<strong>${bold}</strong>`;
    if (match === '//') return '<span class="pa-pause-long" role="img" aria-label="길게 끊어읽기">//</span>';
    return '<span class="pa-pause-short" role="img" aria-label="짧게 끊어읽기">/</span>';
  });
}

export function stripScriptMarkup(text) {
  return String(text ?? '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/(^|\s)\/\/?(?=\s|$)/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

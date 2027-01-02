/**
 * 화면에 보이는 네비 번호 — 해마다 #1 부터 다시 센다 (사용자 요청 2027-01-02).
 * kind_number 는 공유 링크 주소(#/navi/173)라서 바꾸지 않고, 그해 첫 글의 번호만큼 빼서 보여준다.
 * 네비가 아닌 글은 kind_number 를 그대로 쓴다.
 */
const YEARLY_KINDS = Object.freeze(['navi', 'soyoun_navi']);
const KST_MS = 9 * 60 * 60 * 1000;

function kstYear(iso) {
  const t = Date.parse(iso || '');
  return Number.isNaN(t) ? null : new Date(t + KST_MS).getUTCFullYear();
}

function numberedPeers(ownerId, kind, allRows) {
  return (allRows || []).filter((r) => r.owner_id === ownerId && r.kind === kind && r.kind_number != null);
}

/** 저장된 글의 표시 번호. allRows 에 삭제된 글도 넣어야 글을 지워도 번호가 밀리지 않는다. 번호가 없으면 null. */
export function displayNumber(row, allRows) {
  if (row?.kind_number == null) return null;
  const year = kstYear(row.created_at);
  if (!YEARLY_KINDS.includes(row.kind) || year == null) return row.kind_number;
  const peers = numberedPeers(row.owner_id, row.kind, allRows);
  // 지난해 글이 없으면 다시 셀 기준이 없다 (첫해이거나, 이 기기에 일부 글만 있음) → 원래 번호.
  if (!peers.some((r) => kstYear(r.created_at) < year)) return row.kind_number;
  const first = peers
    .filter((r) => kstYear(r.created_at) === year)
    .reduce((min, r) => Math.min(min, r.kind_number), row.kind_number);
  return row.kind_number - first + 1;
}

/** 아직 저장하지 않은 새 네비의 표시 번호. createEntry 가 줄 번호(최대 + 1)와 같은 기준. */
export function nextNaviNumber(ownerId, allRows, now = new Date()) {
  const last = numberedPeers(ownerId, 'navi', allRows).reduce((max, r) => Math.max(max, r.kind_number), 0);
  return displayNumber({
    owner_id: ownerId, kind: 'navi', kind_number: last + 1, created_at: now.toISOString(),
  }, allRows);
}
